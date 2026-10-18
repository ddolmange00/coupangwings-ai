import { calcMargin, minMarginPrice } from "./margin.ts";
import { packSpec } from "./productMatch.ts";
import { PRODUCT_MARGIN_POLICY } from "./sourcingPolicy.ts";
import type {
  ListingChip,
  MarketRef,
  PriceAction,
  PriceSuggestion,
  StatusEvent,
} from "../ui/src/lib/api/contract/products.ts";

/**
 * 판매 중 상품 관리 — 등록 상태 칩 · 상태 이력 읽기 · 가격 점검(조정 제안). **순수 함수**(시험 대상). 파일·DB·쿠팡은 lib/listingCheckStore.ts.
 *
 * 쿠팡 명세(2026-10-11 developers.coupang.com 확인 + 실호출):
 *   상품 조회      GET …/seller-products/{id}            statusName = 심사중·임시저장·승인대기중·승인완료·부분승인완료·승인반려·상품삭제. 반려 사유 칸 없음.
 *   상태변경이력   GET …/seller-products/{id}/histories  명세는 data[].status 지만 실응답은 data[].statusName · comment · createdBy · createdAt(시간대 없는 한국 시각).
 *                  반려 사유가 실릴 수 있는 칸은 comment 하나뿐이다 — 반려 실물은 아직 못 봤다(2026-10-11 등록 4건: 임시저장 3 · 승인완료 1).
 *
 * 🔴 가격 제안은 **저장된 값만** 쓴다(원가 장부 · 등록 기록 · 초안 근거 · 상품 대조). 새 시세 조회(유료)를 하지 않는다.
 * 🔴 제안은 제안이다 — 바꾸는 것은 사람이 [이 가격으로 바꾸기]를 눌렀을 때만(옛 PATCH 라우트, approvals.log).
 *    예외 하나: 쿠팡 자동생성 옵션(우리가 등록하지 않은 묶음)이 최소마진가 아래면 lib/coupangMadeFloor.ts 가 스스로 올린다(대표님 2026-10-19).
 */

// ─────────────────────────────────────────────────────────────────────────
// 등록 상태
// ─────────────────────────────────────────────────────────────────────────

/** 쿠팡 상태어 → 칩. blocked = 노출제한 위반(lib/coupangOps.ts VIOLATION_TYPES severity 노출제한)이 붙었다 */
export function listingChip(statusName: string | null | undefined, blocked = false): ListingChip {
  const s = (statusName ?? "").replace(/\s+/g, "");
  if (!s) return "unknown";
  if (s.includes("반려")) return "rejected";
  if (s.includes("삭제")) return "deleted";
  if (s.includes("임시저장")) return "draft";
  if (s.includes("승인완료") || s.includes("판매중")) return blocked ? "limited" : "approved";
  if (s.includes("대기") || s.includes("심사") || s.includes("요청")) return "pending";
  return "unknown";
}

/** 시간대 없는 쿠팡 시각("2026-10-11T04:13:36")을 한국 시각으로 읽어 ISO 로. 못 읽으면 null */
export function kstIso(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const t = raw.trim();
  const withZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(t) ? t : `${t.replace(" ", "T")}+09:00`;
  const ms = Date.parse(withZone);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ") : null);

/**
 * 상태변경이력 응답 → 새것 먼저. 봉투(data 배열 / data.data 배열) 둘 다 받는다.
 * 상태 이름은 statusName(실응답) → status(명세) 순. 상태 이름이 없는 줄은 버리지 않고 "상태 모름"으로 둔다.
 */
export function parseHistories(body: unknown): { ok: true; events: StatusEvent[] } | { ok: false; reason: string } {
  const root = body as { data?: unknown } | null;
  const inner = root && typeof root === "object" ? root.data : undefined;
  const list = Array.isArray(inner) ? inner : inner && typeof inner === "object" && Array.isArray((inner as { data?: unknown }).data) ? (inner as { data: unknown[] }).data : null;
  if (!list) return { ok: false, reason: "상태 이력 응답에 data 배열이 없습니다" };
  const events: StatusEvent[] = list
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object")
    .map((x) => ({
      status: text(x.statusName) ?? text(x.status) ?? "상태 모름",
      comment: text(x.comment),
      by: text(x.createdBy),
      at: kstIso(x.createdAt),
    }));
  events.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return { ok: true, events };
}

/** 사유 칸이 빈 반려 — 지어내지 않고 모른다고 말한다 */
export const REJECT_REASON_UNKNOWN = "사유 모름 — 쿠팡 응답에 반려 설명이 없습니다. 쿠팡 Wing 상품 목록의 반려 사유를 확인하십시오";

/**
 * 반려 사유 — 지금 상태가 반려일 때만. 이력의 가장 최근 반려 줄 설명(comment)을 그대로(공백만 정리) 싣는다.
 * 🔴 쿠팡 문구를 다른 말로 바꾸지 않는다(실물을 아직 못 봐 번역 표를 만들 근거가 없다).
 */
export function rejectionOf(chip: ListingChip, events: readonly StatusEvent[]): { reason: string | null; at: string | null } | null {
  if (chip !== "rejected") return null;
  const hit = events.find((e) => e.status.includes("반려"));
  if (!hit) return { reason: events.length ? REJECT_REASON_UNKNOWN : null, at: null };
  const reason = hit.comment && hit.comment !== hit.status ? hit.comment : null;
  return { reason: reason ?? REJECT_REASON_UNKNOWN, at: hit.at };
}

/** 이력을 더 읽을 필요가 있는 상태 — 임시저장·승인완료는 상품 조회만으로 충분하다(호출 수를 줄인다) */
export function needsHistory(chip: ListingChip): boolean {
  return chip === "rejected" || chip === "pending" || chip === "unknown";
}

// ─────────────────────────────────────────────────────────────────────────
// 가격 점검
// ─────────────────────────────────────────────────────────────────────────

/**
 * 판정 문턱 — 이름 붙인 상수(근거 = 대표님 2026-10-11 지시의 X 자리).
 *   gap        같은 상품 값과 우리 값이 이만큼(10%) 넘게 벌어질 때만 움직인다 — 몇 % 차이로 매일 가격을 흔들지 않는다
 *   maxDays    같은 상품 시세가 이보다 오래되면(30일) 참고로만 — 묵은 값으로 가격을 내리지 않는다
 *   forceRatio 쿠팡은 50% 넘는 가격 변경을 forceSalePriceUpdate 없이 막는다 — 그런 제안은 한 번 누르기로 보내지 않는다
 */
export const PRICE_RULES = { gap: 0.1, maxDays: 30, forceRatio: 0.5 } as const;

export const ceil10 = (n: number) => Math.ceil(n / 10) * 10;
export const floor10 = (n: number) => Math.floor(n / 10) * 10;

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const pct = (r: number) => `${(r * 100).toFixed(1)}%`;

function ageDays(at: string | null, now: Date): number | null {
  if (!at) return null;
  const ms = Date.parse(at.length === 10 ? `${at}T00:00:00+09:00` : at);
  return Number.isNaN(ms) ? null : Math.floor((now.getTime() - ms) / 86_400_000);
}

/** 제목의 묶음 개수 — packSpec(표기 없으면 1). 여러 뜻으로 읽히면 null(모름) */
export function packCountOf(title: string): number | null {
  const p = packSpec(title);
  return p.ambiguous ? null : p.count;
}

/**
 * 저장된 같은 상품 시세 한 건을 판정에 쓸 수 있나 — 30일 안(잰 날을 알 때만).
 * 🔴 2026-10-18 대표님 가격 규칙: 리뷰 0이어도 같은 물건이 그 값에 걸려 있으면 판매가 상한이다(판매 흔적 조건 폐기 — lib/margin.ts judgeSale 과 같은 규칙).
 *    배송비를 모르면 상품가를 고객 부담 합계로 본다(상한을 낮게 잡는 쪽).
 * 🔴 price 는 그 시장 상품 하나(그 묶음)의 값이다 — 개당 값이 아니다. 묶음 개수는 제목에서 읽어 packCount 에 둔다.
 */
export function marketRef(
  input: Omit<MarketRef, "total" | "usable" | "why" | "packCount" | "perUnit">,
  now: Date,
): MarketRef {
  const total = input.price + (input.shippingFee ?? 0);
  const packCount = packCountOf(input.title);
  const days = ageDays(input.at, now);
  let why: string | null = null;
  if (days === null) why = "언제 잰 값인지 모릅니다";
  else if (days > PRICE_RULES.maxDays) why = `${days}일 전 값 — ${PRICE_RULES.maxDays}일이 넘어 가격 근거로 쓰지 않습니다`;
  return { ...input, total, usable: why === null, why, packCount, perUnit: null };
}

/** 옵션 하나의 구성 — 판매 한 건에 보내는 매입 단위 수 · 옵션 추가금 · 우리 상품 제목의 묶음 개수. 모르면 null */
export interface ItemBasis {
  units: number | null;
  addPrice: number | null;
  packCount: number | null;
}

export const NOT_COMPARABLE = "구성 수량·옵션이 달라 비교하지 않음";

/**
 * 같은 상품 값을 이 옵션과 비교해도 되나 — 되면 우리 구성으로 맞춘 값(개당 환산), 안 되면 사유.
 *   - 묶음 옵션(units > 1)·추가금 옵션·구성을 모르는 옵션 → 비교하지 않는다(같은 상품 값은 매입 상품 1개·기본 옵션 기준이다)
 *   - 시장 제목·우리 제목의 묶음 개수를 둘 다 알 때만 비교하고, 다르면 개당으로 환산해 우리 개수만큼 곱한다
 * 예) 2개 묶음 옵션 19,000원 vs 같은 상품 1개 10,000원 → "내림 10,000원" 이 아니라 비교하지 않음.
 */
export function compareBasis(m: MarketRef | null, item: ItemBasis): { market: MarketRef | null; block: string | null } {
  if (!m) return { market: null, block: null };
  if (item.units === null || item.addPrice === null) return { market: m, block: `${NOT_COMPARABLE} — 이 옵션의 묶음 수량·추가금을 등록 기록에서 찾지 못했습니다` };
  if (item.units > 1) return { market: m, block: `${NOT_COMPARABLE} — 이 옵션은 ${item.units}개 묶음이고 같은 상품 값은 1개 기준입니다` };
  if (item.addPrice > 0) return { market: m, block: `${NOT_COMPARABLE} — 추가금 ${won(item.addPrice)} 옵션이고 같은 상품 값은 기본 옵션 기준입니다` };
  if (m.packCount === null || item.packCount === null) return { market: m, block: `${NOT_COMPARABLE} — ${m.packCount === null ? "같은 상품" : "우리 상품"} 제목의 수량 표기를 읽지 못했습니다` };
  if (m.packCount === item.packCount) return { market: m, block: null };
  const total = Math.round((m.total / m.packCount) * item.packCount);
  return { market: { ...m, total, perUnit: { fromTotal: m.total, fromCount: m.packCount, toCount: item.packCount } }, block: null };
}

/** 여러 근거 중 하나 — 판정에 쓸 수 있는 것 중 **가장 싼 고객 부담 합계**(같은 물건의 최저가가 상한 — 2026-10-18), 없으면 참고용 최신 */
export function pickMarket(refs: readonly MarketRef[]): MarketRef | null {
  const usable = refs.filter((r) => r.usable);
  if (usable.length) return [...usable].sort((a, b) => a.total - b.total || (b.at ?? "").localeCompare(a.at ?? ""))[0] ?? null;
  return [...refs].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0] ?? null;
}

export interface PriceInput {
  vendorItemId: string | null;
  itemName: string;
  salePrice: number | null;
  /** 판매 한 건 원가. 모르면 null */
  cost: number | null;
  costNote: string;
  /** 셀러 부담 배송비(원가 장부). 원가를 모르면 null */
  shipping: number | null;
  feeRate: number;
  minMarginRate: number;
  /** "국내 위탁 최소 10%" 같은 이름 */
  minLabel: string;
  market: MarketRef | null;
  /** 같은 상품 값을 이 옵션과 비교하지 않는 이유(compareBasis) — 있으면 내림·올림 없이 참고로만 */
  marketBlock?: string | null;
  /** 열린 매입가 인상 경보(있으면 내림·올림 제안을 멈춘다) */
  costAlert: string | null;
  /** 판매 한 건에 보내는 매입 단위 수 — 개당 순이익 하한(1,000원)에 곱한다. 모르면 1 */
  units?: number | null;
  /** 쿠팡이 만든 옵션(자동생성 묶음)이면 그 설명 — 최소마진 관문이 자동으로 지킨다 */
  coupangMade?: string | null;
}

/**
 * 옵션 하나의 가격 제안. 순서:
 *   ① 판매가·원가 모름 → unknown
 *   ② 마진 < 최소마진 → raise(최소마진가, 10원 올림)
 *   ③ 매입가 인상 경보가 열려 있음 → keep(원가부터 갱신)
 *   ③-2 구성이 달라(묶음·추가금 옵션 · 수량 표기 모름) 비교할 수 없음 → keep(참고만)
 *   ④ 같은 상품 최저가(30일 안 · 리뷰 수 무관)보다 우리가 비쌈 → match(그 값 10원 내림 — 같은 물건 최저가 이하, 대표님 2026-10-18)
 *      단 최소마진가 아래면 keep + "가격으로 못 이김 — 판매중지·재검토"
 *   ⑤ 같은 상품이 10% 넘게 비쌈 → up(그 값보다 10원 싸게) — 덜 받고 있는 돈(10% 안은 흔들지 않는다)
 *   ⑥ 그 밖 → keep
 */
export function suggestPrice(p: PriceInput): PriceSuggestion {
  const base: PriceSuggestion = {
    vendorItemId: p.vendorItemId,
    itemName: p.itemName,
    salePrice: p.salePrice,
    cost: p.cost,
    costNote: p.costNote,
    shipping: p.shipping,
    margin: null,
    marginRate: null,
    minPrice: null,
    action: "unknown",
    suggested: null,
    marginAfter: null,
    marginRateAfter: null,
    reasons: [],
    applyBlock: null,
  };
  if (p.salePrice === null || !(p.salePrice > 0)) return { ...base, reasons: ["판매가 모름 — 쿠팡 상품 조회에 이 옵션의 판매가가 없습니다"] };
  if (p.cost === null || p.shipping === null) return { ...base, reasons: [p.costNote] };
  const price = p.salePrice;
  const shippingBearer = p.shipping > 0 ? "P" : "C";
  const at = (sell: number) => calcMargin({ sellPrice: sell, costPrice: p.cost!, shippingFee: p.shipping!, shippingBearer, categoryFeeRate: p.feeRate });
  const now = at(price);
  const rawMin = minMarginPrice(p.cost, p.shipping, shippingBearer, p.minMarginRate, p.feeRate);
  // 개당 순이익 하한(대표님 2026-10-18 "순이익 1000원 하한") — 마진율을 맞춰도 한 건 이익이 개수 × 1,000원보다 적으면 그 값까지 올린다
  const profitFloor = PRODUCT_MARGIN_POLICY.minimumUnitProfitKrw * Math.max(1, p.units ?? 1);
  const minPrice = rawMin === null ? null : ceil10(atLeastProfit(Math.max(rawMin, 10), profitFloor, (sell) => at(sell).margin));
  const head = { ...base, margin: now.margin, marginRate: now.marginRate, minPrice, coupangMade: p.coupangMade ?? null };
  const reasons: string[] = [];
  if (p.coupangMade) reasons.push(p.coupangMade);
  const floorLine = minPrice !== null && rawMin !== null && minPrice > ceil10(rawMin) ? ` — 개당 순이익 하한 ${won(profitFloor)} 때문에 마진율 기준보다 높습니다` : "";
  const done = (action: PriceAction, suggested: number | null): PriceSuggestion => {
    const after = suggested === null ? null : at(suggested);
    let applyBlock: string | null = null;
    if (suggested !== null) {
      if (p.vendorItemId === null) applyBlock = "승인 전(임시저장)이라 쿠팡이 옵션ID 를 아직 주지 않았습니다 — 승인된 뒤에 바꿀 수 있습니다";
      else if (Math.abs(suggested - price) / price > PRICE_RULES.forceRatio) applyBlock = "50% 넘게 바뀌는 가격입니다 — 쿠팡이 그냥은 막습니다. 옵션 칸에서 강제 체크 뒤 바꾸십시오";
    }
    return { ...head, action, suggested, marginAfter: after?.margin ?? null, marginRateAfter: after?.marginRate ?? null, reasons, applyBlock };
  };

  if (minPrice === null) {
    reasons.push(`수수료(${pct(p.feeRate * 1.1)})와 최소마진(${pct(p.minMarginRate)})을 합치면 100%를 넘어 어떤 값으로도 맞출 수 없습니다`);
    return done("unknown", null);
  }
  const m = p.market;
  const marketLine = m
    ? `같은 상품 ${won(m.total)}${m.perUnit ? `(${m.perUnit.fromCount}개 ${won(m.perUnit.fromTotal)} → 우리 ${m.perUnit.toCount}개로 환산)` : ""}${m.shippingFee ? `(배송비 ${won(m.shippingFee)} 포함)` : ""} · 리뷰 ${m.reviewCount ?? "모름"}${m.reviewCount !== null ? "개" : ""} · ${m.at ? m.at.slice(0, 10) : "날짜 모름"} ${m.source === "draft" ? "초안 근거" : m.source === "catalog" ? "쿠팡 같은 상품 페이지" : "상품 대조"}`
    : null;

  if (now.marginRate < p.minMarginRate || price < minPrice) {
    reasons.push(
      now.marginRate < p.minMarginRate
        ? `지금 마진 ${pct(now.marginRate)}(${won(now.margin)}) — ${p.minLabel}보다 낮습니다`
        : `지금 이익 ${won(now.margin)} — 개당 순이익 하한 ${won(profitFloor)}보다 적습니다`,
    );
    reasons.push(`최소마진가 ${won(minPrice)}으로 올리면 마진 ${pct(at(minPrice).marginRate)}(${won(at(minPrice).margin)})${floorLine}`);
    if (p.costAlert) reasons.push(`매입가 인상 경보가 열려 있습니다(${p.costAlert}) — 실제 마진은 더 낮을 수 있습니다`);
    if (m?.usable && m.total < minPrice) reasons.push(`${marketLine} — 올리면 같은 상품보다 비싸집니다(그래도 최소마진 아래로는 팔지 않습니다)`);
    return done("raise", minPrice);
  }
  reasons.push(`지금 마진 ${pct(now.marginRate)}(${won(now.margin)}) — ${p.minLabel} 이상`);
  if (p.costAlert) {
    reasons.push(`매입가 인상 경보가 열려 있습니다(${p.costAlert}) — 원가 장부가 옛값입니다. 원가부터 갱신한 뒤 다시 점검하십시오`);
    return done("keep", null);
  }
  if (!m) {
    reasons.push("같은 상품 시세 기록이 없습니다 — 마진만 확인했습니다");
    return done("keep", null);
  }
  if (p.marketBlock) {
    reasons.push(`참고: ${marketLine} — ${p.marketBlock}`);
    return done("keep", null);
  }
  if (!m.usable) {
    reasons.push(`참고: ${marketLine} — ${m.why}`);
    return done("keep", null);
  }
  const gap = (price - m.total) / price;
  if (price > m.total) {
    const target = floor10(m.total);
    if (target < minPrice) {
      reasons.push(`${marketLine} — 우리보다 ${pct(gap)} 쌉니다`);
      reasons.push(`따라가면 최소마진가 ${won(minPrice)} 아래라 가격으로 이길 수 없습니다 — 같은 물건이 더 싸게 걸려 있어 이 값으로는 팔리지 않습니다(판매중지·상품 재검토)`);
      return done("keep", null);
    }
    reasons.push(`${marketLine} — 우리보다 ${pct(gap)} 쌉니다`);
    reasons.push(`${won(target)}으로 맞춰도 마진 ${pct(at(target).marginRate)} — 최소마진 이상`);
    return done("match", target);
  }
  if (-gap > PRICE_RULES.gap) {
    const target = floor10(m.total) - 10;
    if (target > price) {
      reasons.push(`${marketLine} — 우리가 ${pct(-gap)} 싸게 팔고 있습니다`);
      reasons.push(`${won(target)}으로 올려도 같은 상품보다 10원 쌉니다 — 마진 ${pct(at(target).marginRate)}`);
      return done("up", target);
    }
  }
  reasons.push(`${marketLine} — 우리 값이 같은 상품 최저가 이하이고 차이가 ${pct(PRICE_RULES.gap)} 안이라 유지`);
  return done("keep", null);
}

/** 이익이 floor 이상이 되는 가장 낮은 판매가(start 이상) — 이익은 판매가에 대해 늘어난다(수수료 < 100%) */
export function atLeastProfit(start: number, floor: number, profitAt: (sell: number) => number): number {
  if (profitAt(start) >= floor) return start;
  let lo = start;
  let hi = start * 2;
  for (let i = 0; i < 40 && profitAt(hi) < floor; i += 1) hi *= 2;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (profitAt(mid) >= floor) hi = mid;
    else lo = mid;
  }
  return hi;
}

const ACTION_ORDER: readonly PriceAction[] = ["raise", "match", "up", "keep", "unknown"];

/** 상품 한 줄 요약 — 가장 급한 제안과 그 한 줄. 옵션이 여럿이면 몇 개에 걸리는지 */
export function summarizePrice(items: readonly PriceSuggestion[]): { action: PriceAction; needs: boolean; headline: string | null } {
  if (items.length === 0) return { action: "unknown", needs: false, headline: "옵션을 읽지 못했습니다" };
  const action = ACTION_ORDER.find((a) => items.some((i) => i.action === a)) ?? "unknown";
  const hit = items.filter((i) => i.action === action);
  const first = hit[0]!;
  const many = items.length > 1 && action !== "keep" ? ` · 옵션 ${items.length}개 중 ${hit.length}개` : "";
  const move = first.suggested !== null && first.salePrice !== null ? ` · ${won(first.salePrice)} → ${won(first.suggested)}` : "";
  const label: Record<PriceAction, string> = {
    raise: "최소마진 미달 — 올림",
    match: "같은 상품이 더 쌈 — 내림",
    up: "같은 상품보다 너무 쌈 — 올림",
    keep: "유지",
    unknown: "모름",
  };
  const needs = action === "raise" || action === "match" || action === "up";
  const headline = action === "unknown" ? `모름 — ${first.reasons[0] ?? "판정 재료 없음"}` : `${label[action]}${move}${many}`;
  return { action, needs, headline };
}

/** 옵션 판매 상태 요약(옵션 재고 조회 기준). 옵션이 없거나 하나도 못 읽었으면 "판매 상태 모름" */
export function saleSummary(items: readonly { onSale?: boolean | null; stock?: number | null }[]): import("../ui/src/lib/api/contract/products.ts").ListingSale {
  const total = items.length;
  const onSale = items.filter((i) => i.onSale === true).length;
  const stopped = items.filter((i) => i.onSale === false).length;
  const soldOut = items.filter((i) => i.onSale === true && i.stock === 0).length;
  const unknown = total - onSale - stopped;
  const label =
    total === 0 || unknown === total
      ? "판매 상태 모름"
      : stopped === total
        ? "판매중지"
        : soldOut > 0 && soldOut === onSale
          ? "품절"
          : soldOut > 0
            ? `판매중 ${onSale - soldOut}/${total} · 품절 ${soldOut}`
            : onSale === total
              ? "판매중"
              : `판매중 ${onSale}/${total}`;
  const tone = label === "판매중" ? "ok" : label === "판매 상태 모름" ? "neutral" : onSale - soldOut > 0 ? "pend" : "neg";
  return { total, onSale, stopped, soldOut, unknown, label, tone };
}

const wonText = (n: number) => `${n.toLocaleString("ko-KR")}원`;

/** 같은 상품 페이지 판정 — 다른 판매자가 있는 페이지에서 위너가 우리 최저 판매중 가격보다 싸면 노출 안 됨 */
export function catalogSummary(
  productId: string | null,
  stored: { page: { url: string; winnerPrice: number | null; winnerSeller: string | null; otherSellers: number; samePrice: number | null; notOnSale: boolean } | null; error: string | null; at: string } | null,
  items: readonly { onSale?: boolean | null; salePrice: number | null }[],
): import("../ui/src/lib/api/contract/products.ts").ListingCatalog | null {
  if (!productId) return null;
  const selling = items.filter((i) => i.onSale !== false && i.salePrice != null).map((i) => i.salePrice!);
  const ourPrice = selling.length ? Math.min(...selling) : null;
  const url = stored?.page?.url ?? `https://www.coupang.com/vp/products/${productId}`;
  if (!stored) return { productId, url, otherSellers: null, winnerPrice: null, winnerSeller: null, ourPrice, losing: false, note: "같은 상품 페이지를 아직 읽지 않았습니다(승인완료 상품만 점검 때 읽습니다)", at: null };
  if (!stored.page) return { productId, url, otherSellers: null, winnerPrice: null, winnerSeller: null, ourPrice, losing: false, note: `같은 상품 페이지를 읽지 못했습니다 — ${stored.error ?? "사유 모름"}`, at: stored.at };
  const pg = stored.page;
  const winner = pg.winnerPrice ?? pg.samePrice;
  const losing = pg.otherSellers > 0 && winner != null && ourPrice != null && winner < ourPrice;
  const note = pg.otherSellers > 0
    ? `같은 상품 페이지에 다른 판매자 ${pg.otherSellers}명${winner != null ? ` · 위너${pg.winnerSeller ? ` ${pg.winnerSeller}` : ""} ${wonText(winner)}` : ""}` +
      (losing ? ` < 우리 ${wonText(ourPrice!)} — 고객에게 우리 상품이 보이지 않습니다` : ourPrice != null && winner != null ? ` · 우리 ${wonText(ourPrice)}` : "")
    : pg.notOnSale
      ? "우리 단독 페이지 — 지금 판매 중이 아닙니다"
      : "우리 단독 페이지(다른 판매자 없음)";
  return { productId, url, otherSellers: pg.otherSellers, winnerPrice: winner, winnerSeller: pg.winnerSeller, ourPrice, losing, note, at: stored.at };
}
