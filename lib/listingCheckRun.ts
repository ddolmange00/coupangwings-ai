import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { cachedCall, invalidate } from "./coupangCache.ts";
import { changeItemPrice, fetchItemInventory, fetchProductDetail, fetchProductHistories, stopItemSale } from "./coupangOps.ts";
import { readCatalogPage } from "./coupangLive.ts";
import { DB_PATH } from "./db.ts";
import { activeListings } from "./listings.ts";
import { assembleCheck, readStoredChecks, refreshChecks, withCheckInputs, writeStoredChecks } from "./listingCheckStore.ts";
import { enforcePriceFloor, floorLine } from "./coupangMadeFloor.ts";

/**
 * 등록 상태·가격 점검 한 번 — 쿠팡에서 읽어 저장(refreshChecks → writeStoredChecks)한 뒤 최소마진 관문(lib/coupangMadeFloor.ts)을 돌린다.
 * 화면 [상태·가격 점검](POST /api/v2/products/checks)과 서버 정기 점검(instrumentation.ts)이 같은 함수를 쓴다.
 * 동시에 두 번 부르면 같은 실행을 기다린다(쿠팡을 두 번 읽지 않는다).
 */
export interface CheckRunResult {
  errors: string[];
  truncated: string | null;
  saveIssue: string | null;
  /** 최소마진 관문이 한 일(사람이 읽는 줄) */
  floor: string[];
}

const RUN = Symbol.for("coupangwings.listingCheck.run");
const g = globalThis as unknown as Record<symbol, Promise<CheckRunResult> | undefined>;

export function runListingChecks(options: { fresh: boolean; catalog: boolean }): Promise<CheckRunResult> {
  const running = g[RUN];
  if (running) return running;
  if (options.fresh) {
    invalidate("products:detail");
    invalidate("products:histories");
    invalidate("products:inventory");
  }
  const run = (async (): Promise<CheckRunResult> => {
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
      catalog: options.catalog ? (pid) => readCatalogPage(pid) : undefined,
    });
    const saveIssue = r.rows.length ? writeStoredChecks(r.rows) : null;
    // 방금 저장한 점검으로 판정 → 쿠팡 자동생성 옵션이 최소마진가 아래면 올리거나 멈춘다
    const checks = withCheckInputs((inputs) => inputs.listings.map((l) => assembleCheck(l, inputs)));
    const acts = await enforcePriceFloor(checks, {
      changePrice: (vid, price, force) => changeItemPrice(vid, price, force),
      stopSale: (vid) => stopItemSale(vid),
    });
    if (acts.length) {
      invalidate("products");
      invalidate("home");
    }
    return { errors: r.errors, truncated: r.truncated, saveIssue, floor: acts.map(floorLine) };
  })();
  g[RUN] = run;
  run.finally(() => {
    if (g[RUN] === run) g[RUN] = undefined;
  }).catch(() => {});
  return run;
}
