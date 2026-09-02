import type { Grade } from "./grade.ts";
import type { ProductCandidate, ProductDetail } from "./productResolve.ts";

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
  /** 이 아래로는 팔지 않는다. 등급의 0점 기준이자 통과 조건. */
  minMarginRate: number;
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
  minMarginRate: 0.25,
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
  minMarginRate: 0.15,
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
  /** 어느 조건에 걸렸나 — 화면이 그 칸을 짚어 보여줄 수 있게 */
  field: keyof SourcingCriteria | "evidence" | "moq" | "capital" | "risk";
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
  const marginRate = candidate.margin?.rate ?? candidate.suggested?.marginRate ?? null;
  if (marginRate == null) {
    unknown.push({ field: "minMarginRate", why: "마진도 추천가도 만들지 못했습니다" });
  } else if (marginRate < criteria.minMarginRate) {
    failures.push({
      field: "minMarginRate",
      why: `마진 ${(marginRate * 100).toFixed(1)}% — 최소 ${(criteria.minMarginRate * 100).toFixed(0)}% 미만입니다`,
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

/**
 * 저장된 조건을 읽는다. 없거나 깨졌으면 기본값 — 조건이 없어서 조회가 죽지는 않는다.
 * 🔴 자동화와 검색이 **다른 기본값**을 갖는다: 자동은 조이고(잘못 뽑는 비용이 크다)
 *    검색은 푼다(사람이 보면서 고른다). 계약은 하나, 값은 두 벌이다.
 */
export async function loadCriteria(which: "auto" | "search"): Promise<SourcingCriteria> {
  const base = which === "auto" ? AUTO_CRITERIA : SEARCH_CRITERIA;
  try {
    const { readSettings } = await import("./settings.ts");
    const saved = readSettings();
    return normalizeCriteria(which === "auto" ? saved.autoCriteria : saved.searchCriteria, base);
  } catch {
    return base;
  }
}

// ─────────────────────────────────────────────────────────────────────────
// S급 추출 — 자동화의 실체
// ─────────────────────────────────────────────────────────────────────────

export interface ExtractionResult<T> {
  /** 조건을 전부 통과하고 근거까지 확인된 것 */
  picked: T[];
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
 *    남은 것만 연다.** 실측(2026-09-02, 칼꽂이): 60건 → 조건 통과 5건 → 상세 5건.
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

  // 1단 — 목록에서 확인 가능한 조건으로 좁힌다(매입가·마진·등급·경로).
  const first = applyCriteria(candidates, criteria);
  const blockedBy = { ...first.blockedBy };
  const rejected = first.rejected.map((r) => ({
    title: r.candidate.title,
    why: r.verdict.failures.map((f) => f.why).join(" · "),
  }));

  // 2단 — 남은 것만 열어 근거까지 확인한다. 여기가 비싼 자리라 상한을 둔다.
  const picked: D[] = [];
  let opened = 0;
  for (const candidate of first.passed.slice(0, maxOpen)) {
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
    for (const failure of verdict.failures) {
      blockedBy[failure.field] = (blockedBy[failure.field] ?? 0) + 1;
    }
    rejected.push({
      title: candidate.title,
      why: verdict.failures.map((f) => f.why).join(" · "),
    });
  }

  if (first.passed.length > maxOpen) {
    // 🔴 자른 것을 침묵하지 않는다 — 전부 본 것처럼 읽히면 안 된다.
    rejected.push({
      title: `(외 ${first.passed.length - maxOpen}건)`,
      why: `조건은 통과했으나 한 번에 여는 상한(${maxOpen}건)에 걸려 확인하지 않았습니다`,
    });
  }

  return { picked, scanned: candidates.length, opened, blockedBy, rejected, tookMs: now() - startedAt };
}
