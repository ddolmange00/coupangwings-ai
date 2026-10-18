import type { ChecksRes, ListingCheck } from "@/ui/src/lib/api/contract/products";
import { env } from "@/lib/env";
import { runListingChecks } from "@/lib/listingCheckRun";
import { assembleCheck, withCheckInputs } from "@/lib/listingCheckStore";
import type { NextRequest } from "next/server";
import { fail, message } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function respond(refreshed: boolean, errors: string[], truncated: string | null, extraIssues: string[]): Response {
  return withCheckInputs((inputs, issues) => {
    const rows: ListingCheck[] = [...inputs.listings]
      .sort((a, b) => b.registered_at.localeCompare(a.registered_at))
      .map((l) => assembleCheck(l, inputs));
    const stamps = rows.map((r) => r.checkedAt);
    const oldestCheckedAt = stamps.length && stamps.every((s) => s !== null) ? ([...stamps].sort()[0] ?? null) : null;
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      rows,
      refreshed,
      errors,
      truncated,
      oldestCheckedAt,
      issues: [...extraIssues, ...issues],
    } satisfies ChecksRes);
  });
}

/** #41a 등록 상태·가격 점검 — 저장된 마지막 점검으로 판정한다(쿠팡 호출 0 · 부작용 0) */
export async function GET() {
  try {
    return respond(false, [], null, []);
  } catch (error) {
    return fail(`점검 기록을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}

/**
 * #41b 등록 상태·가격 점검 실행 — 이 앱 등록 상품(listings.json)을 쿠팡에서 읽어(상품 조회 · 반려/대기면 상태 이력) 마지막 상태로 저장한다.
 * 쿠팡은 캐시(scope products) 경유 · 순차 · 실호출 사이 250ms. 저장한 뒤 최소마진 관문(lib/coupangMadeFloor.ts)이
 * 쿠팡 자동생성 옵션을 최소마진가로 올리거나 판매중지한다(🔴 쿠팡 쓰기 — 그것만). 한 일은 issues 첫 줄들로 돌려준다.
 * ?fresh=1 = 사람이 [상태·가격 점검]을 눌렀다 — 상품 조회·이력 캐시를 비우고 새로 읽는다(화면 자동 점검은 캐시를 쓴다).
 * 같은 실행은 서버 정기 점검(instrumentation.ts)도 쓴다 — lib/listingCheckRun.ts.
 */
export async function POST(req: NextRequest) {
  if (!env().COUPANG_VENDOR_ID) return fail("쿠팡 업체코드가 설정되지 않아 상태를 읽지 못했습니다", 400);
  try {
    const done = await runListingChecks({ fresh: req.nextUrl.searchParams.get("fresh") === "1", catalog: true });
    return respond(true, done.errors, done.truncated, [...done.floor, ...(done.saveIssue ? [done.saveIssue] : [])]);
  } catch (error) {
    return fail(`상태 점검을 하지 못했습니다 — ${message(error)}`, 500);
  }
}
