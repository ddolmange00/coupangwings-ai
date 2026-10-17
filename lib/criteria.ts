import type { Grade } from "./grade.ts";
import type { ProductCandidate, ProductDetail } from "./productResolve.ts";

/**
 * 상품 단계 최소마진 — 위탁 10% · 사입/해외 15%(2026-10-18 재산정 — 대표님이 근거를 따져 정하라고 위임).
 * 이 값이 최소마진가(동일상품 없을 때의 판매가)와 등록 관문(판매가가 이 마진을 못 남기면 등록 거절)을 함께 정한다.
 * 근거 — lib/margin.ts calcMargin 마진은 원가·셀러 부담 배송비·판매수수료(+부가세)만 뺀 공헌이익이고, 빠진 비용이 판매가 1만원 기준 약 4.5%p다:
 *   매출 부가세 정산(마진분의 1/11 ≈ 0.9%p, 일반과세자 가정) · 반품 충당(반품률 3% 가정 × 왕복 6,000원 ≈ 1.8%p — 실측 반품률 없음) ·
 *   월 서비스 이용료 55,000원(월매출 100만원 이상 시, 월 300만원이면 ≈ 1.8%p). 7%면 실제로 2~3%만 남아 반품 한 건이 네 건 이익을 지운다.
 *   위탁 10% → 실질 약 5%. 사입은 MOQ×단가만큼 자본·재고(안 팔림)·입고 배송이 묶여 15%.
 * 개당 순이익 하한 1,000원(lib/sourcingPolicy.ts minimumUnitProfitKrw)과 함께 본다 — 1만원 미만 상품은 사실상 1,000원 하한이 묶는다.
 * criteria.ts는 클라이언트 공유 파일이라 값 import 없이 유지한다.
 */
export const CRITERIA_MIN_MARGIN_RATE = 0.10;
export const CRITERIA_MIN_MARGIN_RATE_DOME = 0.15;

/**
 * 소싱 조건 — **자동화와 검색이 같은 계약을 쓴다.**
 *
 * 대표님 지시(2026-09-02): 자동화는 "주어진 조건에 따라 진짜 S급 상품들 최적화해서 추출",
 * 검색은 "사용자가 원하는 조건 설정하면서 좀 더 다양하게". 두 갈래지만 조건은 하나다 —
 * 자동화는 **저장된 조건으로 무인 실행**하고, 검색은 **같은 조건을 화면에서 조절**한다.
 * 조건이 두 벌이면 "자동화가 뽑은 것"과 "내가 찾은 것"이 서로 다른 잣대가 되어 비교가 안 된다.
 *
 * 🔴 조건은 **거르는 데만 쓰지 않는다.** 떨어진 이유를 반드시 함께 낸다 —
 *    조용히 사라지면 왜 후보가 없는지 아무도 모르고, 조건을 어디로 풀어야 할지도 모른다.
 *    (§ 빈칸·오류를 숨기지 않는다)
 */

/** 근거를 어디까지 요구할 것인가. 자동화는 조이고 탐색은 푼다. */
export type EvidenceLevel =
  /** 사진까지 일치한 것만. 가장 확실하지만 후보가 적다 — 자동 추출의 기본. */
  | "image"
  /** 확정 짝(브랜드·제목 일치)이면 통과. 사진은 못 봤어도 된다. */
  | "confirmed"
  /** 추천가만 있어도 본다 — 탐색용. 마진은 제안이지 확정이 아니다. */
  | "any";

export type StockRisk = "낮음" | "보통" | "높음" | "미확인";

export interface SourcingCriteria {
  /** 위탁(도매매) — 이 아래로는 팔지 않는다. 등급의 0점 기준이자 통과 조건. */
  minMarginRate: number;
  /** 사입(도매꾹) — 같은 뜻이되 MOQ×단가만큼 자본·재고가 묶이므로 따로 둔다. */
  minMarginRateDome: number;
  /**
   * 매입가 범위.
   * 🔴 상한이 필요한 이유(대표님 지시): "노트북 중에서도 100만원 이하는 우리가 취급할 수 있고"
   *    — 자본이 감당 못 하는 고가는 마진율이 좋아도 못 산다.
   * 하한이 필요한 이유: 매입 200원짜리는 배송비·수수료에 먹혀 실익이 없다.
   */
  cost: { min: number | null; max: number | null };
  /** 최소주문 상한. 1688 은 1000件 단위가 흔한데 그건 우리가 못 받는다. */
  maxMoq: number | null;
  /** 초기 발주금 상한(사입일 때 묶이는 돈). 위탁은 0이라 항상 통과한다. */
  maxInitialCapital: number | null;
  /** 매입 경로 허용 — 위탁만 할지, 사입·해외까지 볼지. */
  allow: { consign: boolean; purchase: boolean; overseas: boolean };
  /** 근거 요구 수준. */
  evidence: EvidenceLevel;
  /** 이 등급 미만은 뺀다. null 이면 등급으로 거르지 않는다. */
  minGrade: Grade | null;
  /** 품절 위험 허용 상한. */
  maxStockRisk: StockRisk;
  /**
   * 추천 판매가를 시장 분포 어디에 둘 것인가(0=최저가, 1=최고가).
   * 낮을수록 잘 팔리지만 마진이 얇다. 0.25 = 최저가 싸움은 피하면서 진입 가능한 자리.
   */
  sellPricePercentile: number;
}

/**
 * 자동 추출 기본값 — **조이는 쪽**이다.
 *
 * 무인으로 도는 것이라 틀린 후보 하나가 그대로 등록으로 간다. 놓치는 비용보다
 * 잘못 뽑는 비용이 크므로 근거를 사진까지 요구하고 등급도 A 로 둔다.
 * 🔴 이 값들은 **사업 판단이지 실측이 아니다.** 대표님이 바꿔야 하는 자리이고,
 *    그래서 화면에 그대로 노출한다.
 */
export const AUTO_CRITERIA: SourcingCriteria = {
  minMarginRate: CRITERIA_MIN_MARGIN_RATE,
  minMarginRateDome: CRITERIA_MIN_MARGIN_RATE_DOME,
  cost: { min: 1_000, max: 300_000 },
  maxMoq: 10,
  maxInitialCapital: 300_000,
  allow: { consign: true, purchase: true, overseas: false },
  evidence: "image",
  minGrade: "A",
  maxStockRisk: "보통",
  sellPricePercentile: 0.25,
};

/**
 * 검색 기본값 — **푸는 쪽**이다.
 * 사람이 보면서 고르므로 후보를 넓게 보여주고 판단은 사람에게 맡긴다.
 */
export const SEARCH_CRITERIA: SourcingCriteria = {
  minMarginRate: CRITERIA_MIN_MARGIN_RATE,
  minMarginRateDome: CRITERIA_MIN_MARGIN_RATE_DOME,
  cost: { min: null, max: null },
  maxMoq: null,
  maxInitialCapital: null,
  allow: { consign: true, purchase: true, overseas: true },
  evidence: "any",
  minGrade: null,
  maxStockRisk: "미확인",
  sellPricePercentile: 0.25,
};

const GRADE_ORDER: Record<Grade, number> = { A: 4, B: 3, C: 2, D: 1 };
const RISK_ORDER: Record<StockRisk, number> = { 낮음: 1, 보통: 2, 높음: 3, 미확인: 4 };

export interface CriteriaFailure {
  /**
   * 어느 조건에 걸렸나 — 화면이 그 칸을 짚어 보여줄 수 있게.
   * resale = 공급사 최소 재판매가(조건이 아니라 공급사 규정이라 풀 수 없다).
   */
  field: keyof SourcingCriteria | "evidence" | "moq" | "capital" | "risk" | "resale";
  /** 사람이 읽는 사유. 무엇이 얼마여서 걸렸는지 숫자를 담는다. */
  why: string;
}

export interface CriteriaVerdict {
  pass: boolean;
  failures: CriteriaFailure[];
  /** 아직 판정할 수 없는 항목 — 조회를 안 했거나 값이 없다. 탈락과 구별한다. */
  unknown: CriteriaFailure[];
}

const won = (n: number) => n.toLocaleString("ko-KR");

/** 판매 방식 이름 — 사유 문장이 어느 기준에 걸렸는지 말하게. */
export const SALES_MODE_LABEL: Record<ProductCandidate["origin"], string> = {
  supply: "위탁",
  dome: "사입",
  overseas: "해외",
};

/**
 * 후보의 판매 방식에 맞는 최소마진.
 * supply=위탁 → criteria.minMarginRate · dome=사입 → criteria.minMarginRateDome ·
 * overseas=해외 → 조건 화면이 아닌 정책값. sourcingPolicy.ts 의 PRODUCT_MARGIN_POLICY.minimumOverseas 가
 * 바로 이 CRITERIA_MIN_MARGIN_RATE_DOME 을 가리킨다 — 이 파일은 값 import 가 금지라(클라이언트 공유 ·
 * sourcingPolicy 가 이 파일을 import 하는 순환) 상수를 직접 쓴다. 두 값이 같은지는 테스트가 지킨다.
 */
export function criteriaMarginFloor(
  criteria: Pick<SourcingCriteria, "minMarginRate" | "minMarginRateDome">,
  origin: ProductCandidate["origin"],
): number {
  return origin === "dome"
    ? criteria.minMarginRateDome
    : origin === "overseas"
      ? CRITERIA_MIN_MARGIN_RATE_DOME
      : criteria.minMarginRate;
}

/**
 * 후보 하나를 조건에 비춘다.
 *
 * 🔴 **모르는 것을 탈락으로 세지 않는다.** 목록 단계에는 사진도 판매처도 없다 —
 *    그걸 "조건 미달"로 적으면 아직 안 본 것이 나쁜 것으로 둔갑한다.
 *    판정 불가는 unknown 으로 따로 담고, pass 는 확인된 탈락이 없을 때만 준다.
 */
export function judge(
  candidate: ProductCandidate | ProductDetail,
  criteria: SourcingCriteria,
): CriteriaVerdict {
  const failures: CriteriaFailure[] = [];
  const unknown: CriteriaFailure[] = [];
  const detail = candidate as Partial<ProductDetail>;

  // ── 매입 경로
  const origin = candidate.origin;
  if (origin === "supply" && !criteria.allow.consign) {
    failures.push({ field: "allow", why: "위탁(도매매) 매입을 허용하지 않는 조건입니다" });
  }
  if (origin === "dome" && !criteria.allow.purchase) {
    failures.push({ field: "allow", why: "사입(도매꾹) 매입을 허용하지 않는 조건입니다" });
  }
  if (origin === "overseas" && !criteria.allow.overseas) {
    failures.push({ field: "allow", why: "해외 매입을 허용하지 않는 조건입니다" });
  }

  // ── 매입가
  const cost = candidate.supply?.price ?? null;
  if (cost == null) {
    unknown.push({ field: "cost", why: "매입가를 모릅니다" });
  } else {
    if (criteria.cost.min != null && cost < criteria.cost.min) {
      failures.push({ field: "cost", why: `매입 ${won(cost)}원 — 하한 ${won(criteria.cost.min)}원 미만입니다(배송비·수수료에 먹힙니다)` });
    }
    if (criteria.cost.max != null && cost > criteria.cost.max) {
      failures.push({ field: "cost", why: `매입 ${won(cost)}원 — 상한 ${won(criteria.cost.max)}원을 넘습니다` });
    }
  }

  // ── 마진: 확정 마진이 있으면 그것으로, 없으면 추천가 마진으로 보되 근거 수준에서 따로 본다.
  //    기준은 판매 방식별이다 — 위탁 10% · 사입 15%(대표님 2026-09-21). 사입은 사입 칸으로 집계한다.
  const marginRate = candidate.margin?.rate ?? (candidate.suggested?.saleBasis === "predicted" ? candidate.suggested.marginRate : null);
  const marginFloor = criteriaMarginFloor(criteria, origin);
  const marginField = origin === "dome" ? "minMarginRateDome" : "minMarginRate";
  if (marginRate == null) {
    unknown.push({ field: marginField, why: "마진도 추천가도 만들지 못했습니다" });
  } else if (marginRate < marginFloor) {
    failures.push({
      field: marginField,
      why: `마진 ${(marginRate * 100).toFixed(1)}% — ${SALES_MODE_LABEL[origin]} 최소 ${(marginFloor * 100).toFixed(0)}% 미만입니다`,
    });
  }

  // ── 근거 수준
  if (criteria.evidence !== "any") {
    if (!candidate.sale) {
      // 목록 단계는 정밀 조회 전이라 짝이 없는 게 정상이다 — 탈락이 아니라 미확인이다.
      const searched = candidate.missing.some((m) => m.field === "sale" && !/아직 정밀 조회하지 않았습니다/.test(m.reason));
      (searched ? failures : unknown).push({
        field: "evidence",
        why: searched ? "같은 상품을 시장에서 확인하지 못했습니다" : "아직 정밀 조회하지 않았습니다",
      });
    } else if (criteria.evidence === "image" && candidate.sale.basis !== "image") {
      const reason = candidate.sale.imageMatch?.reason;
      (reason ? unknown : failures).push({
        field: "evidence",
        why: reason ? `사진을 대조하지 못했습니다 — ${reason}` : "제목까지만 일치하고 사진이 확인되지 않았습니다",
      });
    }
  }

  // ── 등급
  if (criteria.minGrade) {
    if (!candidate.grade) {
      unknown.push({ field: "minGrade", why: "등급을 매길 근거가 아직 없습니다" });
    } else if (GRADE_ORDER[candidate.grade] < GRADE_ORDER[criteria.minGrade]) {
      failures.push({ field: "minGrade", why: `${candidate.grade}등급 — ${criteria.minGrade}등급 이상만 봅니다` });
    }
  }

  // ── 운영 부담(상세에서만 알 수 있다)
  const ops = detail.operations;
  if (criteria.maxMoq != null) {
    const moq = ops?.moq ?? candidate.supply?.moq ?? null;
    if (moq == null) unknown.push({ field: "moq", why: "최소주문 수량을 모릅니다" });
    else if (moq > criteria.maxMoq) failures.push({ field: "moq", why: `최소주문 ${won(moq)}개 — 상한 ${won(criteria.maxMoq)}개를 넘습니다` });
  }
  if (criteria.maxInitialCapital != null) {
    if (!ops) unknown.push({ field: "capital", why: "초기 발주금은 상세를 열어야 압니다" });
    else if (ops.initialCapital > criteria.maxInitialCapital) {
      failures.push({ field: "capital", why: `초기 발주금 ${won(ops.initialCapital)}원 — 상한 ${won(criteria.maxInitialCapital)}원을 넘습니다` });
    }
  }
  if (!ops) {
    if (criteria.maxStockRisk !== "미확인") unknown.push({ field: "risk", why: "품절 위험은 상세를 열어야 압니다" });
  } else if (RISK_ORDER[ops.stockRisk] > RISK_ORDER[criteria.maxStockRisk]) {
    failures.push({ field: "risk", why: `품절 위험 ${ops.stockRisk} — ${criteria.maxStockRisk}까지만 봅니다` });
  }

  // ── 공급사 최소 재판매가(상세에서만 안다). 동일상품이 시장에서 그보다 싸게 팔리면
  //    규정상 그 값에 못 올린다 — 확정 마진이 있어도 실현할 수 없는 이익이다.
  const resaleMinimum = ops?.resaleMinimum ?? null;
  const saleShip = candidate.sale?.shippingFee;
  const comparablePrice = candidate.sale ? candidate.sale.price + (saleShip != null && Number.isFinite(saleShip) && saleShip >= 0 ? saleShip : 0) : null;
  if (resaleMinimum != null && comparablePrice != null && comparablePrice < resaleMinimum) {
    failures.push({
      field: "resale",
      why: `공급사 최소 재판매가 ${won(resaleMinimum)}원 > 시장 게시가 ${won(comparablePrice)}원(확인된 배송비 포함) — 그 가격엔 못 팝니다`,
    });
  }

  // ── 등록 게이트는 조건이 아니라 사실이다. 막혀 있으면 조건과 무관하게 못 판다.
  if (detail.listing?.blockers.length) {
    failures.push({ field: "evidence", why: `등록 불가 — ${detail.listing.blockers.join(" · ")}` });
  }

  return { pass: failures.length === 0, failures, unknown };
}

/**
 * 조건에 맞는 것만 추린다 — **다만 떨어진 것을 버리지 않고 사유와 함께 돌려준다.**
 * 자동화는 passed 만 쓰고, 화면은 rejected 를 접어서 보여준다.
 */
export function applyCriteria<T extends ProductCandidate>(
  candidates: T[],
  criteria: SourcingCriteria,
): {
  passed: T[];
  /** 조건에 걸린 것 — 왜 걸렸는지 함께. 조건을 어디로 풀어야 할지 여기서 보인다. */
  rejected: { candidate: T; verdict: CriteriaVerdict }[];
  /** 조건별로 몇 건이 걸렸나 — "왜 후보가 없나"에 바로 답하기 위한 집계 */
  blockedBy: Record<string, number>;
} {
  const passed: T[] = [];
  const rejected: { candidate: T; verdict: CriteriaVerdict }[] = [];
  const blockedBy: Record<string, number> = {};
  for (const candidate of candidates) {
    const verdict = judge(candidate, criteria);
    if (verdict.pass) {
      passed.push(candidate);
      continue;
    }
    rejected.push({ candidate, verdict });
    for (const failure of verdict.failures) {
      blockedBy[failure.field] = (blockedBy[failure.field] ?? 0) + 1;
    }
  }
  return { passed, rejected, blockedBy };
}

/** 저장된 조건이 낡거나 깨졌을 때 기본값으로 메운다 — 없는 필드가 undefined 로 새면 판정이 조용히 어긋난다. */
export function normalizeCriteria(raw: unknown, base: SourcingCriteria): SourcingCriteria {
  const value = (raw ?? {}) as Partial<SourcingCriteria>;
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const nullableNum = (v: unknown, fallback: number | null) =>
    v === null ? null : typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return {
    minMarginRate: Math.min(0.95, Math.max(0, num(value.minMarginRate, base.minMarginRate))),
    // 🔴 이 필드가 생기기 전 저장분에는 없다 — 위탁 값이 아니라 사입 기본값으로 메운다.
    minMarginRateDome: Math.min(0.95, Math.max(0, num(value.minMarginRateDome, base.minMarginRateDome))),
    cost: {
      min: nullableNum(value.cost?.min, base.cost.min),
      max: nullableNum(value.cost?.max, base.cost.max),
    },
    maxMoq: nullableNum(value.maxMoq, base.maxMoq),
    maxInitialCapital: nullableNum(value.maxInitialCapital, base.maxInitialCapital),
    allow: {
      consign: value.allow?.consign ?? base.allow.consign,
      purchase: value.allow?.purchase ?? base.allow.purchase,
      overseas: value.allow?.overseas ?? base.allow.overseas,
    },
    evidence: (["image", "confirmed", "any"] as const).includes(value.evidence as EvidenceLevel)
      ? (value.evidence as EvidenceLevel)
      : base.evidence,
    minGrade: value.minGrade === null ? null : (["A", "B", "C", "D"] as const).includes(value.minGrade as Grade)
      ? (value.minGrade as Grade)
      : base.minGrade,
    maxStockRisk: (["낮음", "보통", "높음", "미확인"] as const).includes(value.maxStockRisk as StockRisk)
      ? (value.maxStockRisk as StockRisk)
      : base.maxStockRisk,
    sellPricePercentile: Math.min(0.9, Math.max(0, num(value.sellPricePercentile, base.sellPricePercentile))),
  };
}

// ─────────────────────────────────────────────────────────────────────────
// S급 추출 — 자동화의 실체
// ─────────────────────────────────────────────────────────────────────────

export interface ExtractionResult<T> {
  /** 기존 S급 lane — 동일상품 근거까지 자동 조건을 전부 통과. */
  picked: T[];
  /** 동일상품은 없지만 strong/viable 근거로 최소마진 가격이 성립하는 신규등록 검토 후보. */
  newListings: T[];
  /** 표본·판매흔적이 아직 부족한 관찰 후보. 자동 상세조회/신규등록 기회 수에서 분리한다. */
  watch: { title: string; why: string }[];
  /** 몇 건을 보고 몇 건을 열었나 — 소요와 비용의 근거 */
  scanned: number;
  opened: number;
  /** 조건별 탈락 집계. "왜 후보가 없나"에 이걸로 답한다. */
  blockedBy: Record<string, number>;
  /** 열어봤지만 떨어진 것 — 사유와 함께. 버리지 않는다. */
  rejected: { title: string; why: string }[];
  tookMs: number;
}

/**
 * 조건에 맞는 **S급만 뽑는다** — 자동화의 본체.
 *
 * 🔴 2단인 이유: 목록은 싸고(2초/60건) 상세는 비싸다(50초/건, robots 간격이 지배).
 *    전건을 열면 60건 × 50초 = 50분이다. 그래서 **목록에서 조건으로 좁히고
 *    남은 것만 연다.** 실측(2026-09-02, 칼꽂이): 60건 → 조건 통과 5건 → 상세 3건 열어 S급 0건.
 *
 * 🔴 목록 단계의 "판정 불가"를 통과로 세지 않는다. 사진·판매처·운영부담은 상세에만 있고,
 *    자동 추출은 그것까지 확인한 것만 S급이라 부른다 — 안 본 것을 좋다고 하면 안 된다.
 */
export async function extractTopProducts<C extends ProductCandidate, D extends ProductDetail>(
  candidates: C[],
  criteria: SourcingCriteria,
  openDetail: (candidate: C) => Promise<D | null>,
  options: { maxOpen?: number; now?: () => number } = {},
): Promise<ExtractionResult<D>> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const maxOpen = options.maxOpen ?? 10;

  // 1단 — exact S급 기준을 우선한다. 다만 동일상품이 없어도 가격을 만들 수 있는 후보가
  // minGrade 하나 때문에 상세까지 못 가는 일이 없도록 신규등록 가능성 lane 을 뒤에 보충한다.
  const first = applyCriteria(candidates, criteria);
  const discoveryCriteria: SourcingCriteria = { ...criteria, evidence: "any", minGrade: null };
  const discovery = applyCriteria(candidates, discoveryCriteria);
  const strictIds = new Set(first.passed.map((candidate) => candidate.id));
  const watch = discovery.passed
    .filter((candidate) => !strictIds.has(candidate.id) && candidate.suggested?.viability === "watch")
    .map((candidate) => ({
      title: candidate.title,
      why: `관찰: 유사시장 표본/판매흔적이 strong·viable 기준에 아직 부족합니다`,
    }));
  const opportunistic = discovery.passed.filter((candidate) => {
    if (strictIds.has(candidate.id)) return false;
    const viability = candidate.suggested?.viability;
    return viability === "strong" || viability === "viable";
  });
  const queue = [...first.passed, ...opportunistic];
  const queueIds = new Set(queue.map((candidate) => candidate.id));
  const watchIds = new Set(
    discovery.passed
      .filter((candidate) => !strictIds.has(candidate.id) && candidate.suggested?.viability === "watch")
      .map((candidate) => candidate.id),
  );
  const firstRejected = first.rejected.filter(
    (row) => !queueIds.has(row.candidate.id) && !watchIds.has(row.candidate.id),
  );
  const blockedBy: Record<string, number> = {};
  for (const row of firstRejected) {
    for (const failure of row.verdict.failures) blockedBy[failure.field] = (blockedBy[failure.field] ?? 0) + 1;
  }
  const rejected = firstRejected.map((r) => ({
    title: r.candidate.title,
    why: r.verdict.failures.map((f) => f.why).join(" · "),
  }));

  // 2단 — 남은 것만 열어 근거까지 확인한다. 여기가 비싼 자리라 상한을 둔다.
  const picked: D[] = [];
  const newListings: D[] = [];
  let opened = 0;
  for (const candidate of queue.slice(0, maxOpen)) {
    const detail = await openDetail(candidate);
    opened += 1;
    if (!detail) {
      rejected.push({ title: candidate.title, why: "상세를 열지 못했습니다" });
      continue;
    }
    const verdict = judge(detail, criteria);
    if (verdict.pass) {
      picked.push(detail);
      continue;
    }

    // exact/image 근거는 없더라도, 유사시장 안에서 실제 최소마진 가격을 만들 수 있으면
    // "탈락"으로 버리지 않고 신규등록 검토 lane 으로 분리한다. exact인 척하지 않는다.
    const viability = detail.suggested?.viability;
    const isPricedNewListing =
      !detail.sale &&
      (viability === "strong" || viability === "viable");
    if (isPricedNewListing) {
      const newListingVerdict = judge(detail, { ...criteria, evidence: "any", minGrade: null });
      if (newListingVerdict.pass) {
        newListings.push(detail);
        continue;
      }
    }

    if (!detail.sale && viability === "watch") {
      watch.push({
        title: detail.title,
        why: "관찰: 상세 확인 후에도 유사시장 표본 또는 판매흔적이 strong·viable 기준에 부족합니다",
      });
      continue;
    }

    for (const failure of verdict.failures) {
      blockedBy[failure.field] = (blockedBy[failure.field] ?? 0) + 1;
    }
    rejected.push({ title: candidate.title, why: verdict.failures.map((f) => f.why).join(" · ") });
  }

  if (queue.length > maxOpen) {
    // 🔴 자른 것을 침묵하지 않는다 — exact 우선 + 신규등록 보충을 합친 큐에도 같은 상한을 둔다.
    rejected.push({
      title: `(외 ${queue.length - maxOpen}건)`,
      why: `S급/신규등록 후보였으나 한 번에 여는 상한(${maxOpen}건)에 걸려 확인하지 않았습니다`,
    });
  }

  return { picked, newListings, watch, scanned: candidates.length, opened, blockedBy, rejected, tookMs: now() - startedAt };
}
