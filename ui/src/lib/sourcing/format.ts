import type { ExcludedKind, ExcludedSummary, KeywordRow } from "../api/contract/keywords";
import type {
  DraftStatus,
  GateLevel,
  LookupStep,
  NewListingViability,
  SaleBasis,
  SkuBuyVia,
  SkuRow,
  TrendPoint,
} from "../api/contract/keywordDetail";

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

/** 판정 칸 — 판정어와 사유. 판정이 없으면(분류 대기) 사유만 */
export function laneTitle(row: Pick<KeywordRow, "lane" | "excludedKind" | "reason">): string {
  const kind = row.excludedKind ? `${EXCLUDED_KIND_LABEL[row.excludedKind]} — ` : "";
  return `${row.lane ?? "판정 없음"} · ${kind}${row.reason ?? "사유 없음"}`;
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

/** 초안 상태 → S7 탭과 같은 말 */
export const DRAFT_STATUS_LABEL: Readonly<Record<DraftStatus, string>> = {
  draft: "검수 전",
  ai_reviewed: "사람이 볼 차례",
  approved: "승인됨",
  listed: "등록됨",
  dropped: "접음",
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

/** 국내 도매 SKU 는 새 S5(/v2/sourcing/sku/:origin/:no) — 앱 안 경로(base 제외). 해외는 null(옛 화면) */
export function skuSpaPath(row: Pick<SkuRow, "origin" | "no">, keyword: string | null): string | null {
  if (row.origin !== "supply" && row.origin !== "dome") return null;
  return `/sourcing/sku/${row.origin}/${encodeURIComponent(row.no)}${keyword ? `?keyword=${encodeURIComponent(keyword)}` : ""}`;
}

/** 해외 SKU 상세는 아직 옛 화면 — 도매는 /sourcing/item, 해외는 /sourcing/product(키워드 문맥) */
export function skuLegacyHref(row: Pick<SkuRow, "origin" | "no">, keyword: string): string {
  const no = encodeURIComponent(row.no);
  if (row.origin === "supply" || row.origin === "dome") return `/sourcing/item/${row.origin}/${no}`;
  return `/sourcing/product/${row.origin}/${no}?keyword=${encodeURIComponent(keyword)}`;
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
