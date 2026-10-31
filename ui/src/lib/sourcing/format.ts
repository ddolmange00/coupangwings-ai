import type { ExcludedKind, ExcludedSummary, KeywordReason, KeywordRow } from "../api/contract/keywords";
import type {
  DraftStatus,
  GateLevel,
  LookupStep,
  NewListingViability,
  SaleBasis,
  SearchCategory,
  SkuBuyVia,
  SkuRow,
  TrendPoint,
} from "../api/contract/keywordDetail";
import type { SaleBasisKind, SaleJudgement } from "../api/contract/skus";

/**
 * S2·S3 표기 — 순수 함수(시험 대상). 행 모양은 서버가 만든다(A-4 ①). 여기서는 **글자로 옮기기만** 한다.
 * 없는 값은 null → "—"(0 으로 채우지 않는다).
 */

const num = new Intl.NumberFormat("ko-KR");

export function won(n: number | null): string {
  return n === null ? "—" : `${num.format(Math.round(n))}원`;
}

export function count(n: number | null): string {
  return n === null ? "—" : num.format(n);
}

/** 0~1 → "61%" */
export function percent(ratio: number | null, digits = 0): string {
  return ratio === null ? "—" : `${(ratio * 100).toFixed(digits)}%`;
}

/** 제외 종류 → 화면 말(contract/keywords.ts ExcludedKind 머리말) */
export const EXCLUDED_KIND_LABEL: Readonly<Record<ExcludedKind, string>> = {
  legal: "법무 차단",
  scope: "범위 밖",
  nonProduct: "비상품",
  hardGate: "하드 게이트",
  noSupply: "매물 0건",
  outOfRange: "풀 창 밖",
  rejected: "게이트 제외",
};

const KIND_ORDER: readonly ExcludedKind[] = ["legal", "scope", "nonProduct", "hardGate", "noSupply", "outOfRange", "rejected"];

/**
 * "제외 N건" 요약 — 센 종류는 건수(0 은 뺀다), 세지 않은 종류(null)는 "모름" 목록으로 따로(0 이 아니라 모름).
 */
export function excludedParts(summary: ExcludedSummary): {
  total: number;
  parts: { kind: ExcludedKind; label: string; n: number }[];
  unknown: string[];
} {
  const parts: { kind: ExcludedKind; label: string; n: number }[] = [];
  const unknown: string[] = [];
  for (const kind of KIND_ORDER) {
    const n = summary[kind];
    if (n === null) unknown.push(EXCLUDED_KIND_LABEL[kind]);
    else if (n > 0) parts.push({ kind, label: EXCLUDED_KIND_LABEL[kind], n });
  }
  return { total: summary.total, parts, unknown };
}

/** 상위›중위 칸 글자와 출처 툴팁 */
export function categoryCell(row: Pick<KeywordRow, "top" | "mid" | "categorySource">): { text: string | null; title: string } {
  const text = row.top === null ? null : row.mid ? `${row.top}›${row.mid}` : row.top;
  return { text, title: `출처: ${row.categorySource ?? "모름"}` };
}

/**
 * 검색 팝업의 카테고리 줄 — 쿠팡 카테고리 추천 결과(#11 category). 확정이면 경로를 "›" 로, 실패면 사유를 그대로(빈칸 금지).
 * note = 저장분인지·언제 다시 묻는지.
 */
export function searchCategoryView(c: SearchCategory): { ok: boolean; text: string; note: string } {
  if (c.status === "ok" && c.path) {
    const text = c.path.split(" > ").join(" › ");
    return { ok: true, text, note: c.cached ? `쿠팡 판정 · 저장분(${c.predictedAt.slice(0, 10)})` : "쿠팡 판정 · 방금 추천" };
  }
  // 서버(검색 라우트·수집 캐시)는 원인만 싣는다 — "쿠팡 카테고리 추천 실패" 머리말은 여기 한 곳에서 붙인다
  const reason = c.reason ?? (c.status === "ok" ? "확정으로 적혔지만 경로가 비어 있습니다" : "사유가 기록되지 않았습니다");
  const text = `쿠팡 카테고리 추천 실패 — ${reason}`;
  const note = c.retryAfter
    ? `같은 답이 올 실패라 ${c.retryAfter.slice(0, 10)} 이후 다시 묻습니다${c.cached ? "(저장분)" : ""}`
    : "다음 검색·수집 때 다시 묻습니다";
  return { ok: false, text, note };
}

/** 판정 칸 — 판정어와 사유. 판정이 없으면(분류 대기) 사유만 */
export function laneTitle(row: Pick<KeywordRow, "lane" | "excludedKind" | "reason">): string {
  const kind = row.excludedKind ? `${EXCLUDED_KIND_LABEL[row.excludedKind]} — ` : "";
  return `${row.lane ?? "판정 없음"} · ${kind}${row.reason ?? "사유 없음"}`;
}

// ── 사유 카드(keywords.ts KeywordReason — 순서는 서버가 정한 그대로: 좋은 점 → 주의 → 미확인) ──

/** 톤 → 기호·말 */
export const REASON_TONE: Readonly<Record<KeywordReason["tone"], { mark: string; label: string }>> = {
  good: { mark: "✓", label: "좋은 점" },
  caution: { mark: "!", label: "주의" },
  unknown: { mark: "?", label: "미확인" },
};

/** 빈 배열 — 채점 행이 없거나 사유가 생기기 전의 채점(옛 행). 0 건이 아니라 기록이 없다 */
export const NO_REASONS = "사유 기록 없음 — 채점 전이거나 사유가 생기기 전의 채점입니다";

/** 신호의 기준 날짜 "2026-09-25" → "9/25 기준". 재료가 없는 신호(null)는 null — 문장이 무엇이 없는지 말한다 */
export function reasonAsOf(asOf: string | null): string | null {
  if (asOf === null) return null;
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(asOf);
  // 날짜 모양이 아니면 받은 글자 그대로 — 고쳐 쓰지 않는다
  return m ? `${Number(m[1])}/${Number(m[2])} 기준` : `${asOf} 기준`;
}

/**
 * 표 한 줄 요약 — 좋은 점 첫 줄 + 주의 수. 좋은 점이 없으면 주의 첫 줄, 둘 다 없으면 미확인 수.
 * 빈 배열은 null(칸 "—" + 툴팁 NO_REASONS). title = 모든 줄(툴팁·펼치기 전 훑기).
 */
export function reasonSummary(reasons: readonly KeywordReason[]): { text: string; title: string } | null {
  if (reasons.length === 0) return null;
  const good = reasons.find((r) => r.tone === "good");
  const cautions = reasons.filter((r) => r.tone === "caution");
  const unknown = reasons.filter((r) => r.tone === "unknown").length;
  const head = good ? `✓ ${good.text}` : cautions[0] ? `! ${cautions[0].text}` : `? 미확인 ${unknown}건`;
  // 머리가 이미 유일한 주의 줄이면 수를 다시 붙이지 않는다
  const tail = cautions.length > 0 && (good || cautions.length > 1) ? ` · 주의 ${cautions.length}` : "";
  const title = reasons
    .map((r) => {
      const at = reasonAsOf(r.asOf);
      return `${REASON_TONE[r.tone].mark} ${r.text}${at ? ` (${at})` : ""}`;
    })
    .join("\n");
  return { text: `${head}${tail}`, title };
}

// ── SKU ──────────────────────────────────────────────

export const BUY_VIA_HINT: Readonly<Record<SkuBuyVia, string>> = {
  위탁: "도매매 — 재고 없이 주문마다 발주",
  사입: "도매꾹 — 미리 사서 재고로",
  해외: "해외 직구 — 관세·국제배송 미반영",
};

export const SALE_BASIS_LABEL: Readonly<Record<SaleBasis, string>> = {
  same: "같은 상품",
  band: "시세 밴드",
  pool: "키워드 표본",
  none: "근거 없음",
};

export const VIABILITY_LABEL: Readonly<Record<NewListingViability, string>> = {
  strong: "가격 경쟁력 강함",
  viable: "가격 경쟁 가능",
  watch: "표본 부족",
  uncompetitive: "시장 75% 선 위",
  floor_only: "하한만 확인",
};

/** 초안 상태 → S7 탭과 같은 말(lib/review/labels.ts STATUS_TABS — 대표님 2026-10-10 탭 이름 정리) */
export const DRAFT_STATUS_LABEL: Readonly<Record<DraftStatus, string>> = {
  draft: "AI 확인 전",
  ai_reviewed: "검수할 것",
  ready: "검사 통과",
  held: "승인 대기 보류",
  approved: "승인함",
  listed: "쿠팡 등록됨",
  dropped: "보류·접음",
  trashed: "휴지통",
};

export const GATE_LEVEL_LABEL: Readonly<Record<GateLevel, string>> = {
  BLOCK: "판매 금지",
  GATE: "허가 필요",
  CERT: "인증 필요",
  AGE: "연령 확인",
  IP: "지재권 주의",
};

/** 개당 마진 · 마진율 한 칸 */
export function marginText(margin: SkuRow["margin"]): string {
  if (margin.unit === null && margin.rate === null) return "—";
  return `${won(margin.unit)} · ${percent(margin.rate, 1)}`;
}

/** 최소마진 대비 — 미달이면 글자 "미달"을 붙인다(색만으로 알리지 않는다) */
export function vsMinText(vsMin: number | null): { text: string; below: boolean } | null {
  if (vsMin === null) return null;
  const p = (Math.abs(vsMin) * 100).toFixed(1);
  if (vsMin < 0) return { text: `미달 −${p}%p`, below: true };
  return { text: `+${p}%p`, below: false };
}

/** SKU 상세 S5(/v2/sourcing/sku/:origin/:no) — 앱 안 경로(base 제외). 해외 SKU 는 발견 키워드가 있어야 스냅샷을 찾는다 */
export function skuSpaPath(row: Pick<SkuRow, "origin" | "no">, keyword: string | null): string {
  return `/sourcing/sku/${row.origin}/${encodeURIComponent(row.no)}${keyword ? `?keyword=${encodeURIComponent(keyword)}` : ""}`;
}

/** 초안 검수(S8) — 앱 안 경로(resolve 앞에 붙여 쓴다) */
export function draftSpaPath(id: string): string {
  return `/review/${encodeURIComponent(id)}`;
}

/** 조회 한 단계 결과 한 줄 */
export function stepText(step: LookupStep): string {
  if (step.ok === null) return `${step.label} — 진행 중`;
  if (!step.ok) return `${step.label} — 실패: ${step.reason ?? "사유 없음"}`;
  const n = step.count === null ? "" : ` ${num.format(step.count)}건`;
  return `${step.label} — 성공${n}${step.reason ? ` · ${step.reason}` : ""}`;
}

// ── 12개월 추이 ──────────────────────────────────────

/**
 * 그릴 값 고르기 — 추정 월 검색량이 모든 점에 있으면 그것(단위 회, "추정치"), 하나라도 비면 데이터랩 상대 지수.
 * 섞어 그리지 않는다(한 축).
 */
export function trendView(series: readonly TrendPoint[]): { unit: "estimated" | "ratio"; points: { period: string; v: number }[] } {
  const estimated = series.length > 0 && series.every((p) => p.estimatedQc !== null);
  return {
    unit: estimated ? "estimated" : "ratio",
    points: series.map((p) => ({ period: p.period, v: estimated ? (p.estimatedQc as number) : p.ratio })),
  };
}

/** 추이 점의 기간 글자 — "2024-10"·"2024-10-01" → "24년 10월", day=true 면 "9월 20일"(수집 스냅샷 날짜). 못 읽으면 원문 */
export function periodLabel(period: string, day = false): string {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(period);
  const [, y = "", mo = "", d] = m ?? [];
  if (!m) return period;
  if (day && d) return `${Number(mo)}월 ${Number(d)}일`;
  return `${y.slice(2)}년 ${Number(mo)}월`;
}

/** 선 그리기 좌표 — 값을 [pad, h-pad] 로, 순서를 [left, right] 로. 모든 값이 같으면 가운데 한 줄 */
export function linePoints(values: readonly number[], w: number, h: number, left: number, right: number, pad: number): { x: number; y: number }[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const step = values.length > 1 ? (w - left - right) / (values.length - 1) : 0;
  return values.map((v, i) => ({
    x: left + i * step,
    y: span === 0 ? h / 2 : pad + (1 - (v - min) / span) * (h - pad * 2),
  }));
}

/** 판매가 근거 종류 → 화면 말(lib/margin.ts SALE_BASIS_WORD 와 같은 말) */
export const SALE_BASIS_WORD: Readonly<Record<SaleBasisKind, string>> = { same: "동일상품", predicted: "판매가 예측", unknown: "판매가 미상" };

/**
 * 판매 판정 표시(SKU 상세 · 해외 SKU · 초안 검수 · 등록 준비 공용).
 * 🔴 법무 차단이 판매 판정보다 앞선다 — 차단이면 판매 판정 배지를 내리고(badge null) 참고 줄로만 흐리게 보인다.
 * 법무 차단 품목은 판매가가 맞아도 팔 수 없으므로 "탈락(법무) + 추천" 을 나란히 두면 행동이 모순된다.
 * tone: ok 추천 · bad 비추천 · warn 판단 보류 · muted 법무 차단으로 참고만.
 *
 * entered = 사람이 지금 입력한 판매가(등록 화면). 서버 판정은 **초안 권장가** 기준이라, 입력가가 문턱 아래로 내려가면 입력가로 다시 판정한다:
 *   입력가 < 공급사 최소 재판매가(resaleMinimum) → 비추천(서버 create 가 400 으로 거절) — 마진보다 먼저 본다.
 *   입력가 < 최소마진가(minMarginPrice) → 비추천(입력가 기준 사유).
 *   그 밖이면 서버 판정 그대로(판매가 근거는 시장가라 입력가를 올린다고 추천이 되지 않는다). repriced = 입력가로 다시 판정했나.
 */
export function saleJudgeView(
  judge: { judgement: SaleJudgement; reason: string; minMarginPrice?: number | null; resaleMinimum?: number | null },
  legalBlocked = false,
  entered: number | null = null,
): { badge: SaleJudgement | null; text: string; tone: "ok" | "bad" | "warn" | "muted"; repriced: boolean } {
  if (legalBlocked) return { badge: null, text: `법무 차단이 먼저입니다 — 판매 판정(참고) ${judge.judgement}: ${judge.reason}`, tone: "muted", repriced: false };
  const resale = judge.resaleMinimum ?? null;
  const floor = judge.minMarginPrice ?? null;
  if (entered !== null && resale !== null && entered < resale) {
    return { badge: "비추천", text: `입력 판매가 ${won(entered)} < 공급사 최소 재판매가 ${won(resale)} — 이 값으로는 등록이 거절됩니다(서버 400)`, tone: "bad", repriced: true };
  }
  if (entered !== null && floor !== null && entered < floor) {
    return { badge: "비추천", text: `입력 판매가 ${won(entered)} < 최소마진가 ${won(floor)} — 최소마진 미달`, tone: "bad", repriced: true };
  }
  const tone = judge.judgement === "추천" ? "ok" : judge.judgement === "비추천" ? "bad" : "warn";
  return { badge: judge.judgement, text: judge.reason, tone, repriced: false };
}

/** 원가 미확인 경고 — 숨기지 않는다. 확인된 원가면 null(미확인 사유는 각 화면이 원가 근거 칸·판정 사유로 이미 보인다) */
export function costWarning(confirmed: boolean): string | null {
  return confirmed ? null : "원가 확인 안 됨 — 마진 계산 불가";
}
