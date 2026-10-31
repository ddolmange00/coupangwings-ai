import type { PriceBasis } from "../api/contract/drafts";

/**
 * 오늘 데스크 — 초안 목록·상세에 이미 있는 값만 화면 말로 옮긴다.
 * 🔴 2단계 데이터(동일상품 실판매가 목록, 가격 근거 exact/median/minmargin, AI가 고친 회차)는 없는 것을 있는 것처럼 만들지 않는다.
 * 🔴 화면 글에 '수정 필요'·'수정 요청'을 넣지 않는다. 그 말은 루프 안 판정이고 주인 화면 밖이다.
 */

export const REJECT_REASONS = ["가격이 안 맞음", "사양·사진 오류", "상품성 낮음", "기타"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

const HIDDEN_VERDICT = /수정\s*필요|수정\s*요청|needs_fix|recommend_approve|recommend_reject|recommend_fix/;

export function reviewExcerpt(notes: string | null | undefined): string | null {
  const lines = (notes ?? "").split("\n").map((l) => l.replace(/^[✅⛔↩📦🔴⚠️⚠·?\s]+/u, "").trim()).filter(Boolean);
  const last = lines.at(-1);
  if (!last || HIDDEN_VERDICT.test(last)) return lines.filter((l) => !HIDDEN_VERDICT.test(l)).at(-1) ?? null;
  return [...last].slice(0, 180).join("");
}

/** 카드·확인 패널의 고른 이유. 에이전트 메모가 있으면 그것, 없으면 초안 재검증 줄. 최대 3줄. */
export function reasonBullets(agentNotes: string | null | undefined, reviewLines: readonly string[]): string[] {
  const clean = (raw: string) => raw.replace(/^[✅⛔↩📦🔴⚠️⚠·?→\s]+/u, "").replace(/\s+/g, " ").trim();
  const take = (lines: readonly string[]) => lines.map(clean).filter((l) => l && !HIDDEN_VERDICT.test(l)).slice(0, 3);
  const fromAgent = take((agentNotes ?? "").split("\n"));
  if (fromAgent.length) return fromAgent;
  return take(reviewLines);
}

export interface BasisView {
  label: string;
  tone: "ok" | "warn";
  /** 새 가격 근거가 아직 없을 때 카드·패널에 같이 보이는 말 */
  fallback: string;
}

const BASIS_FALLBACK = "동일상품 실판매가·중앙값(대체)·최소마진가(대체)는 2단계에서 채워집니다. 지금은 초안에 저장된 기존 근거만 보입니다.";

export function basisView(basis: PriceBasis): BasisView {
  switch (basis) {
    case "confirmed":
      return { label: "기존 근거 · 같은 상품", tone: "ok", fallback: BASIS_FALLBACK };
    case "band":
      return { label: "기존 근거 · 시세 밴드", tone: "warn", fallback: BASIS_FALLBACK };
    case "pool":
      return { label: "기존 근거 · 키워드 표본", tone: "warn", fallback: BASIS_FALLBACK };
    case "floor":
      return { label: "기존 근거 · 최소마진가", tone: "warn", fallback: BASIS_FALLBACK };
  }
}

export interface StoredOffer {
  where: string;
  seller: string;
  title: string;
  price: number;
  ship: number | null;
  at: string | null;
  url: string | null;
  match: string;
}

export interface MarketSample {
  title: string;
  price: number;
  mall?: string | null;
  shippingFee?: number | null;
  url?: string | null;
  reviewCount?: number | null;
}

/** 초안 evidence 에 이미 있는 시장 상품. 새 '동일상품 실판매가' 목록이 아니다. */
export function storedOffers(input: {
  collectedAt: string | null;
  matched: { title: string; price: number; url: string | null; mall?: string | null; shippingFee?: number | null; basis: "image" | "title"; reviewCount: number | null } | null;
  samples: readonly MarketSample[];
}): StoredOffer[] {
  const out: StoredOffer[] = [];
  if (input.matched) {
    const m = input.matched;
    out.push({
      where: m.mall?.trim() || "시장",
      seller: m.mall?.trim() || "판매자 기록 없음",
      title: m.title,
      price: m.price,
      ship: m.shippingFee ?? null,
      at: input.collectedAt,
      url: m.url,
      match: m.basis === "image" ? "사진 일치(기존 대조)" : "제목 일치(기존 대조)",
    });
  }
  for (const s of input.samples) {
    out.push({
      where: s.mall?.trim() || "시장",
      seller: s.mall?.trim() || "판매자 기록 없음",
      title: s.title,
      price: s.price,
      ship: s.shippingFee ?? null,
      at: input.collectedAt,
      url: s.url ?? null,
      match: s.reviewCount != null ? `리뷰 ${s.reviewCount}건(기존 표본)` : "기존 시세 표본",
    });
  }
  return out;
}

export interface ComplianceItem {
  label: "문구" | "상표" | "이미지 사용권" | "법무" | "KC";
  note: string;
  /** 통과로 단정할 기록이 있으면 true. 없으면 화면은 '모름'으로 둔다 */
  known: boolean;
}

export function complianceItems(input: {
  copyNotes: readonly string[];
  trademark: { level: string; brands: string[] } | null;
  kc: string | null;
  overseas: boolean;
}): ComplianceItem[] {
  const copy = input.copyNotes.find((l) => /문구|카피|금지어|표시/.test(l));
  return [
    { label: "문구", note: copy ?? "문구 검사 결과가 이 초안에 없습니다", known: Boolean(copy) },
    {
      label: "상표",
      note: input.trademark ? `${input.trademark.level} · ${input.trademark.brands.join(", ") || "이름 없음"}` : "상표 판정 기록이 없습니다",
      known: Boolean(input.trademark),
    },
    {
      label: "이미지 사용권",
      note: input.overseas ? "해외 사진입니다. 사용권 확인 기록은 등록 단계에서 봅니다" : "국내 도매처 사진입니다. 별도 사용권 실사 기록은 없습니다",
      known: false,
    },
    { label: "법무", note: "법무 확인 표시는 이 화면에서 저장하지 않습니다. 등록 화면의 기존 확인을 씁니다", known: false },
    { label: "KC", note: input.kc ? `사양에 인증번호 ${input.kc}` : "인증번호가 초안 사양에 없습니다", known: Boolean(input.kc) },
  ];
}

export const AI_FIXES_EMPTY = "AI가 고친 목록이 이 초안에 없습니다.";
export const EXACT_OFFERS_EMPTY = "동일 상품 실판매가 목록이 없습니다. 중앙값이나 최소마진가로 대체됐으면 그 배지가 붙습니다.";

export type SaleBasisKind = "exact" | "median" | "minmargin";

/** 2단계 가격 근거 배지. 옛 priceBasis 와 섞지 않는다. */
export function saleBasisLabel(basis: SaleBasisKind): { label: string; tone: "ok" | "warn" } {
  if (basis === "exact") return { label: "동일상품 실판매가", tone: "ok" };
  if (basis === "median") return { label: "중앙값(대체)", tone: "warn" };
  return { label: "최소마진가(대체)", tone: "warn" };
}

export function dropHeadline(count: number): string {
  return `자동 탈락 ${count.toLocaleString("ko-KR")}건`;
}
