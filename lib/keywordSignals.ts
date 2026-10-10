import type { DatabaseSync } from "node:sqlite";
import { regularOfferIssue } from "./marketOffer.ts";
import type { KeywordReason, SignalKind } from "../ui/src/lib/api/contract/keywords.ts";
import { percentileOf, trendScore, type Anchors, type GradeSignals } from "./grade.ts";
import { minMarginRateFor, NEW_LISTING_POLICY } from "./sourcingPolicy.ts";
import { ensureSignalTables } from "./sourcingSchema.ts";
import { bundleTable, DEFAULT_BUNDLE_UNITS, type SupplySide } from "./supplyCompare.ts";
import { NAVER_REVIEW_SOURCES } from "./marketSources.ts";

/**
 * **추천 신호 — "왜 지금 이 키워드인가"** (대표님 승인 2026-09-26 "자동 소싱 1+2단계 — 신호 계산 + 추천 사유 카드").
 *
 * 수집 끝 채점 직전에 추천 풀 키워드마다 신호 7종을 재서 keyword_signal 에 굳히고(storeKeywordSignals),
 * 채점(lib/sourcingRun.ts scoreKeywordSnapshot)이 그것을 gradeKeyword 성분과 사유 카드(buildReasons)로 쓴다. 화면·Rust 는 읽기만 한다.
 *
 * 구조: 신호마다 **순수 계산 함수**(입력 = 이미 읽은 값, 시험 대상)와 **DB 읽기**(computeKeywordSignals)가 나뉜다.
 * score 는 0~1 이고 1 = 유리다(경쟁 과열도 "낮을수록 1"로 뒤집는다). 재료가 없으면 score null + evidence 에 무엇이 없는지 —
 * 0 으로 채우지 않는다(0 은 "나쁘다"는 주장이다).
 * 🔴 판단 규칙(임계·앵커)은 이 파일 한 곳이다. 화면·Rust 는 저장분(keyword_signal·keyword_score.reasons)을 읽기만 한다.
 */

export type { SignalKind };

export interface KeywordSignal {
  signal: SignalKind;
  /** 신호 원값 — 신호마다 뜻이 다르다(각 함수 머리말). 재료가 없으면 null */
  value: number | null;
  /** 0~1, 1 = 유리. 재료가 없으면 null */
  score: number | null;
  /** 판정에 쓴 표본 수 */
  n: number;
  /** 사람이 읽는 문장 — 숫자·기간·표본 수 포함. 모름이면 무엇이 없는지 */
  evidence: string;
  /** 재료의 기준 날짜(YYYY-MM-DD). 재료가 없으면 null */
  asOf: string | null;
}

/** 사유 카드의 모름 줄 순서이자 저장 순서 */
export const SIGNAL_ORDER: readonly SignalKind[] = [
  "salesVelocity",
  "priceRoom",
  "searchMomentum",
  "seasonality",
  "overheat",
  "supplyStability",
  "myResults",
];

/** 신호 재료를 보는 창 — 최근 28일(추천 풀 시세가 약 5일 주기로 돌아 창 안에 5~6회 쌓인다 — lib/sourcingCollector.ts MARKET_SHARE_OF_DAILY_ALLOWANCE) */
export const SIGNAL_WINDOW_DAYS = 28;

/** 매입 가능성도 다른 공급 신호와 같은 관측 창을 쓴다. 오래된 개수는 현재 근거가 아니다. */
export function supplyCountEvidence(count: number | null, observedAt: string | null, asOf: string): { count: number | null; note: string } {
  if (count == null) return { count: null, note: "도매 조회 안 함" };
  const raw = `도매 매물 ${count.toLocaleString("ko-KR")}건`;
  if (!observedAt) return { count: null, note: `${raw} — 관측일 미확인` };
  if (observedAt > asOf) return { count: null, note: `${raw} · ${observedAt} 관측 — 기준일 ${asOf} 이후 자료 제외` };
  if (observedAt < addDays(asOf, -SIGNAL_WINDOW_DAYS)) {
    return { count: null, note: `${raw} · 마지막 관측 ${observedAt} — 최근 ${SIGNAL_WINDOW_DAYS}일 공급 관측 없음, 매입 가능성 미확인` };
  }
  return { count, note: `${raw} · ${observedAt} 관측` };
}

// ─────────────────────────────────────────────────────────────────────────
// 실측 앵커 — 2026-09-26 실 DB(읽기 전용) market_item 중 리뷰 수가 있는(네이버 공급자) 키워드 139개,
// 그중 같은 상품 재관측이 3개 이상인 119개 · 이전 스냅샷이 있는 122개. 표본이 늘면 다시 뽑는다(측정 없이 손대지 말 것).
// grade.ts ANCHORS 와 같은 방식 — 풀 안 백분위는 풀이 작을 때(지금 리뷰 재료가 있는 풀 키워드 6개) 날마다 뒤집혀서 쓰지 않는다.
// ─────────────────────────────────────────────────────────────────────────

/** 상위 상품 주당 리뷰 증가 중앙값(건/주) — 중앙 21.9 · p90 81.1 */
export const VELOCITY_ANCHORS: Anchors = {
  p: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1],
  v: [0, 2.8, 9.3, 21.9, 42.7, 81.1, 648.7],
};
/** 최신 표본 상위 3개 상품의 리뷰 점유율 — 중앙 0.757 · p90 0.911 */
export const CONCENTRATION_ANCHORS: Anchors = {
  p: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1],
  v: [0.226, 0.605, 0.682, 0.757, 0.833, 0.911, 0.975],
};
/** 최신 표본 중 최근 28일 이전 스냅샷에 없던 상품 비율 — 하위 25%가 0 · 중앙 0.091 · p90 0.273 */
export const NEWCOMER_ANCHORS: Anchors = {
  p: [0, 0.5, 0.75, 0.9, 1],
  v: [0, 0.091, 0.182, 0.273, 0.5],
};

/** 판매 속도 최소 표본 — 같은 상품이 이 개수 이상, 첫 관측과 이 일수 이상 떨어져 다시 관측돼야 잰다(리뷰 하루치 요동을 속도로 읽지 않게) */
export const VELOCITY_MIN_PRODUCTS = 3;
export const VELOCITY_MIN_SPAN_DAYS = 3;
/** 판매 속도를 볼 상위 상품 수(최신 표본의 리뷰 많은 순) — 네이버 공급자 표본이 키워드당 ~11개라 거의 전부 */
export const VELOCITY_TOP_PRODUCTS = 10;
/** [가정] 가격 여유율 만점 — 판매 흔적 가격이 최소마진가보다 30% 이상 높으면 1(광고·반품을 먹고도 남는 폭) */
export const PRICE_ROOM_FULL = 0.3;
/** 검색 가속도 — 이만큼 이전 스냅샷과 비교한다(total_qc 가 최근 30일 합이라 28일 이상 떨어져야 거의 겹치지 않는 두 달이다) */
export const MOMENTUM_BASE_DAYS = 28;
/** 28일 이전 스냅샷이 없으면 이 일수 이상 떨어진 가장 이른 스냅샷까지만 쓴다 */
export const MOMENTUM_MIN_SPAN_DAYS = 21;
/** 경쟁 과열 최소 표본 — 최신 표본의 리뷰 수 있는 상품 */
export const OVERHEAT_MIN_ITEMS = 5;
/** 데이터랩 월별 추이 — 요청 개월 수(완결된 달 24개 = 두 해의 같은 달 비교) */
export const TREND_MONTHS = 24;
/** 두 해 월별 모양의 상관이 이 이상이면 "매년 반복"으로 본다 [가정] */
export const SEASON_REPEAT_CORR = 0.6;
/** 공급 안정성 — 첫·끝 관측이 이 일수 이상 떨어져야 변화로 본다 */
export const SUPPLY_MIN_SPAN_DAYS = 3;
/** [가정] 공급 안정성 감점 폭 — 매물 50% 감소 또는 원가 20% 상승이면 0 */
export const SUPPLY_DROP_FULL = 0.5;
export const SUPPLY_COST_RISE_FULL = 0.2;
/** 내 판매 결과를 보는 창(일) · [가정] 이 창에 30개 팔면 만점 */
export const MY_RESULTS_DAYS = 30;
export const MY_RESULTS_FULL_UNITS = 30;

/** 사유 카드 — score 가 이 이상이면 추천 이유, 이 이하면 주의 [가정 prior — 5단계 적중률로 조정] */
export const REASON_GOOD_SCORE = 0.65;
export const REASON_CAUTION_SCORE = 0.35;
export const REASON_MAX_GOOD = 3;
export const REASON_MAX_CAUTION = 2;

/** 데이터랩 하루 호출 상한 — 월 자체 한도 45,000(lib/naverApiHub.ts LIMITS.trend) 중 31일 × 400 = 12,400 만 쓴다(직접 검색 조회 몫을 남긴다) */
export const TREND_DAILY_CALL_LIMIT = 400;
/** 데이터랩 초당 제한(429)이면 이만큼 기다렸다 한 번만 다시 부른다 [가정 — 초당 한도라 1초면 풀린다] */
export const TREND_RATE_RETRY_MS = 1_000;
/** 연결 실패·5xx 가 이만큼 이어지면 남은 키워드를 멈춘다(네트워크·서버 장애 — 부를수록 15초 제한시간만 쌓인다) */
export const TREND_MAX_CONSECUTIVE_TRANSIENT = 3;
/** 추이 수집 전체 시간 상한 — 넘으면 남은 키워드는 다음 수집(최악 400건 × 15초 제한시간 = 100분이 수집 전체를 붙잡지 않게) */
export const TREND_COLLECT_MAX_MS = 10 * 60_000;
/**
 * 판매 속도·가격 여유·경쟁 과열의 재료 — **네이버 공급자** 표본만(market_item.source). product_id 가 네이버 상품 id(nvMid)이고
 * 리뷰 수가 네이버 리뷰다. 다나와(danawa_live)는 product_id 가 다나와 코드이고 리뷰 척도가 달라 섞으면 같은 상품 재관측·독점도가 틀어진다.
 * 실측 앵커(VELOCITY·CONCENTRATION·NEWCOMER_ANCHORS)도 네이버 공급자 표본에서 뽑았다.
 */
export { NAVER_REVIEW_SOURCES } from "./marketSources.ts";

// ─────────────────────────────────────────────────────────────────────────
// 작은 도구
// ─────────────────────────────────────────────────────────────────────────

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const num = (n: number) => Math.round(n).toLocaleString("ko-KR");
const pct = (x: number) => `${Math.round(x * 100)}%`;
const signedPct = (x: number) => `${x >= 0 ? "+" : ""}${Math.round(x * 100)}%`;

function dayNumber(date: string): number {
  return Math.round(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000);
}
/** 두 날짜(YYYY-MM-DD) 사이 일수(b − a) */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}
/** 날짜 + days 일(YYYY-MM-DD) */
export function addDays(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * 86_400_000).toISOString().slice(0, 10);
}
/** 달(YYYY-MM) + months */
function addMonths(month: string, months: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function unknown(signal: SignalKind, evidence: string, n = 0, asOf: string | null = null): KeywordSignal {
  return { signal, value: null, score: null, n, evidence, asOf };
}
/** 로컬 달(YYYY-MM) — 데이터랩 "진행 중인 달" 판정과 같은 달력(lib/naverApiHub.ts dropPartialPeriod) */
function localMonth(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * 신호 계산이 통째로 실패한 풀 키워드의 신호 7종 — 전부 모름이고 문장이 실패 사유다.
 * 🔴 "계산 대상 아님"(신호 행 없음 — gradeKeyword 가 신호 성분을 근거 비율 분모에서 뺀다)과 구분한다: 풀 키워드는 계산 대상이었으므로
 *    신호 성분이 미확인으로 분모에 남고, 사유 카드에 unknown 줄로 실패가 보인다(lib/sourcingCollector.ts storeKeywordScores).
 */
export function failedSignals(reason: string): KeywordSignal[] {
  return SIGNAL_ORDER.map((signal) => unknown(signal, `신호 계산 실패 — ${reason}`));
}

// ─────────────────────────────────────────────────────────────────────────
// ① 판매 속도 — value = 상위 상품 주당 리뷰 증가 중앙값(건/주)
// ─────────────────────────────────────────────────────────────────────────

export interface ReviewObservation {
  /** 네이버 상품 id(nvMid — market_item.product_id) */
  productId: string;
  date: string;
  reviews: number;
}

/**
 * 같은 상품(nvMid)이 두 스냅샷 이상 잡혔을 때 그 사이 리뷰가 몇 건 늘었나를 주당으로 편다.
 * 리뷰는 구매의 일부만 남기므로 절대 판매량이 아니라 **판매 속도의 대리값**이다. 리뷰가 줄어든 관측(병합·삭제)은 0 으로 본다.
 * 최소 표본: 최신 스냅샷 상위 VELOCITY_TOP_PRODUCTS 개 중 VELOCITY_MIN_SPAN_DAYS 일 이상 떨어져 다시 관측된 상품이 VELOCITY_MIN_PRODUCTS 개 이상.
 * score = VELOCITY_ANCHORS 백분위.
 */
export function salesVelocitySignal(observations: readonly ReviewObservation[]): KeywordSignal {
  const obs = observations.filter((o) => o.productId && Number.isFinite(o.reviews));
  if (!obs.length) {
    return unknown("salesVelocity", `최근 ${SIGNAL_WINDOW_DAYS}일 리뷰 수를 주는 시장 표본(네이버 공급자) 없음 — 시세 배치가 이 키워드를 아직 돌지 않았습니다`);
  }
  const latest = obs.reduce((max, o) => (o.date > max ? o.date : max), obs[0].date);
  const snapshots = new Set(obs.map((o) => o.date)).size;
  // 같은 상품·같은 날이 여러 줄이면(상품명만 다른 행) 큰 값 하나로
  const latestByProduct = new Map<string, number>();
  for (const o of obs) if (o.date === latest) latestByProduct.set(o.productId, Math.max(latestByProduct.get(o.productId) ?? 0, o.reviews));
  const top = [...latestByProduct.entries()].sort((a, b) => b[1] - a[1]).slice(0, VELOCITY_TOP_PRODUCTS);
  const weekly: number[] = [];
  let from = latest;
  for (const [productId, reviews] of top) {
    const earlier = obs.filter((o) => o.productId === productId && o.date < latest).sort((a, b) => (a.date < b.date ? -1 : 1));
    const first = earlier[0];
    if (!first) continue;
    const span = daysBetween(first.date, latest);
    if (span < VELOCITY_MIN_SPAN_DAYS) continue;
    const sameDay = earlier.filter((o) => o.date === first.date).reduce((max, o) => Math.max(max, o.reviews), 0);
    weekly.push((Math.max(0, reviews - sameDay) / span) * 7);
    if (first.date < from) from = first.date;
  }
  if (weekly.length < VELOCITY_MIN_PRODUCTS) {
    return unknown(
      "salesVelocity",
      `같은 상품 재관측 ${weekly.length}개 — 최소 ${VELOCITY_MIN_PRODUCTS}개(${VELOCITY_MIN_SPAN_DAYS}일 이상 간격) 필요 · 시세 스냅샷 ${snapshots}회(${latest} 기준)`,
      weekly.length,
      latest,
    );
  }
  const value = median(weekly);
  return {
    signal: "salesVelocity",
    value,
    score: percentileOf(VELOCITY_ANCHORS, value),
    n: weekly.length,
    evidence: `상위 상품 ${weekly.length}개 리뷰 주 +${num(value)}건(중앙) · ${from}~${latest}`,
    asOf: latest,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ② 가격 여유 — value = (판매 흔적 가격 중앙값 − 위탁 최소마진가) ÷ 판매 흔적 가격 중앙값
// ─────────────────────────────────────────────────────────────────────────

export interface SupplySnapshot {
  date: string;
  count: number;
  /** 도매 목록 가격 중앙값(supply_daily.median_cost). 없으면 null */
  medianCost: number | null;
  /** 목록 최저가 상품의 배송비·부담 주체(supply_daily.ship_fee·ship_bearer — S 무료 · P 선결제 · C 구매자) */
  shipFee: number | null;
  shipBearer: string | null;
}

/**
 * 판매 흔적(리뷰 1건 이상 — lib/margin.ts priceEvidenceOf "sold") 시장 가격의 중앙값에서 위탁 최소마진가(10% — minMarginRateFor("supply"))를 뺀 여유.
 * 최소마진가 = lib/supplyCompare.ts bundleTable(도매 목록 중앙가 · 셀러 부담 배송비) — SKU 화면의 묶음 원가표와 같은 함수.
 * 🔴 원가는 **목록 중앙가**다(상세 확정 원가가 아니다 — lib/margin.ts purchaseCost 머리말). 키워드 단계의 여유를 가늠하는 값이지 SKU 판정이 아니다.
 * 🔴 배송비 규칙은 목록 최저가 상품의 배송비를 "주문 1건에 한 번"으로 본다(고정배송비 해석 — supplyCompare.ts 머리말의 가설과 같다).
 * 묶음: 1·2·3·5개 묶음의 여유율도 재서 1개보다 나으면 문장에 붙인다. 묶음 판매가 = 판매 흔적 가격 × 개수로 본다 [가정 — 묶음 할인 미반영].
 *   점수는 1개 기준 여유로만 매긴다(묶음 가정이 점수를 부풀리지 않게).
 * 최소 표본 = NEW_LISTING_POLICY.bandMinSamples(3). score = 여유율 ÷ PRICE_ROOM_FULL(0 이하 0, 30% 이상 1).
 */
export function priceRoomSignal(input: {
  /** 최신 시장 표본 중 판매 흔적(리뷰 ≥ 1) 상품의 가격 */
  soldPrices: readonly number[];
  marketDate: string | null;
  supply: SupplySnapshot | null;
}): KeywordSignal {
  const supply = input.supply;
  if (!supply || !(typeof supply.medianCost === "number" && supply.medianCost > 0)) {
    return unknown("priceRoom", `최근 ${SIGNAL_WINDOW_DAYS}일 도매 원가(도매매 목록 중앙가) 미수집 — 최소마진가를 낼 수 없습니다`);
  }
  const bearer = supply.shipBearer;
  if (bearer !== "S" && bearer !== "P" && bearer !== "C") {
    return unknown("priceRoom", `도매 배송비 부담 주체 미확인(ship_bearer=${bearer ?? "없음"}) — 최소마진가를 낼 수 없습니다`, 0, supply.date);
  }
  if (bearer === "P" && supply.shipFee == null) {
    return unknown("priceRoom", "도매 선결제 배송비 금액 미확인 — 최소마진가를 낼 수 없습니다", 0, supply.date);
  }
  const sold = input.soldPrices.filter((p) => Number.isFinite(p) && p > 0);
  if (sold.length < NEW_LISTING_POLICY.bandMinSamples || !input.marketDate) {
    return unknown(
      "priceRoom",
      `판매 흔적(리뷰 1건 이상) 시장 표본 ${sold.length}건 — 최소 ${NEW_LISTING_POLICY.bandMinSamples}건 필요`,
      sold.length,
      input.marketDate,
    );
  }
  const soldMedian = median(sold);
  const minMarginRate = minMarginRateFor("supply");
  const side: SupplySide = {
    market: "supply",
    label: "위탁(도매매)",
    url: "",
    available: true,
    reason: null,
    unitPrice: supply.medianCost,
    moq: 1,
    tiers: [],
    shippingRule: {
      type: "고정배송비",
      bearer,
      fee: bearer === "S" ? 0 : (supply.shipFee ?? 0),
      perUnits: null,
      raw: `도매 목록 최저가 상품 배송비 ${supply.shipFee ?? "—"}원 · ${bearer}`,
      unknown: null,
    },
  };
  const rows = bundleTable({ side, units: DEFAULT_BUNDLE_UNITS, outboundShippingFee: 0, minMarginRate });
  const one = rows[0];
  if (one.minMarginPrice == null) {
    return unknown("priceRoom", `최소마진가를 낼 수 없습니다 — ${one.note}`, sold.length, input.marketDate);
  }
  const room = (soldMedian - one.minMarginPrice) / soldMedian;
  let best = { units: 1, room };
  for (const row of rows.slice(1)) {
    if (row.minMarginPrice == null) continue;
    const revenue = soldMedian * row.units;
    const r = (revenue - row.minMarginPrice) / revenue;
    // 0.5%p 안의 차이는 같은 것으로 본다 — 작은 묶음이 낫다(사는 사람이 많다)
    if (r > best.room + 0.005) best = { units: row.units, room: r };
  }
  return {
    signal: "priceRoom",
    value: room,
    score: clamp01(room / PRICE_ROOM_FULL),
    n: sold.length,
    evidence:
      `판매 흔적 상품 ${sold.length}개 중앙 ${won(soldMedian)} − 최소마진가 ${won(one.minMarginPrice)}` +
      `(도매 목록 중앙 ${won(supply.medianCost)}·위탁 ${Math.round(minMarginRate * 100)}%) = 여유 ${signedPct(room)}` +
      (best.units > 1 ? ` · ${best.units}개 묶음이면 여유 ${signedPct(best.room)}` : ""),
    asOf: input.marketDate,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ③ 검색 가속도 — value = 지금 월검색 ÷ 28일 전 월검색 − 1
// ─────────────────────────────────────────────────────────────────────────

/**
 * 비교할 이전 스냅샷 — asOf 보다 MOMENTUM_BASE_DAYS 일 이상 앞선 것 중 가장 가까운 것,
 * 없으면 MOMENTUM_MIN_SPAN_DAYS 일 이상 앞선 것 중 가장 이른 것. 둘 다 없으면 null.
 */
export function pickMomentumBase(dates: readonly string[], asOf: string): string | null {
  const earlier = dates.filter((d) => d < asOf).sort();
  const far = earlier.filter((d) => daysBetween(d, asOf) >= MOMENTUM_BASE_DAYS);
  if (far.length) return far[far.length - 1];
  const near = earlier.filter((d) => daysBetween(d, asOf) >= MOMENTUM_MIN_SPAN_DAYS);
  return near.length ? near[0] : null;
}

/**
 * keyword_daily.total_qc(최근 30일 검색량 — 검색광고 키워드도구) 두 스냅샷 비교. 28일 이상 떨어뜨려 두 30일 창이 거의 겹치지 않게 한다.
 * score = lib/grade.ts trendScore(배율) — 0.5배 0 · 1배 0.5 · 2배 이상 1(데이터랩 유행 성분과 같은 식).
 */
export function searchMomentumSignal(input: {
  now: { date: string; qc: number } | null;
  /** pickMomentumBase 가 고른 비교 날짜. 고를 스냅샷이 없으면 null */
  baseDate: string | null;
  /** 그 날짜의 이 키워드 월검색. 그날 스냅샷에 키워드가 없으면 null */
  baseQc: number | null;
  /** 가장 이른 수집 스냅샷 — 비교 날짜가 없을 때 사유에 싣는다 */
  earliest: string | null;
}): KeywordSignal {
  if (!input.now) return unknown("searchMomentum", "이 스냅샷의 월 검색량 없음");
  if (!input.baseDate) {
    return unknown(
      "searchMomentum",
      `비교할 ${MOMENTUM_MIN_SPAN_DAYS}일 이전 스냅샷 없음${input.earliest ? `(가장 이른 수집 ${input.earliest})` : ""}`,
      1,
      input.now.date,
    );
  }
  if (input.baseQc == null) {
    return unknown("searchMomentum", `비교 날짜 ${input.baseDate} 스냅샷에 이 키워드 없음 — 그때는 수집 범위 밖이었습니다`, 1, input.now.date);
  }
  const base = { date: input.baseDate, qc: input.baseQc };
  if (!(base.qc > 0)) {
    return unknown("searchMomentum", `${base.date} 월 검색량 0 — 배율을 낼 수 없습니다`, 2, input.now.date);
  }
  const ratio = input.now.qc / base.qc;
  const span = daysBetween(base.date, input.now.date);
  return {
    signal: "searchMomentum",
    value: ratio - 1,
    score: trendScore(ratio),
    n: 2,
    evidence: `월 검색 ${num(input.now.qc)}회(${input.now.date}) — ${span}일 전 ${num(base.qc)}회(${base.date}) 대비 ${signedPct(ratio - 1)}`,
    asOf: input.now.date,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ④ 계절성 — value = 작년 "다음 두 달" 평균 ÷ 최근 12개월 평균
// ─────────────────────────────────────────────────────────────────────────

function pearson(a: readonly number[], b: readonly number[]): number | null {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i += 1) {
    cov += (a[i] - ma) * (b[i] - mb);
    va += (a[i] - ma) ** 2;
    vb += (b[i] - mb) ** 2;
  }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : null;
}

/**
 * 데이터랩 24개월(완결된 달) 월별 상대지표로 본다 — 같은 키워드의 달끼리만 비교한다(상대지표라 키워드 사이 비교는 무의미).
 *   매년 반복 = 앞 12개월과 뒤 12개월의 달별 모양 상관 ≥ SEASON_REPEAT_CORR
 *   다가오는 달 = 작년 같은 시기의 "이번 달 다음 두 달" 평균 ÷ 최근 12개월 평균(연평균 대비 몇 배)
 *   score = 반복이면 trendScore(그 배율)(작년 다음 두 달이 연평균의 2배 이상이면 1 · 절반 이하면 0), 반복이 아니면 0.5(계절성 판단 안 함 — 중립)
 *   🔴 배율 0(매년 반복인데 작년 다음 두 달 검색이 0)은 가장 강한 음의 신호라 0 이다 — trendScore(0)=null(모름)로 흘리지 않는다.
 * 전년 같은 달 대비(yoy)는 문장에만 싣는다.
 * 창 = 기준 달의 전달까지 24개월. 달이 바뀌면 저장분이 23/24 가 되므로 수집(collectKeywordTrends)이 "창을 덮는가"로 다시 받는다.
 */
export function seasonalitySignal(input: {
  months: readonly { month: string; ratio: number }[];
  /** 기준 날짜(스냅샷) — 이 달은 진행 중이라 쓰지 않는다 */
  asOf: string;
  /** 추이를 받은 날(YYYY-MM-DD) */
  fetchedOn: string | null;
  /** 받지 못한 이유(keyword_trend_fetch) — 없으면 null */
  missingReason: string | null;
}): KeywordSignal {
  const current = input.asOf.slice(0, 7);
  const last = addMonths(current, -1);
  const byMonth = new Map(input.months.filter((m) => m.month < current).map((m) => [m.month, m.ratio]));
  if (byMonth.size === 0) {
    return unknown("seasonality", input.missingReason ?? `데이터랩 ${TREND_MONTHS}개월 월별 추이 미수집 — 다음 수집에서 받습니다`);
  }
  const window = Array.from({ length: TREND_MONTHS }, (_, i) => addMonths(last, i - (TREND_MONTHS - 1)));
  const have = window.filter((m) => byMonth.has(m));
  if (have.length < TREND_MONTHS) {
    return unknown("seasonality", `데이터랩 월별 추이 ${have.length}/${TREND_MONTHS}개월(${window[0]}~${last}) — 두 해 비교에 모자랍니다`, have.length, input.fetchedOn);
  }
  const y1 = window.slice(0, 12).map((m) => byMonth.get(m)!);
  const y2 = window.slice(12).map((m) => byMonth.get(m)!);
  const yearMean = y2.reduce((s, x) => s + x, 0) / 12;
  if (!(yearMean > 0)) return unknown("seasonality", "최근 12개월 데이터랩 추이가 전부 0 — 검색이 너무 적습니다", TREND_MONTHS, input.fetchedOn);
  const corr = pearson(y1, y2);
  const next = [addMonths(current, 1 - 12), addMonths(current, 2 - 12)];
  const lift = (byMonth.get(next[0])! + byMonth.get(next[1])!) / 2 / yearMean;
  const repeat = corr != null && corr >= SEASON_REPEAT_CORR;
  const lastYear = byMonth.get(addMonths(last, -12))!;
  const yoy = lastYear > 0 ? byMonth.get(last)! / lastYear : null;
  const monthWord = (m: string) => `${Number(m.slice(5, 7))}월`;
  return {
    signal: "seasonality",
    value: lift,
    score: !repeat ? 0.5 : lift <= 0 ? 0 : trendScore(lift),
    n: TREND_MONTHS,
    evidence:
      (repeat
        ? `작년 ${monthWord(next[0])}~${monthWord(next[1])} 검색이 연평균의 ${lift.toFixed(2)}배 · 2년 월별 모양 상관 ${corr!.toFixed(2)}(매년 반복)`
        : `매년 반복 모양 아님(2년 월별 상관 ${corr == null ? "계산 불가" : corr.toFixed(2)}) — 계절성 판단 안 함`) +
      (yoy != null ? ` · ${monthWord(last)} 전년 대비 ${yoy.toFixed(2)}배` : ""),
    asOf: input.fetchedOn,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ⑤ 경쟁 과열 — value = 과열도(0~1, 두 비율의 실측 백분위 평균), score = 1 − 과열도
// ─────────────────────────────────────────────────────────────────────────

/**
 * 리뷰 독점도(최신 표본 상위 3개 상품의 리뷰 점유율)와 새 상품 비율(최신 표본 중 최근 28일 이전 스냅샷에 없던 nvMid)을
 * 실측 분포 백분위로 바꿔 평균한다. 독점도가 높으면 1페이지를 몇 상품이 쥐고 있고, 새 상품이 많으면 셀러가 몰려드는 중이다.
 * 최소 표본 = 리뷰 수 있는 상품 OVERHEAT_MIN_ITEMS 개. 이전 스냅샷이 없으면 독점도만, 리뷰 합이 0 이면 새 상품 비율만 쓴다.
 * 🔴 같은 상품(nvMid)이 한 스냅샷에 여러 줄이면(상품명만 다른 행) 한 상품으로 합친다(큰 리뷰 수 하나 — 판매 속도와 같은 규칙).
 *    합치지 않으면 한 상품의 리뷰가 두세 번 세져 독점도가 부풀고 표본 수가 늘어 보인다. product_id 가 빈 줄은 합칠 근거가 없어 따로 센다.
 */
export function overheatSignal(input: {
  latest: readonly { productId: string; reviews: number }[];
  latestDate: string | null;
  /** 최신보다 앞선 창 안 스냅샷의 nvMid 들. 이전 스냅샷이 없으면 null */
  previousIds: ReadonlySet<string> | null;
}): KeywordSignal {
  const byProduct = new Map<string, { productId: string; reviews: number }>();
  const anonymous: { productId: string; reviews: number }[] = [];
  for (const i of input.latest) {
    if (!Number.isFinite(i.reviews)) continue;
    if (!i.productId) {
      anonymous.push(i);
      continue;
    }
    const seen = byProduct.get(i.productId);
    if (!seen || i.reviews > seen.reviews) byProduct.set(i.productId, i);
  }
  const items = [...byProduct.values(), ...anonymous];
  if (items.length < OVERHEAT_MIN_ITEMS || !input.latestDate) {
    return unknown(
      "overheat",
      `리뷰 수를 주는 시장 표본 ${items.length}개 — 최소 ${OVERHEAT_MIN_ITEMS}개 필요`,
      items.length,
      input.latestDate,
    );
  }
  const reviews = items.map((i) => Math.max(0, i.reviews)).sort((a, b) => b - a);
  const total = reviews.reduce((s, x) => s + x, 0);
  const concentration = total > 0 ? (reviews[0] + (reviews[1] ?? 0) + (reviews[2] ?? 0)) / total : null;
  const ids = [...new Set(items.map((i) => i.productId).filter(Boolean))];
  const fresh = input.previousIds && ids.length ? ids.filter((id) => !input.previousIds!.has(id)).length : null;
  const newcomer = fresh == null ? null : fresh / ids.length;
  const heats = [
    concentration == null ? null : percentileOf(CONCENTRATION_ANCHORS, concentration),
    newcomer == null ? null : percentileOf(NEWCOMER_ANCHORS, newcomer),
  ].filter((h): h is number => h != null);
  if (!heats.length) {
    return unknown("overheat", "리뷰 합 0 이고 이전 스냅샷이 없어 독점도·새 상품 비율을 낼 수 없습니다", items.length, input.latestDate);
  }
  const heat = heats.reduce((s, x) => s + x, 0) / heats.length;
  return {
    signal: "overheat",
    value: heat,
    score: 1 - heat,
    n: items.length,
    evidence:
      [
        concentration == null ? null : `상위 3개 상품이 리뷰의 ${pct(concentration)}`,
        newcomer == null ? "이전 스냅샷 없음(새 상품 비율 미확인)" : `최근 ${SIGNAL_WINDOW_DAYS}일 새로 나타난 상품 ${pct(newcomer)}(${fresh}/${ids.length})`,
      ]
        .filter(Boolean)
        .join(" · ") + ` · ${input.latestDate}`,
    asOf: input.latestDate,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ⑥ 공급 안정성 — value = 매물 수 변화율(끝 ÷ 처음 − 1)
// ─────────────────────────────────────────────────────────────────────────

/**
 * 도매매 매물 수·목록 중앙가의 창 안 첫 관측 → 끝 관측 변화. 매물이 줄거나 원가가 오르면 위탁 품절·마진 붕괴 위험이다.
 * score = 1 − max(매물 감소율 ÷ 50%, 원가 상승률 ÷ 20%) [가정]. 관측 2회 미만이거나 간격이 SUPPLY_MIN_SPAN_DAYS 미만이면 모름.
 */
export function supplyStabilitySignal(rows: readonly SupplySnapshot[]): KeywordSignal {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!sorted.length) return unknown("supplyStability", `최근 ${SIGNAL_WINDOW_DAYS}일 도매 매물 수집 이력 없음`);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (sorted.length < 2 || daysBetween(first.date, last.date) < SUPPLY_MIN_SPAN_DAYS) {
    return unknown(
      "supplyStability",
      `도매 수집 ${sorted.length}회(${first.date}~${last.date}) — 변화 판단에 ${SUPPLY_MIN_SPAN_DAYS}일 이상 떨어진 2회 필요 · 지금 매물 ${num(last.count)}건`,
      sorted.length,
      last.date,
    );
  }
  const countChange = first.count > 0 ? last.count / first.count - 1 : last.count > 0 ? 0 : -1;
  const costChange =
    first.medianCost != null && first.medianCost > 0 && last.medianCost != null && last.medianCost > 0
      ? last.medianCost / first.medianCost - 1
      : null;
  const penalty = Math.max(
    clamp01(-countChange / SUPPLY_DROP_FULL),
    costChange == null ? 0 : clamp01(costChange / SUPPLY_COST_RISE_FULL),
  );
  return {
    signal: "supplyStability",
    value: countChange,
    score: 1 - penalty,
    n: sorted.length,
    evidence:
      `도매 매물 ${num(first.count)}→${num(last.count)}건(${signedPct(countChange)})` +
      (costChange == null ? " · 원가 중앙 미확인" : ` · 원가 중앙 ${won(first.medianCost!)}→${won(last.medianCost!)}(${signedPct(costChange)})`) +
      ` · ${first.date}~${last.date}`,
    asOf: last.date,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// ⑦ 내 판매 결과 — value = 최근 30일 판매 개수
// ─────────────────────────────────────────────────────────────────────────

/**
 * 이 키워드로 등록한 상품(product_draft status listed)의 최근 30일 주문(ops_order_line).
 * 🔴 연결 고리는 상품명뿐이다 — 쿠팡 등록(app/api/products/create)이 sellerProductName = 초안 제목 앞 100자로 보내고,
 *    주문 장부에는 그 이름이 온다. 등록 id 로 잇는 표가 아직 없다(가정: 등록 후 이름을 바꾸면 놓친다).
 * 장부가 비었으면 모름(판매 기록 없음) — 0 이 아니다. score = log₁₀(개수+1) ÷ log₁₀(31) [가정: 30일 30개 = 1].
 */
export function myResultsSignal(input: {
  /** 주문 장부에 행이 하나라도 있나 */
  ledger: boolean;
  /** 이 키워드로 등록된 초안 수 */
  listed: number;
  orders: { lines: number; units: number };
  asOf: string;
}): KeywordSignal {
  if (!input.ledger) return unknown("myResults", "판매 기록 없음 — 주문 장부(ops_order_line)가 비어 있습니다");
  if (input.listed === 0) return unknown("myResults", "이 키워드로 등록한 상품 없음 — 내 판매 결과를 잴 수 없습니다");
  const units = Math.max(0, input.orders.units);
  return {
    signal: "myResults",
    value: units,
    score: clamp01(Math.log10(units + 1) / Math.log10(MY_RESULTS_FULL_UNITS + 1)),
    n: input.orders.lines,
    evidence: `등록 ${input.listed}개 · 최근 ${MY_RESULTS_DAYS}일 주문 ${num(input.orders.lines)}건 ${num(units)}개`,
    asOf: input.asOf,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 사유 카드 — 규칙 한 곳
// ─────────────────────────────────────────────────────────────────────────

/**
 * 신호 → 사유 카드(ui/src/lib/api/contract/keywords.ts KeywordReason). 순서·개수가 계약이다:
 *   good(score ≥ REASON_GOOD_SCORE, 점수 높은 순 최대 3) → caution(score ≤ REASON_CAUTION_SCORE, 낮은 순 최대 2) → unknown(score null 전부, SIGNAL_ORDER 순).
 * 그 사이(중립)는 싣지 않는다 — 추천 이유도 주의도 아니다. 같은 점수는 SIGNAL_ORDER 순.
 * 🔴 계약의 signal 은 신호 7종뿐이라 채점 성분(입찰가·수요 등)은 사유 줄이 되지 못한다 — 그것들은 components 로 이미 보인다.
 */
export function buildReasons(signals: readonly KeywordSignal[]): KeywordReason[] {
  const rank = (s: KeywordSignal) => SIGNAL_ORDER.indexOf(s.signal);
  const scored = signals.filter((s): s is KeywordSignal & { score: number } => s.score != null && Number.isFinite(s.score));
  const good = scored
    .filter((s) => s.score >= REASON_GOOD_SCORE)
    .sort((a, b) => b.score - a.score || rank(a) - rank(b))
    .slice(0, REASON_MAX_GOOD);
  const caution = scored
    .filter((s) => s.score <= REASON_CAUTION_SCORE)
    .sort((a, b) => a.score - b.score || rank(a) - rank(b))
    .slice(0, REASON_MAX_CAUTION);
  const missing = signals.filter((s) => s.score == null).sort((a, b) => rank(a) - rank(b));
  const card = (s: KeywordSignal, tone: KeywordReason["tone"]): KeywordReason => ({ signal: s.signal, tone, text: s.evidence, asOf: s.asOf });
  return [...good.map((s) => card(s, "good")), ...caution.map((s) => card(s, "caution")), ...missing.map((s) => card(s, "unknown"))];
}

/** 신호 → gradeKeyword 입력(lib/grade.ts GradeSignals). 내 판매 결과는 채점 성분이 아니다(사유 카드에만). */
export function gradeSignalsOf(signals: readonly KeywordSignal[] | null | undefined): GradeSignals | null {
  if (!signals?.length) return null;
  const out: GradeSignals = {};
  for (const s of signals) {
    if (s.signal === "myResults") continue;
    out[s.signal] = { score: s.score, evidence: s.evidence };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// DB 읽기 — 재료를 모아 순수 함수에 넘긴다
// ─────────────────────────────────────────────────────────────────────────

const hasTable = (db: DatabaseSync, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

/**
 * 키워드마다 신호 7종을 잰다 — 읽기만 한다(쓰기는 storeKeywordSignals).
 * 🔴 keyword_daily 는 **날짜×키워드 PK** 로만 읽는다(keyword 단독 조회는 344만 행 색인 스캔 — 키워드당 ~80ms 실측 2026-09-26).
 *    market_item·supply_daily 는 (keyword, snapshot_date …) 색인으로 창만 읽는다.
 * 표가 없으면 그 신호는 모름(사유에 표 이름) — 시험 DB·옛 설치본에서도 죽지 않는다.
 */
export function computeKeywordSignals(
  db: DatabaseSync,
  snapshotDate: string,
  keywords: readonly string[],
): Map<string, KeywordSignal[]> {
  const out = new Map<string, KeywordSignal[]>();
  const unique = [...new Set(keywords.filter(Boolean))];
  if (!unique.length) return out;
  const from = addDays(snapshotDate, -SIGNAL_WINDOW_DAYS);

  const tables = {
    daily: hasTable(db, "keyword_daily"),
    item: hasTable(db, "market_item"),
    supply: hasTable(db, "supply_daily"),
    trend: hasTable(db, "keyword_trend_monthly") && hasTable(db, "keyword_trend_fetch"),
    orders: hasTable(db, "ops_order_line") && hasTable(db, "product_draft"),
  };

  // 검색 가속도 — 스냅샷 날짜 목록은 한 번만(날짜 색인 idx_keyword_daily_date_qc 를 덮개 색인으로 훑는다, 실측 183ms)
  const dates = tables.daily
    ? (db.prepare("SELECT DISTINCT snapshot_date AS d FROM keyword_daily WHERE snapshot_date <= ?").all(snapshotDate) as { d: string }[]).map((r) => r.d)
    : [];
  const baseDate = pickMomentumBase(dates, snapshotDate);
  const readQc = tables.daily ? db.prepare("SELECT total_qc AS qc FROM keyword_daily WHERE snapshot_date = ? AND keyword = ?") : null;

  // 네이버 공급자 표본만(NAVER_REVIEW_SOURCES 머리말) — 색인 idx_market_item_keyword(keyword, snapshot_date, source) 안에서 거른다
  const readItems = tables.item
    ? db.prepare(
        `SELECT product_id, name, snapshot_date, review_count, price FROM market_item
          WHERE keyword = ? AND snapshot_date BETWEEN ? AND ? AND review_count IS NOT NULL
            AND source IN (${NAVER_REVIEW_SOURCES.map((s) => `'${s}'`).join(",")})`,
      )
    : null;
  const readSupply = tables.supply
    ? db.prepare(
        `SELECT snapshot_date, supply_count, median_cost, ship_fee, ship_bearer FROM supply_daily
          WHERE keyword = ? AND market = 'supply' AND snapshot_date BETWEEN ? AND ? ORDER BY snapshot_date`,
      )
    : null;
  const readTrend = tables.trend ? db.prepare("SELECT month, ratio FROM keyword_trend_monthly WHERE keyword = ?") : null;
  const readFetch = tables.trend ? db.prepare("SELECT fetched_at, status, reason FROM keyword_trend_fetch WHERE keyword = ?") : null;

  const ledger = tables.orders ? Boolean(db.prepare("SELECT 1 FROM ops_order_line LIMIT 1").get()) : false;
  const readListed = tables.orders ? db.prepare("SELECT COUNT(*) AS n FROM product_draft WHERE keyword = ? AND status = 'listed'") : null;
  const readOrders = tables.orders
    ? db.prepare(
        `SELECT COUNT(*) AS lines, COALESCE(SUM(quantity), 0) AS units FROM ops_order_line
           WHERE order_date >= ? AND order_date < ? AND seller_product_name IN (
            SELECT substr(title, 1, 100) FROM product_draft WHERE keyword = ? AND status = 'listed')`,
      )
    : null;

  for (const keyword of unique) {
    const signals: KeywordSignal[] = [];

    // ① ② ⑤ 시장 표본(네이버 공급자 · 리뷰 수가 있는 것)
    const rawItems = readItems
      ? (readItems.all(keyword, from, snapshotDate) as { product_id: string; name: string; snapshot_date: string; review_count: number; price: number }[])
      : [];
    const items = rawItems.filter((row) => regularOfferIssue(row.name) === null);
    const latestDate = items.reduce<string | null>((max, r) => (max == null || r.snapshot_date > max ? r.snapshot_date : max), null);
    const latestItems = latestDate ? items.filter((r) => r.snapshot_date === latestDate) : [];
    signals.push(
      readItems
        ? salesVelocitySignal(items.map((r) => ({ productId: r.product_id, date: r.snapshot_date, reviews: r.review_count })))
        : unknown("salesVelocity", "시장 표본 표(market_item) 없음"),
    );

    const supplyRows = readSupply
      ? (readSupply.all(keyword, from, snapshotDate) as {
          snapshot_date: string;
          supply_count: number;
          median_cost: number | null;
          ship_fee: number | null;
          ship_bearer: string | null;
        }[]).map(
          (r): SupplySnapshot => ({
            date: r.snapshot_date,
            count: r.supply_count,
            medianCost: r.median_cost,
            shipFee: r.ship_fee,
            shipBearer: r.ship_bearer,
          }),
        )
      : [];
    signals.push(
      readItems && readSupply
        ? priceRoomSignal({
            soldPrices: latestItems.filter((r) => r.review_count > 0).map((r) => r.price),
            marketDate: latestDate,
            supply: supplyRows.at(-1) ?? null,
          })
        : unknown("priceRoom", "시장 표본(market_item) 또는 도매 수집(supply_daily) 표 없음"),
    );

    // ③ 검색 가속도 — 날짜×키워드 PK
    if (readQc) {
      const now = readQc.get(snapshotDate, keyword) as { qc: number } | undefined;
      const base = baseDate ? (readQc.get(baseDate, keyword) as { qc: number } | undefined) : undefined;
      signals.push(
        searchMomentumSignal({
          now: now ? { date: snapshotDate, qc: now.qc } : null,
          baseDate,
          baseQc: base ? base.qc : null,
          earliest: dates[0] ?? null,
        }),
      );
    } else {
      signals.push(unknown("searchMomentum", "키워드 스냅샷 표(keyword_daily) 없음"));
    }

    // ④ 계절성
    if (readTrend && readFetch) {
      const fetched = readFetch.get(keyword) as { fetched_at: string; status: string; reason: string | null } | undefined;
      const months = readTrend.all(keyword) as { month: string; ratio: number }[];
      signals.push(
        seasonalitySignal({
          months,
          asOf: snapshotDate,
          fetchedOn: fetched ? fetched.fetched_at.slice(0, 10) : null,
          missingReason:
            fetched?.status === "failed"
              ? `데이터랩 추이 조회 실패(${fetched.fetched_at.slice(0, 10)}) — ${fetched.reason ?? "사유 없음"}`
              : fetched?.status === "empty"
                ? `데이터랩이 추이를 주지 않음(${fetched.fetched_at.slice(0, 10)}) — ${fetched.reason ?? "검색량 부족"}`
                : null,
        }),
      );
    } else {
      signals.push(unknown("seasonality", "데이터랩 추이 표(keyword_trend_monthly) 없음"));
    }

    // ⑤ 경쟁 과열 — 최신 표본 vs 창 안 이전 스냅샷의 nvMid
    const previous = latestDate ? items.filter((r) => r.snapshot_date < latestDate && r.product_id) : [];
    signals.push(
      readItems
        ? overheatSignal({
            latest: latestItems.map((r) => ({ productId: r.product_id, reviews: r.review_count })),
            latestDate,
            previousIds: previous.length ? new Set(previous.map((r) => r.product_id)) : null,
          })
        : unknown("overheat", "시장 표본 표(market_item) 없음"),
    );

    if (rawItems.length > items.length) {
      for (const signal of signals) if (["salesVelocity", "priceRoom", "overheat"].includes(signal.signal)) {
        signal.evidence += ` · 판매 조건이 다른 관측 ${rawItems.length - items.length}건 제외`;
      }
    }

    // ⑥ 공급 안정성
    signals.push(readSupply ? supplyStabilitySignal(supplyRows) : unknown("supplyStability", "도매 수집 표(supply_daily) 없음"));

    // ⑦ 내 판매 결과
    if (readListed && readOrders) {
      const listed = Number((readListed.get(keyword) as { n: number }).n ?? 0);
      const orders = ledger && listed
        ? (readOrders.get(addDays(snapshotDate, 1 - MY_RESULTS_DAYS), addDays(snapshotDate, 1), keyword) as { lines: number; units: number })
        : { lines: 0, units: 0 };
      signals.push(myResultsSignal({ ledger, listed, orders: { lines: Number(orders.lines), units: Number(orders.units) }, asOf: snapshotDate }));
    } else {
      signals.push(unknown("myResults", "판매 기록 없음 — 주문 장부(ops_order_line) 표 없음"));
    }

    out.set(keyword, signals.sort((a, b) => SIGNAL_ORDER.indexOf(a.signal) - SIGNAL_ORDER.indexOf(b.signal)));
  }
  return out;
}

export interface SignalStoreResult {
  keywords: number;
  /** 신호별 재료가 있어 score 를 낸 키워드 수 */
  known: Record<SignalKind, number>;
}

/** 스냅샷 하나의 신호를 통째로 갈아 끼운다(채점 표와 같은 방식 — 사라진 키워드가 남지 않게). */
export function storeKeywordSignals(db: DatabaseSync, snapshotDate: string, signals: Map<string, KeywordSignal[]>): SignalStoreResult {
  ensureSignalTables(db);
  const known = Object.fromEntries(SIGNAL_ORDER.map((s) => [s, 0])) as Record<SignalKind, number>;
  const insert = db.prepare(
    `INSERT INTO keyword_signal(snapshot_date, keyword, signal, value, score, n, evidence, as_of)
     VALUES(?,?,?,?,?,?,?,?)`,
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM keyword_signal WHERE snapshot_date = ?").run(snapshotDate);
    for (const [keyword, list] of signals) {
      for (const s of list) {
        insert.run(snapshotDate, keyword, s.signal, s.value, s.score, s.n, s.evidence, s.asOf);
        if (s.score != null) known[s.signal] += 1;
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { keywords: signals.size, known };
}

/** 저장된 신호 — 표가 없으면 빈 맵(채점 전·옛 DB). keywords 를 주면 그 키워드만. */
export function readKeywordSignals(db: DatabaseSync, snapshotDate: string, keywords?: readonly string[]): Map<string, KeywordSignal[]> {
  const out = new Map<string, KeywordSignal[]>();
  if (!hasTable(db, "keyword_signal")) return out;
  const rows = (
    keywords
      ? keywords.length
        ? db
            .prepare(
              `SELECT keyword, signal, value, score, n, evidence, as_of FROM keyword_signal
                WHERE snapshot_date = ? AND keyword IN (${keywords.map(() => "?").join(",")})`,
            )
            .all(snapshotDate, ...keywords)
        : []
      : db.prepare("SELECT keyword, signal, value, score, n, evidence, as_of FROM keyword_signal WHERE snapshot_date = ?").all(snapshotDate)
  ) as { keyword: string; signal: SignalKind; value: number | null; score: number | null; n: number; evidence: string; as_of: string | null }[];
  for (const r of rows) {
    const list = out.get(r.keyword) ?? [];
    list.push({ signal: r.signal, value: r.value, score: r.score, n: r.n, evidence: r.evidence, asOf: r.as_of });
    out.set(r.keyword, list);
  }
  for (const list of out.values()) list.sort((a, b) => SIGNAL_ORDER.indexOf(a.signal) - SIGNAL_ORDER.indexOf(b.signal));
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// 데이터랩 월별 추이 수집 — 계절성 재료(A2)
// ─────────────────────────────────────────────────────────────────────────

export interface TrendCollectDeps {
  /** 키워드 1개의 월별 추이(lib/naverApiHub.ts fetchSearchTrends([k], fetch, months)) — 시험은 가짜를 넣는다 */
  fetchTrend: (keyword: string, months: number) => Promise<{ ok: true; data: { period: string; ratio: number }[] } | { ok: false; reason: string }>;
  now: () => Date;
  /** 초당 제한(429) 재시도 전 기다림 — 시험은 즉시 돌아오는 가짜를 넣는다 */
  sleep: (ms: number) => Promise<void>;
}

export interface TrendCollectResult {
  /** 받을 차례였던 키워드(저장분이 필요한 창을 이미 덮는 것 제외) */
  due: number;
  /** 이번에 부른 수(하루 상한 안 · 429 재시도는 한 건으로 센다) */
  called: number;
  ok: number;
  empty: number;
  failed: number;
  /** 하루 상한·멈춤·시간 상한 때문에 다음으로 미룬 수 */
  deferred: number;
  /** 사람이 읽는 한 줄(수집 요약 notes 에 그대로) */
  note: string;
}

/**
 * 실패 사유 → 대응(사유 글은 lib/naverApiHub.ts call·chargeable·apiHubCredentials 가 만든다).
 *   stop      월·일 자체 한도, 키 없음·틀림(401), 권한(403) — 남은 키워드도 같은 이유로 실패한다
 *   rate      초당 제한(429 — "초당 한도"라는 글이 있지만 한도 소진이 아니다) — 짧게 기다렸다 한 번 더
 *   transient 연결 실패(제한시간 포함)·5xx — 한 건은 넘어가고 이어지면 멈춘다
 *   keyword   그 밖(응답 형식 등) — 그 키워드만 실패
 */
export function classifyTrendFailure(reason: string): "stop" | "rate" | "transient" | "keyword" {
  if (/자체 한도|키가|키를|API HUB 401|API HUB 응답 403/.test(reason)) return "stop";
  if (/API HUB 429/.test(reason)) return "rate";
  if (/API HUB 연결 실패|API HUB 응답 5\d\d/.test(reason)) return "transient";
  return "keyword";
}

/**
 * 저장된 추이가 기준 달의 계절성 창(전달까지 TREND_MONTHS 개월)을 이미 덮는가 — 덮으면 다시 부르지 않는다.
 *   ok     저장된 마지막 달 ≥ 전달(데이터랩이 준 달이 24개보다 적어도 — 새 키워드 — 받을 수 있는 만큼 받은 것이다)
 *   empty  이번 달에 이미 물었다(값이 없던 키워드는 새 달이 생기면 다시 묻는다)
 *   failed 덮지 않는다(다음 수집에서 다시)
 * 🔴 "받은 지 N일"로 재면 달이 바뀐 뒤 그 N일 동안 저장분이 23/24 개월이라 계절성이 미확인으로 떨어진다(2026-09-26 검수).
 */
export function trendCovers(last: { status: string; fetchedAt: string; lastMonth: string | null }, now: Date): boolean {
  const current = localMonth(now);
  if (last.status === "ok") return last.lastMonth != null && last.lastMonth >= addMonths(current, -1);
  if (last.status === "empty") return localMonth(new Date(last.fetchedAt)) >= current;
  return false;
}

/**
 * 추천 풀 키워드의 데이터랩 24개월 월별 추이를 keyword_trend_monthly 에 쌓는다.
 *   대상 = 저장분이 창을 덮지 않는 것(trendCovers). 순서 = 한 번도 안 받은 것 → 받은 지 오래된 것 → 가나다.
 *     달이 바뀌면 풀 전체가 한꺼번에 대상이 되고, 하루 상한 안에서 이 순서로 나눠 받는다(남은 것은 다음 수집).
 *   하루 상한 = TREND_DAILY_CALL_LIMIT − 최근 24시간에 이미 부른 수(keyword_trend_fetch.fetched_at).
 *   진행 중인 달은 저장하지 않는다(lib/naverApiHub.ts dropPartialPeriod 와 같은 이유 — 며칠치만 집계된 값).
 * 실패 대응은 classifyTrendFailure — 한도·키·권한은 즉시 멈춤, 429 는 TREND_RATE_RETRY_MS 뒤 1회 재시도,
 * 연결 실패·5xx 는 TREND_MAX_CONSECUTIVE_TRANSIENT 회 이어지면 멈춤, 전체는 TREND_COLLECT_MAX_MS 안에서만.
 * 부른 키워드의 실패는 keyword_trend_fetch 에 사유와 함께 남기고(계절성 unknown 문장이 된다) 멈춘 사유는 note 에 싣는다.
 */
export async function collectKeywordTrends(db: DatabaseSync, keywords: readonly string[], deps: TrendCollectDeps): Promise<TrendCollectResult> {
  ensureSignalTables(db);
  const now = deps.now();
  const started = now.getTime();
  const dayCut = new Date(now.getTime() - 86_400_000).toISOString();
  const readFetch = db.prepare(
    `SELECT f.fetched_at AS fetchedAt, f.status AS status,
            (SELECT MAX(m.month) FROM keyword_trend_monthly m WHERE m.keyword = f.keyword) AS lastMonth
       FROM keyword_trend_fetch f WHERE f.keyword = ?`,
  );
  const due = [...new Set(keywords.filter(Boolean))]
    .map((keyword) => ({ keyword, last: readFetch.get(keyword) as { fetchedAt: string; status: string; lastMonth: string | null } | undefined }))
    .filter((k) => !k.last || !trendCovers(k.last, now))
    .sort((a, b) => (a.last?.fetchedAt ?? "").localeCompare(b.last?.fetchedAt ?? "") || a.keyword.localeCompare(b.keyword));
  const usedToday = Number((db.prepare("SELECT COUNT(*) AS n FROM keyword_trend_fetch WHERE fetched_at > ?").get(dayCut) as { n: number }).n ?? 0);
  const budget = Math.max(0, TREND_DAILY_CALL_LIMIT - usedToday);
  const targets = due.slice(0, budget);

  const current = localMonth(now);
  const saveFetch = db.prepare(
    `INSERT INTO keyword_trend_fetch(keyword, fetched_at, status, months, reason) VALUES(?,?,?,?,?)
     ON CONFLICT(keyword) DO UPDATE SET fetched_at=excluded.fetched_at, status=excluded.status, months=excluded.months, reason=excluded.reason`,
  );
  const clearMonths = db.prepare("DELETE FROM keyword_trend_monthly WHERE keyword = ?");
  const saveMonth = db.prepare("INSERT INTO keyword_trend_monthly(keyword, month, ratio, fetched_at) VALUES(?,?,?,?)");

  let called = 0;
  let ok = 0;
  let empty = 0;
  let failed = 0;
  const failures: string[] = [];
  let stopped: string | null = null;
  let retried = 0;
  let transientRun = 0;
  for (const [index, { keyword }] of targets.entries()) {
    if (deps.now().getTime() - started >= TREND_COLLECT_MAX_MS) {
      stopped = `시간 상한 ${TREND_COLLECT_MAX_MS / 60_000}분 도달 — 남은 ${num(targets.length - index)}건은 다음 수집`;
      break;
    }
    let result = await deps.fetchTrend(keyword, TREND_MONTHS);
    if (!result.ok && classifyTrendFailure(result.reason) === "rate") {
      retried += 1;
      await deps.sleep(TREND_RATE_RETRY_MS);
      result = await deps.fetchTrend(keyword, TREND_MONTHS);
    }
    const kind = result.ok ? null : classifyTrendFailure(result.reason);
    if (!result.ok && kind === "stop") {
      // 부르지 못한 것(자체 한도·키)은 기록하지 않는다 — 하루 상한을 깎지 않게
      stopped = result.reason;
      break;
    }
    // 재시도 뒤에도 429 면 연결 장애와 같이 센다 — "한도 소진"이면 남은 키워드도 같은 답을 받는다
    transientRun = kind === "transient" || kind === "rate" ? transientRun + 1 : 0;
    called += 1;
    const at = deps.now().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!result.ok) {
        failed += 1;
        if (failures.length < 3) failures.push(`${keyword}: ${result.reason}`);
        saveFetch.run(keyword, at, "failed", 0, result.reason.slice(0, 300));
      } else {
        const months = result.data
          .map((p) => ({ month: p.period.slice(0, 7), ratio: p.ratio }))
          .filter((p) => /^\d{4}-\d{2}$/.test(p.month) && p.month < current && Number.isFinite(p.ratio));
        if (!months.length || months.every((p) => p.ratio <= 0)) {
          empty += 1;
          saveFetch.run(keyword, at, "empty", months.length, "데이터랩이 월별 값을 주지 않았습니다(검색량 부족 추정)");
        } else {
          ok += 1;
          clearMonths.run(keyword);
          for (const p of months) saveMonth.run(keyword, p.month, p.ratio, at);
          saveFetch.run(keyword, at, "ok", months.length, null);
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (transientRun >= TREND_MAX_CONSECUTIVE_TRANSIENT) {
      stopped = `연결 실패·5xx·초당 제한이 ${transientRun}회 이어짐(마지막: ${result.ok ? "" : result.reason}) — 남은 ${num(targets.length - index - 1)}건은 다음 수집`;
      break;
    }
  }
  const deferred = due.length - called;
  const note =
    `데이터랩 ${TREND_MONTHS}개월 추이 — 대상 ${num(due.length)}건 중 ${num(called)}건 호출(성공 ${num(ok)} · 값 없음 ${num(empty)} · 실패 ${num(failed)})` +
    (retried ? ` · 초당 제한 재시도 ${num(retried)}건` : "") +
    (due.length > budget ? ` · 하루 상한 ${num(TREND_DAILY_CALL_LIMIT)}(최근 24시간 ${num(usedToday)}건 사용)으로 ${num(due.length - budget)}건 다음으로` : "") +
    (failures.length ? ` · 실패 예: ${failures.join(" | ")}` : "") +
    (stopped ? ` · 중단: ${stopped}` : "");
  return { due: due.length, called, ok, empty, failed, deferred, note };
}
