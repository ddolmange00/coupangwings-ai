import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ChecksRes, ListingCheck } from "@/ui/src/lib/api/contract/products";
import { cachedCall, invalidate } from "@/lib/coupangCache";
import { fetchItemInventory, fetchProductDetail, fetchProductHistories } from "@/lib/coupangOps";
import { readCatalogPage } from "@/lib/coupangLive";
import { DB_PATH } from "@/lib/db";
import { env } from "@/lib/env";
import { activeListings } from "@/lib/listings";
import { assembleCheck, readStoredChecks, refreshChecks, withCheckInputs, writeStoredChecks } from "@/lib/listingCheckStore";
import type { NextRequest } from "next/server";
import { fail, message } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** 동시에 두 번 누르면 같은 실행을 기다린다(쿠팡을 두 번 읽지 않는다) */
const RUN = Symbol.for("coupangwings.listingCheck.run");
const g = globalThis as unknown as Record<symbol, Promise<{ errors: string[]; truncated: string | null; saveIssue: string | null }> | undefined>;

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
 * 쿠팡은 캐시(scope products) 경유 · 순차 · 실호출 사이 250ms. 쿠팡 **쓰기는 없다**(읽기 + 내 저장소 기록).
 * ?fresh=1 = 사람이 [상태·가격 점검]을 눌렀다 — 상품 조회·이력 캐시를 비우고 새로 읽는다(화면 자동 점검은 캐시를 쓴다).
 */
export async function POST(req: NextRequest) {
  if (!env().COUPANG_VENDOR_ID) return fail("쿠팡 업체코드가 설정되지 않아 상태를 읽지 못했습니다", 400);
  try {
    let run = g[RUN];
    if (!run) {
      if (req.nextUrl.searchParams.get("fresh") === "1") {
        invalidate("products:detail");
        invalidate("products:histories");
        invalidate("products:inventory");
      }
      run = (async () => {
        let prev = new Map();
        if (fs.existsSync(DB_PATH)) {
          const db = new DatabaseSync(DB_PATH, { readOnly: true });
          try {
            prev = readStoredChecks(db).rows;
          } finally {
            db.close();
          }
        }
        const r = await refreshChecks(activeListings(), prev, {
          detail: (id) => cachedCall(`products:detail:${id}`, () => fetchProductDetail(id)),
          histories: (id) => cachedCall(`products:histories:${id}`, () => fetchProductHistories(id)),
          inventory: (vid) => cachedCall(`products:inventory:${vid}`, () => fetchItemInventory(vid)),
          catalog: (pid) => readCatalogPage(pid),
        });
        const saveIssue = r.rows.length ? writeStoredChecks(r.rows) : null;
        return { errors: r.errors, truncated: r.truncated, saveIssue };
      })();
      g[RUN] = run;
      run.finally(() => {
        if (g[RUN] === run) g[RUN] = undefined;
      }).catch(() => {});
    }
    const done = await run;
    return respond(true, done.errors, done.truncated, done.saveIssue ? [done.saveIssue] : []);
  } catch (error) {
    return fail(`상태 점검을 하지 못했습니다 — ${message(error)}`, 500);
  }
}
