import type { DraftEditReq, DraftEditState, DraftEvidence, DraftStatus, PriceBasis, ReviewLine, SpecKey } from "../api/contract/drafts";

/**
 * S7·S8 표기와 편집 계산 — 순수 함수(시험 대상). 판정·가격은 서버가 정한 그대로 글자로 옮기기만 한다.
 */

const num = new Intl.NumberFormat("ko-KR");
export const won = (n: number | null) => (n === null ? "—" : `${num.format(Math.round(n))}원`);
export const pct = (r: number | null, digits = 1) => (r === null ? "—" : `${(r * 100).toFixed(digits)}%`);

/** 상태 탭 5개 — 순서는 사람이 먼저 볼 것부터(S7) */
export const STATUS_TABS: readonly { id: DraftStatus; label: string; hint: string }[] = [
  { id: "ai_reviewed", label: "사람이 볼 차례", hint: "AI 가 다시 조회해 대조한 초안 — 승인하면 등록할 수 있습니다" },
  { id: "approved", label: "승인됨", hint: "등록하면 검수한 그 내용이 그대로 올라갑니다" },
  { id: "draft", label: "검수 전", hint: "만들어졌지만 AI 재검증이 아직 안 됐거나 실패한 것" },
  { id: "dropped", label: "접음", hint: "AI 또는 사람이 접은 것 — 다시 열 수 있습니다" },
  { id: "listed", label: "등록됨", hint: "쿠팡에 올라간 것" },
  { id: "trashed", label: "휴지통", hint: "삭제한 초안 — 내용과 기록은 보관되며 복원 후 다시 승인합니다" },
];

export function statusLabel(s: DraftStatus): string {
  return STATUS_TABS.find((t) => t.id === s)?.label ?? s;
}

/** 주소 ?status= — 모르는 값은 기본(사람이 볼 차례) */
export function statusFrom(raw: string | null): DraftStatus {
  return STATUS_TABS.find((t) => t.id === raw)?.id ?? "ai_reviewed";
}

export const BASIS_LABEL: Readonly<Record<PriceBasis, string>> = {
  confirmed: "같은 상품",
  band: "시세 밴드",
  pool: "키워드 표본(약함)",
  floor: "하한만(가장 약함)",
};

/** 근거가 약한 쪽(pool·floor)은 표에서 경고 글씨 */
export const weakBasis = (b: PriceBasis) => b === "pool" || b === "floor";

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
