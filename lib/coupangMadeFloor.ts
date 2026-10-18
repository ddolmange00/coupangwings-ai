import type { ListingCheck } from "../ui/src/lib/api/contract/products.ts";
import { withApprovalLog } from "./approvalsLog.ts";
import type { CoupangResult } from "./coupang.ts";
import { PRICE_RULES } from "./listingCheck.ts";

/**
 * 최소마진 관문 — 쿠팡 자동생성 옵션(우리가 등록하지 않은 묶음)이 최소마진가 아래로 팔리지 않게 한다(대표님 2026-10-19:
 * "최소마진 아래로 안 내려가게 세팅하면 되잖아" — 자동생성옵션은 끄지 않는다).
 *
 * 쿠팡은 자동생성 옵션 가격을 스스로 매긴다(명세에 산식 없음). 점검(lib/listingCheckRun.ts)이 돌 때마다:
 *   ① 최소마진가(마진율 · 개당 순이익 1,000원 하한 — lib/listingCheck.ts suggestPrice) 아래 → 그 값으로 올린다
 *   ② 올리기를 쿠팡이 거절했거나 어떤 값으로도 최소마진을 못 맞추면 → 그 옵션만 판매중지(명세: 원치 않는 자동생성 옵션은 판매 중지)
 * 원가를 모르는 옵션은 손대지 않는다(마진을 모르는 채 바꾸지 않는다 — 화면 경고로 남는다). 이미 판매중지인 옵션도 건너뛴다.
 * 🔴 쿠팡 쓰기 — approvals.log 에 "자동 최소마진 관문"으로 남는다.
 */

export const FLOOR_WORKER = "자동 최소마진 관문";

export interface FloorTarget {
  sellerProductId: string;
  vendorItemId: string;
  itemName: string;
  salePrice: number;
  /** 올릴 값 — null 이면 어떤 값으로도 못 맞춰 판매중지 */
  to: number | null;
}

export interface FloorAction extends FloorTarget {
  done: "raised" | "stopped" | "failed";
  reason: string | null;
}

export interface FloorDeps {
  changePrice: (vendorItemId: string, price: number, force: boolean) => Promise<CoupangResult<unknown>>;
  stopSale: (vendorItemId: string) => Promise<CoupangResult<unknown>>;
  /** 쿠팡 쓰기 사이 쉬는 시간(시험은 0) */
  gapMs?: number;
}

/** 손볼 옵션 — 쿠팡 자동생성 · 승인된 상품 · 옵션ID 있음 · 판매중지 아님 · 원가 앎 · 최소마진가 아래(또는 못 맞춤) */
export function floorTargets(checks: readonly ListingCheck[]): FloorTarget[] {
  const out: FloorTarget[] = [];
  for (const c of checks) {
    if (c.chip !== "approved" || c.checkedAt === null) continue;
    for (const it of c.price.items) {
      if (!it.coupangMade || !it.vendorItemId || it.onSale === false || it.salePrice === null || it.cost === null) continue;
      if (it.minPrice === null) out.push({ sellerProductId: c.sellerProductId, vendorItemId: it.vendorItemId, itemName: it.itemName, salePrice: it.salePrice, to: null });
      else if (it.salePrice < it.minPrice) out.push({ sellerProductId: c.sellerProductId, vendorItemId: it.vendorItemId, itemName: it.itemName, salePrice: it.salePrice, to: it.minPrice });
    }
  }
  return out;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function enforcePriceFloor(checks: readonly ListingCheck[], deps: FloorDeps): Promise<FloorAction[]> {
  const gap = deps.gapMs ?? 300;
  const actions: FloorAction[] = [];
  for (const t of floorTargets(checks)) {
    let raiseFail: string | null = null;
    if (t.to !== null) {
      const to = t.to;
      // 50% 넘게 오르면 쿠팡이 강제 표시 없이는 막는다 — 최소마진가로 올리는 것이라 강제로 보낸다
      const force = Math.abs(to - t.salePrice) / t.salePrice > PRICE_RULES.forceRatio;
      const r = await withApprovalLog(
        { action: "item-price", worker: FLOOR_WORKER, target: t.vendorItemId, before: { price: t.salePrice, to, force }, extra: { sellerProductId: t.sellerProductId, rule: "coupang-made-floor" } },
        () => deps.changePrice(t.vendorItemId, to, force),
      );
      if (gap > 0) await sleep(gap);
      if (r.ok) {
        actions.push({ ...t, done: "raised", reason: null });
        continue;
      }
      raiseFail = r.reason;
    }
    const s = await withApprovalLog(
      { action: "item-stop", worker: FLOOR_WORKER, target: t.vendorItemId, before: { price: t.salePrice }, extra: { sellerProductId: t.sellerProductId, rule: "coupang-made-floor", raiseFail } },
      () => deps.stopSale(t.vendorItemId),
    );
    if (gap > 0) await sleep(gap);
    actions.push({
      ...t,
      done: s.ok ? "stopped" : "failed",
      reason: [raiseFail ? `가격 올리기 거절 — ${raiseFail}` : t.to === null ? "어떤 값으로도 최소마진을 못 맞춤" : null, s.ok ? null : `판매중지 실패 — ${s.reason}`].filter(Boolean).join(" · ") || null,
    });
  }
  return actions;
}

/** 사람이 읽는 한 줄 */
export function floorLine(a: FloorAction): string {
  const head = `${a.sellerProductId} ${a.itemName}`;
  if (a.done === "raised") return `${head} — 쿠팡 자동생성 옵션 ${a.salePrice.toLocaleString("ko-KR")}원 → 최소마진가 ${a.to!.toLocaleString("ko-KR")}원으로 올림`;
  if (a.done === "stopped") return `${head} — 쿠팡 자동생성 옵션 판매중지(${a.reason ?? "최소마진 못 맞춤"})`;
  return `${head} — 쿠팡 자동생성 옵션이 최소마진가 아래인데 올리지도 멈추지도 못했습니다(${a.reason ?? "사유 모름"}) — 쿠팡 Wing 에서 판매중지하십시오`;
}
