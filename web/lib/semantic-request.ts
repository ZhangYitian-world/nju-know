import { SEMANTIC_MODEL, type SemanticHit } from "./semantic-candidates";
const SEMANTIC_API = "https://nju-know-search.zhangyitian-garden.workers.dev/semantic";

export async function fetchSemanticHits(keywords: string[], ids: string[], signal: AbortSignal): Promise<SemanticHit[]> {
  if (!keywords.length || !ids.length) return [];
  const response = await fetch(SEMANTIC_API, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: keywords.join(" ").slice(0, 300), ids }), signal,
  });
  if (!response.ok) throw new Error("Semantic search unavailable");
  const data = await response.json() as { model?: string; hits?: SemanticHit[] };
  if (data.model !== SEMANTIC_MODEL || !Array.isArray(data.hits)) throw new Error("Semantic response mismatch");
  return data.hits;
}
