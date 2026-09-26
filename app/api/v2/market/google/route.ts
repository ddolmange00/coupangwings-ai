import type { GoogleShoppingRes } from "@/ui/src/lib/api/contract/google";
import { searchGoogleShopping } from "@/lib/googleShopping";
import { fail, logWrite, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

/**
 * 구글 쇼핑 판매 목록 조회 — 등록·SKU 화면의 "시장 근거" 버튼(lib/googleShopping.ts).
 * 🔴 외부 호출 · Bright Data 월 무료 크레딧 1 사용(네이버 시세 수집과 같은 한도) — 누가 불렀는지 작업 기록에 남긴다.
 */
export async function POST(req: Request) {
  let b: { query?: unknown; title?: unknown };
  try {
    b = (await req.json()) as { query?: unknown; title?: unknown };
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const query = typeof b.query === "string" ? b.query.trim().slice(0, 100) : "";
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 200) : "";
  if (!query) return fail("query(검색어)가 필요합니다", 400);
  if (!title) return fail("title(우리 상품명 — 같은 상품을 가르는 기준)이 필요합니다", 400);
  const r = await searchGoogleShopping(query, title);
  logWrite(await workerName(), "google-shopping", query, r.ok ? `${r.items.length}건 · 남은 크레딧 ${r.remaining}` : `실패 — ${r.reason}`);
  if (!r.ok) return fail(r.reason, 502);
  return Response.json({
    ok: true,
    asOf: new Date().toISOString(),
    items: r.items.map((i) => ({ title: i.title, price: i.price, mall: i.mall, reviewCount: i.reviewCount, url: i.url, similarity: i.similarity, kind: i.kind })),
    unrelated: r.unrelated,
    dropped: r.dropped,
    remaining: r.remaining,
    shippingKnown: false,
  } satisfies GoogleShoppingRes);
}
