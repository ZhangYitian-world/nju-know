import { SEMANTIC_MODEL, SEMANTIC_REVISION, SEMANTIC_PREFIX, SEMANTIC_DIMENSIONS, type SemanticRow } from "./semantic-candidates";

type SemanticIndex = { model: string; revision: string; rows: SemanticRow[] };
let indexPromise: Promise<SemanticIndex> | null = null;
let modelPromise: Promise<import("@huggingface/transformers").FeatureExtractionPipeline> | null = null;

async function getIndex() {
  if (!indexPromise) indexPromise = fetch("/semantic/index.json").then(async response => {
    if (!response.ok) throw new Error("Semantic index unavailable");
    const data = await response.json() as SemanticIndex;
    if (data.model !== SEMANTIC_MODEL || data.revision !== SEMANTIC_REVISION || !Array.isArray(data.rows) || !data.rows.length) throw new Error("Semantic index mismatch");
    return data;
  }).catch(error => { indexPromise = null; throw error; });
  return indexPromise;
}

async function getModel() {
  if (!modelPromise) modelPromise = import("@huggingface/transformers").then(async ({ env, pipeline }) => {
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = "/semantic/models/";
    if (env.backends.onnx.wasm) {
      env.backends.onnx.wasm.wasmPaths = "/semantic/wasm/";
      env.backends.onnx.wasm.numThreads = 1;
    }
    const extract = await pipeline("feature-extraction", SEMANTIC_MODEL, { device: "wasm", dtype: "q8", local_files_only: true });
    extract.tokenizer.model_max_length = 192;
    return extract;
  }).catch(error => { modelPromise = null; throw error; });
  return modelPromise;
}

export async function embedSearchKeywords(keywords: string[]) {
  const index = await getIndex(); // Do not download a model if there is no compatible index.
  const extract = await getModel();
  const output = await extract(SEMANTIC_PREFIX + keywords.join(" "), { pooling: "cls", normalize: true });
  const vector = Array.from(output.data as Float32Array);
  if (vector.length !== SEMANTIC_DIMENSIONS || !vector.every(Number.isFinite)) throw new Error("Invalid query embedding");
  return { rows: index.rows, vector };
}
