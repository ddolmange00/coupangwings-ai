import type { PlaybookRes } from "@/ui/src/lib/api/contract/partner";
import { readPlaybook } from "@/lib/growth";

export const dynamic = "force-dynamic";

/** #57 참고사항 — 못 읽으면 cards 빈 배열 + reason(0 건으로 숨기지 않는다) */
export async function GET() {
  return Response.json({ ok: true, asOf: new Date().toISOString(), ...readPlaybook() } satisfies PlaybookRes);
}
