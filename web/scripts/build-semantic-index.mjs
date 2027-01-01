import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context); throw error; }
}});
const { loadItems } = await import('../lib/data.ts');
const { semanticText, SEMANTIC_MODEL, SEMANTIC_REVISION, SEMANTIC_DIMENSIONS, isActivityCandidate } = await import('../lib/semantic-candidates.ts');
const dir = path.join(root, 'public/semantic');
const modelDir = path.join(dir, 'models', SEMANTIC_MODEL);
const index = path.join(dir, 'index.json');
await fs.mkdir(path.join(modelDir, 'onnx'), { recursive: true });
await fs.rm(index, { force: true }); // Never publish a stale index following a failed build.
try {
  for (const file of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'onnx/model_quantized.onnx']) {
    const dest = path.join(modelDir, file);
    if (await fs.stat(dest).then(s => s.size > 0).catch(() => false)) continue;
    const temp = dest + '.tmp';
    execFileSync('curl', ['-fLsS', '--retry', '2', '--max-time', '120', `https://huggingface.co/${SEMANTIC_MODEL}/resolve/${SEMANTIC_REVISION}/${file}`, '-o', temp], { stdio: 'inherit' });
    await fs.rename(temp, dest);
  }
  const tokenizerConfig = path.join(modelDir, 'tokenizer_config.json');
  const tokenizerSettings = JSON.parse(await fs.readFile(tokenizerConfig, 'utf8'));
  await fs.writeFile(tokenizerConfig, JSON.stringify({ ...tokenizerSettings, model_max_length: 192 }));
  const { env, pipeline } = await import('@huggingface/transformers');
  env.localModelPath = path.join(dir, 'models') + '/';
  env.allowRemoteModels = false;
  env.useFSCache = false;
  const extract = await pipeline('feature-extraction', SEMANTIC_MODEL, { dtype: 'q8', device: 'cpu', local_files_only: true });
  const items = loadItems().filter(isActivityCandidate);
  const rows = [];
  for (let start = 0; start < items.length; start += 16) {
    const batch = items.slice(start, start + 16);
    const texts = batch.map(semanticText);
    const tensor = await extract(texts, { pooling: 'cls', normalize: true });
    const vectors = tensor.tolist();
    batch.forEach((item, i) => {
      const vector = vectors[i];
      if (vector.length !== SEMANTIC_DIMENSIONS || !vector.every(Number.isFinite)) throw new Error('Invalid embedding');
      rows.push({ id: item.id, text: texts[i], vector: vector.map(x => Number(x.toFixed(6))) });
    });
  }
  await extract.dispose();
  // Host matching WASM files on our own domain instead of relying on a third-party CDN.
  await fs.rm(path.join(dir, 'wasm'), { recursive: true, force: true });
  await fs.mkdir(path.join(dir, 'wasm'), { recursive: true });
  for (const file of await fs.readdir(path.join(root, 'node_modules/onnxruntime-web/dist'))) {
    if (/^ort-wasm.*\.(?:wasm|mjs)$/.test(file)) await fs.copyFile(path.join(root, 'node_modules/onnxruntime-web/dist', file), path.join(dir, 'wasm', file));
  }
  await fs.writeFile(index + '.tmp', JSON.stringify({ model: SEMANTIC_MODEL, revision: SEMANTIC_REVISION, rows }));
  await fs.rename(index + '.tmp', index);
  console.log(`Semantic index: ${rows.length} activities.`);
} catch (error) {
  // The site remains usable using the original matcher if model generation is unavailable.
  console.warn('Semantic index unavailable; preserving keyword search:', error.message);
  await fs.rm(index, { force: true });
}
