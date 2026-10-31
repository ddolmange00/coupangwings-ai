import type { AgentVerdict, DraftEditReq, DraftEditState, DraftEvidence, DraftListRow, DraftStatus, PriceBasis, ReviewLine, SpecKey } from "../api/contract/drafts";
import { PRICE_RATIO_ALERT } from "../sourcing/decision.ts";

/**
 * S7·S8 표기와 편집 계산 — 순수 함수(시험 대상). 판정·가격은 서버가 정한 그대로 글자로 옮기기만 한다.
 */

const num = new Intl.NumberFormat("ko-KR");
export const won = (n: number | null) => (n === null ? "—" : `${num.format(Math.round(n))}원`);
export const pct = (r: number | null, digits = 1) => (r === null ? "—" : `${(r * 100).toFixed(digits)}%`);

/**
 * 상태 탭 — 순서는 일의 흐름(검수 → 승인 → 등록), 옆길(AI 확인 전 · 보류 · 휴지통)은 뒤.
 * 대표님 2026-10-10 "승인이니 초안이니 뭘 알아볼 수가 없어" — "사람이 볼 차례 · 검수 전 · 접음" 같은 말 대신 할 일로 부른다.
 */
export const STATUS_TABS: readonly { id: DraftStatus; label: string; hint: string }[] = [
  { id: "ai_reviewed", label: "검수할 것", hint: "AI 가 시장가를 다시 대조한 초안 — 내용을 보고 승인하면 쿠팡에 등록할 수 있습니다" },
  { id: "approved", label: "승인함", hint: "승인한 초안 — 등록하면 검수한 내용 그대로 쿠팡에 올라갑니다" },
  { id: "listed", label: "쿠팡 등록됨", hint: "쿠팡에 올라간 것" },
  { id: "draft", label: "AI 확인 전", hint: "만들어졌지만 AI 재대조가 아직 안 됐거나 실패한 초안" },
  { id: "dropped", label: "보류·접음", hint: "AI 나 사람이 접은 초안 — 다시 열 수 있습니다" },
  { id: "trashed", label: "휴지통", hint: "삭제한 초안 — 내용과 기록은 보관되며 복원 후 다시 승인합니다" },
];

export function statusLabel(s: DraftStatus): string {
  return STATUS_TABS.find((t) => t.id === s)?.label ?? s;
}

/** 주소 ?status= — 모르는 값은 기본(검수할 것) */
export function statusFrom(raw: string | null): DraftStatus {
  return STATUS_TABS.find((t) => t.id === raw)?.id ?? "ai_reviewed";
}

/** 판매가를 어디서 정했나 — 표·상세 공용 말. "시세 밴드" 같은 내부 말 대신 무엇과 비교했는지 */
export const BASIS_LABEL: Readonly<Record<PriceBasis, string>> = {
  confirmed: "같은 상품 가격",
  band: "비슷한 상품 시세",
  pool: "키워드 표본(약함)",
  floor: "최소마진가뿐(가장 약함)",
};

/** 근거가 약한 쪽(pool·floor)은 표에서 경고 글씨 */
export const weakBasis = (b: PriceBasis) => b === "pool" || b === "floor";

/** 외부 에이전트 판정 권고 — 승인·반려 버튼이 아니다 */
export const AGENT_VERDICT_LABEL: Readonly<Record<AgentVerdict, string>> = {
  recommend_approve: "승인 권고",
  recommend_reject: "반려 권고",
  needs_fix: "수정 필요",
};

export const LEVEL_LABEL: Readonly<Record<ReviewLine["level"], string>> = {
  block: "차단",
  warn: "경고",
  note: "참고",
  price: "판매가 제안",
  unknown: "확인 못 함",
  decision: "판정",
  text: "기록",
};

/** 근거 줄 — 같은 상품 / 시세 밴드 / 경쟁 / 별점. 없는 것은 "못 찾음"으로 말한다 */
export function evidenceLines(e: DraftEvidence): string[] {
  const out: string[] = [];
  if (e.matched) {
    const sold = e.matched.priceEvidence === "sold" ? `팔린 값 · 리뷰 ${num.format(e.matched.reviewCount ?? 0)}` : e.matched.priceEvidence === "listed" ? "리뷰 0 — 팔린 흔적 없음" : "판매 흔적 미확인";
    out.push(`같은 상품 ${won(e.matched.price)} · ${e.matched.basis === "image" ? "사진 일치" : "제목 일치"} · ${sold}`);
  }
  if (e.band) out.push(`시세 밴드 ${won(e.band.low)}~${won(e.band.high)} · 중앙 ${won(e.band.median)} · 표본 ${e.band.sampleN}건 중 팔린 흔적 ${e.band.soldSamples}건`);
  if (!e.matched && !e.band) out.push("같은 상품도 비슷한 상품도 못 찾음 — 하한·표본으로 정한 가격");
  if (e.competition) out.push(`판매처 ${num.format(e.competition.sellerCount)}곳${e.competition.coupangLowest !== null ? ` · 쿠팡 최저 ${won(e.competition.coupangLowest)}` : ""}`);
  if (e.marketQuality && (e.marketQuality.rating !== null || e.marketQuality.reviewCount !== null)) {
    out.push(`시장 별점 ${e.marketQuality.rating ?? "—"} · 리뷰 ${e.marketQuality.reviewCount === null ? "—" : num.format(e.marketQuality.reviewCount)}`);
  }
  return out;
}

/** 쿠팡 사양 칸(lib/draftRender.ts SPEC_MAP 의 화면 말) */
export const SPEC_FIELDS: readonly { key: SpecKey; label: string }[] = [
  { key: "modelNo", label: "모델" },
  { key: "brand", label: "브랜드" },
  { key: "maker", label: "제조" },
  { key: "madeIn", label: "원산지" },
  { key: "material", label: "재질" },
  { key: "color", label: "색상" },
  { key: "size", label: "크기" },
  { key: "weight", label: "무게" },
  { key: "power", label: "전원" },
  { key: "kcCert", label: "KC" },
];

/** 편집 칸 한 벌(화면 상태) */
export interface EditForm {
  summary: string;
  highlights: string;
  spec: Partial<Record<SpecKey, string>>;
  hero: string | null;
  images: string[];
}

export function formFrom(e: DraftEditState): EditForm {
  return { summary: e.summary ?? "", highlights: e.highlights.join("\n"), spec: { ...e.spec }, hero: e.hero, images: [...e.images] };
}

export const highlightLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

/** 바뀐 칸만 싣는다(안 보낸 칸은 서버가 건드리지 않는다). 바뀐 게 없으면 null */
export function editDiff(before: EditForm, after: EditForm): DraftEditReq | null {
  const out: DraftEditReq = {};
  if (after.summary.trim() !== before.summary.trim()) out.summary = after.summary;
  if (highlightLines(after.highlights).join("\n") !== highlightLines(before.highlights).join("\n")) out.highlights = highlightLines(after.highlights);
  const spec: Partial<Record<SpecKey, string>> = {};
  for (const { key } of SPEC_FIELDS) {
    const a = (after.spec[key] ?? "").trim();
    if (a !== (before.spec[key] ?? "").trim()) spec[key] = a;
  }
  if (Object.keys(spec).length) out.spec = spec;
  if (after.images.join("\n") !== before.images.join("\n")) out.images = after.images;
  if (after.hero !== before.hero && after.hero !== null) out.hero = after.hero;
  return Object.keys(out).length ? out : null;
}

/** 사진 하나 넣고 빼기 — 순서는 고른 순 */
export function toggleImage(images: readonly string[], url: string): string[] {
  return images.includes(url) ? images.filter((u) => u !== url) : [...images, url];
}

/** 판정 뒤 갈 곳 — 같은 상태 목록의 다음, 없으면 앞, 없으면 목록(S8 완료 조건 ④) */
export function afterDecision(neighbors: { prev: string | null; next: string | null }): string | null {
  return neighbors.next ?? neighbors.prev;
}

// ── S7 검수 목록 분류(대표님 2026-10-10 "526건에 무엇부터 볼지 없다") ──────────────────────────

/**
 * 1개당 남는 돈 — 판매가(초안 권장가 price.mid) × 마진율. 초안 판정(app/api/v2/_lib/drafts.ts draftDecision → lib/productDraft.ts judgeDraftSale)이
 * 판매가를 price.mid 로 두고 calcMargin 을 돌려 marginRate = margin ÷ 판매가 이므로 곱하면 그 margin 이다. 마진율이 없으면(판매가 미상) null.
 */
export function unitProfit(r: Pick<DraftListRow, "price" | "marginRate" | "marginRateAtPrice">): number | null {
  const rate = effectiveRate(r);
  return rate === null ? null : Math.round(r.price.mid * rate);
}

/**
 * 보이는 마진율 — 판정 마진(근거 있는 판매가)이 있으면 그것, 없으면 "이 판매가면" 마진(marginRateAtPrice, 판정 보류·근거 약함).
 * 대표님 2026-10-10 "정확한 마진" — 판정을 보류해도 숫자는 보여 주되 근거가 약하다고 함께 말한다(assumedMargin).
 */
export function effectiveRate(r: Pick<DraftListRow, "marginRate" | "marginRateAtPrice">): number | null {
  return r.marginRate ?? r.marginRateAtPrice ?? null;
}
export const assumedMargin = (r: Pick<DraftListRow, "marginRate" | "marginRateAtPrice">): boolean =>
  r.marginRate === null && (r.marginRateAtPrice ?? null) !== null;

/** 판매가가 매입가의 몇 배인가 — PRICE_RATIO_ALERT(5배, 실측 근거는 sourcing/decision.ts) 이상이면 같은 상품 짝을 의심한다 */
export function priceRatio(r: Pick<DraftListRow, "price" | "supplyCost">): number | null {
  return r.supplyCost > 0 ? r.price.mid / r.supplyCost : null;
}

/**
 * 한 줄 분류 — ready 걸린 것 없음(바로 검수) · check 확인할 것 있음(경고·판매가 의심·약한 근거) · blocked 막힘·계산 불가(AI 차단 · 판매가를 몰라 마진 계산 불가).
 * notes = 상태 칸에 쓸 사람 말(무엇이 걸렸나). 차단·경고 문장 자체는 목록 응답에 없어 수만 말한다(상세 화면에 문장).
 */
export type DraftIssue = "ready" | "check" | "blocked";
export interface DraftTriage {
  issue: DraftIssue;
  unit: number | null;
  notes: string[];
}

type TriageInput = Pick<DraftListRow, "price" | "marginRate" | "marginRateAtPrice" | "supplyCost" | "priceBasis" | "blockers" | "warnings"> & Partial<Pick<DraftListRow, "trademark">>;

/** 상표 배지 글 — 차단(브랜드 + 모조품 표기) · 상표 의심(사람 확인) · 호환 표기(경고). 배지가 없으면 null */
export function trademarkBadgeText(r: Partial<Pick<DraftListRow, "trademark">>): string | null {
  const t = r.trademark;
  if (!t) return null;
  const who = t.brands.join(", ");
  return t.level === "BLOCK" ? `상표 차단 — ${who}` : t.level === "GATE" ? `상표 의심 — ${who}` : `호환 표기 — ${who}`;
}

export function triageDraft(r: TriageInput): DraftTriage {
  const notes: string[] = [];
  const unit = unitProfit(r);
  const tm = trademarkBadgeText(r);
  if (tm && r.trademark?.level !== "IP") notes.push(tm);
  if (r.blockers > 0) notes.push(`AI 가 막은 것 ${r.blockers}건`);
  if (unit === null) notes.push("판매가를 몰라 마진 계산 불가");
  else if (assumedMargin(r)) notes.push("이 판매가에 팔린 증거 없음 — 마진은 이 가격 기준");
  const ratio = priceRatio(r);
  if (ratio !== null && ratio >= PRICE_RATIO_ALERT) notes.push(`판매가가 매입가의 ${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}배 — 같은 상품인지 확인`);
  if (r.warnings > 0) notes.push(`확인할 것 ${r.warnings}건`);
  if (weakBasis(r.priceBasis)) notes.push("판매가 근거 약함");
  const issue: DraftIssue = r.blockers > 0 || unit === null || r.trademark?.level === "BLOCK" ? "blocked" : notes.length > 0 ? "check" : "ready";
  return { issue, unit, notes };
}

export const ISSUE_LABEL: Readonly<Record<DraftIssue, string>> = {
  ready: "걸린 것 없음",
  check: "확인할 것 있음",
  blocked: "막힘·계산 불가",
};

/** 마진 구간 — 위탁 최소마진 10%·사입 15%(lib/sourcingPolicy.ts)를 넘는지 한눈에. low 는 15% 미만이거나 모름 */
export type MarginBand = "high" | "mid" | "low";
export const MARGIN_BANDS: readonly { id: MarginBand; label: string }[] = [
  { id: "high", label: "마진 30% 이상" },
  { id: "mid", label: "마진 15~30%" },
  { id: "low", label: "마진 15% 미만·모름" },
];
export function marginBand(rate: number | null): MarginBand {
  if (rate === null || rate < 0.15) return "low";
  return rate >= 0.3 ? "high" : "mid";
}

export type DraftSort = "triage" | "profit" | "rate" | "recent";
export const DRAFT_SORTS: readonly { id: DraftSort; label: string }[] = [
  { id: "triage", label: "볼 순서" },
  { id: "profit", label: "남는 돈 큰 순" },
  { id: "rate", label: "마진율 높은 순" },
  { id: "recent", label: "최근 만든 순" },
];

const ISSUE_ORDER: Readonly<Record<DraftIssue, number>> = { ready: 0, check: 1, blocked: 2 };

/**
 * 정렬 — triage(기본): 걸린 것 없음 → 확인할 것 있음 → 막힘, 같은 묶음 안에서는 1개당 남는 돈 큰 순(모르면 뒤).
 * 수요(월 검색)는 목록 응답에 없어 쓰지 않는다 — 넣으려면 #28 행에 키워드 월 검색이 필요하다.
 */
export function sortDrafts<T extends TriageInput & Pick<DraftListRow, "id" | "createdAt">>(rows: readonly T[], sort: DraftSort): T[] {
  const tri = new Map(rows.map((r) => [r.id, triageDraft(r)]));
  const unit = (r: T) => tri.get(r.id)?.unit ?? -Infinity;
  return [...rows].sort((a, b) => {
    if (sort === "recent") return b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
    if (sort === "rate") return (effectiveRate(b) ?? -Infinity) - (effectiveRate(a) ?? -Infinity) || a.id.localeCompare(b.id);
    if (sort === "triage") {
      const g = ISSUE_ORDER[tri.get(a.id)?.issue ?? "blocked"] - ISSUE_ORDER[tri.get(b.id)?.issue ?? "blocked"];
      if (g !== 0) return g;
    }
    return unit(b) - unit(a) || a.id.localeCompare(b.id);
  });
}

export interface DraftFilter {
  issue: DraftIssue | null;
  band: MarginBand | null;
  keyword: string | null;
}

export function filterDrafts<T extends TriageInput & Pick<DraftListRow, "keyword">>(rows: readonly T[], f: DraftFilter): T[] {
  return rows.filter(
    (r) =>
      (f.issue === null || triageDraft(r).issue === f.issue) &&
      (f.band === null || marginBand(effectiveRate(r)) === f.band) &&
      (f.keyword === null || r.keyword === f.keyword),
  );
}

/** 분류별·구간별 수(필터 전 — 칩 숫자) */
export function triageCounts(rows: readonly TriageInput[]): Record<DraftIssue | MarginBand, number> {
  const out = { ready: 0, check: 0, blocked: 0, high: 0, mid: 0, low: 0 };
  for (const r of rows) {
    out[triageDraft(r).issue] += 1;
    out[marginBand(effectiveRate(r))] += 1;
  }
  return out;
}

/** 키워드 고르기 목록 — 초안 많은 순 */
export function keywordCounts(rows: readonly Pick<DraftListRow, "keyword">[]): { keyword: string; n: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.keyword, (m.get(r.keyword) ?? 0) + 1);
  return [...m].map(([keyword, n]) => ({ keyword, n })).sort((a, b) => b.n - a.n || a.keyword.localeCompare(b.keyword, "ko"));
}

/**
 * 마지막 자동 실행 기록(collect_run.error_text) — 한 줄 요약 + 펼침. 기록은 "개수 요약 · 고른 이유 — 키워드: 사유 | 키워드: 사유 …" 모양이다.
 * 고른 이유가 없으면 전부 head. 더 쪼개지 않는다(문장 모양이 바뀌어도 잃는 것이 없게).
 */
const PICKS_MARK = " · 고른 이유 — ";
export function runNote(note: string): { head: string; picks: string[] } {
  const at = note.indexOf(PICKS_MARK);
  if (at < 0) return { head: note, picks: [] };
  return {
    head: note.slice(0, at),
    picks: note
      .slice(at + PICKS_MARK.length)
      .split(" | ")
      .map((x) => x.trim())
      .filter(Boolean),
  };
}
