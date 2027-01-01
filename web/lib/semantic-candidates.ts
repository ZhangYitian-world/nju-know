import type { Item } from "./dedupe";
import type { RequestCriteria } from "./query";
import { inspectActivity } from "./query";

export const SEMANTIC_MODEL = "@cf/baai/bge-m3";
export type SemanticHit = { id: string; text: string; score: number };
export type Candidate = { item: Item; fit: ReturnType<typeof inspectActivity>; semantic?: boolean };

export function isActivityCandidate(item: Item) {
  return item.kind === "活动" && !/回顾|总结|圆满举办|顺利举办|成功举办|圆满落幕|取消通知/.test(`${item.title} ${item.summary}`);
}

export function semanticText(item: Item) {
  return `${item.title} ${item.summary} ${item.organizer}`.slice(0, 1600);
}

export function eligibleSemanticIds(items: Item[], criteria: RequestCriteria, original: Candidate[]) {
  if (!criteria.keywords.length || original.length >= 8) return [];
  const existing = new Set(original.map(({ item }) => item.id));
  const hard = { ...criteria, keywords: [] };
  return items.filter(isActivityCandidate).filter(item => {
    if (existing.has(item.id)) return false;
    const fit = inspectActivity(item, hard);
    return !fit.conflicts.length && !fit.facts.some(fact => fact.state === "unknown");
  }).map(item => item.id);
}

export function semanticSupplement(items: Item[], criteria: RequestCriteria, original: Candidate[], hits: SemanticHit[]): Candidate[] {
  const eligible = new Set(eligibleSemanticIds(items, criteria, original));
  const byId = new Map(items.map(item => [item.id, item]));
  const seen = new Set<string>();
  const result: Candidate[] = [];
  for (const hit of hits) {
    if (!hit || !eligible.has(hit.id) || seen.has(hit.id) || !Number.isFinite(hit.score)) continue;
    const item = byId.get(hit.id);
    // Reject stale data or a response that does not refer to this page's own record.
    if (!item || hit.text !== semanticText(item)) continue;
    seen.add(hit.id);
    result.push({ item, fit: inspectActivity(item, { ...criteria, keywords: [] }), semantic: true });
    if (result.length >= Math.min(3, 8 - original.length)) break;
  }
  return result;
}
