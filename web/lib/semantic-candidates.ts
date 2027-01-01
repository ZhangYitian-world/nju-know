import type { Item } from "./dedupe";
import type { RequestCriteria } from "./query";
import { inspectActivity } from "./query";

export const SEMANTIC_MODEL = "Xenova/bge-small-zh-v1.5";
export const SEMANTIC_REVISION = "75c43b069aac4d136ba6bc1122f995fedcfd2781";
export const SEMANTIC_DIMENSIONS = 512;
export const SEMANTIC_THRESHOLD = 0.55;
export const SEMANTIC_PREFIX = "为这个句子生成表示以用于检索相关文章：";
export type SemanticRow = { id: string; text: string; vector: number[] };
export type Candidate = { item: Item; fit: ReturnType<typeof inspectActivity>; semantic?: boolean };

export function isActivityCandidate(item: Item) {
  return item.kind === "活动" && !/回顾|总结|圆满举办|顺利举办|成功举办|圆满落幕|取消通知/.test(`${item.title} ${item.summary}`);
}

export function semanticText(item: Item) {
  return `${item.title} ${item.summary} ${item.organizer}`;
}

export function semanticSupplement(items: Item[], criteria: RequestCriteria, original: Candidate[], rows: SemanticRow[], query: number[]): Candidate[] {
  if (!criteria.keywords.length || original.length >= 8 || query.length !== SEMANTIC_DIMENSIONS || !query.every(Number.isFinite)) return [];
  const existing = new Set(original.map(({ item }) => item.id));
  const byId = new Map(rows.map(row => [row.id, row]));
  const hard = { ...criteria, keywords: [] };
  const result = items.filter(isActivityCandidate).flatMap(item => {
    if (existing.has(item.id)) return [];
    const fit = inspectActivity(item, hard);
    // Unknown hard constraints are not eligible for semantic expansion.
    if (fit.conflicts.length || fit.facts.some(fact => fact.state === "unknown")) return [];
    const row = byId.get(item.id);
    if (!row || row.text !== semanticText(item) || row.vector.length !== query.length || !row.vector.every(Number.isFinite)) return [];
    const score = row.vector.reduce((sum, value, i) => sum + value * query[i], 0);
    return score >= SEMANTIC_THRESHOLD ? [{ item, fit, score }] : [];
  });
  return result.sort((a,b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
    .slice(0, Math.min(3, 8 - original.length))
    .map(({ item, fit }) => ({ item, fit, semantic: true }));
}
