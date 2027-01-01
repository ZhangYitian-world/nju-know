import { loadItems } from "@/lib/data";
import { isActivityCandidate, semanticText } from "@/lib/semantic-candidates";

export const dynamic = "force-static";

export function GET() {
  // Public records only. Regenerated together with the homepage by the existing scheduled builds.
  return Response.json({ rows: loadItems().filter(isActivityCandidate).map(item => ({ id: item.id, text: semanticText(item) })) });
}
