import { matchSignal } from "./productMatch.ts";
import { priceBand, type ProductCandidate } from "./productResolve.ts";
import { marketLink } from "./marketLinks.ts";
import { offerComparisonIssue } from "./marketOffer.ts";
import type { SaleInput } from "./margin.ts";

/** 없는 선택 키는 기록 없음이다. null(확인했으나 모름)과 구별한다. */
export interface StoredSample {
  title: string;
  price: number;
  mall?: string | null;
  shippingFee?: number | null;
  url?: string | null;
  linkKind?: "product" | "search" | null;
  reviewCount?: number | null;
}

const isNullableString = (v: unknown) => v === null || typeof v === "string";
const isNullableNumber = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v));

/** 저장 JSON 손상은 빈 근거로 숨기지 않고 호출자가 행별 사유로 표시한다. */
export function parseSamples(raw: string | null): StoredSample[] {
  if (!raw) return [];
  const v = JSON.parse(raw) as unknown;
  if (!Array.isArray(v)) throw new Error(`predicted_samples 가 배열이 아닙니다 — ${raw.slice(0, 80)}`);
  return v.map((x) => {
    const bad = () => new Error(`predicted_samples 항목 모양이 틀립니다 — ${JSON.stringify(x).slice(0, 80)}`);
    if (x === null || typeof x !== "object" || Array.isArray(x)) throw bad();
    const o = x as Record<string, unknown>;
    if (typeof o.title !== "string" || typeof o.price !== "number" || !Number.isFinite(o.price)) throw bad();
    const out: StoredSample = { title: o.title, price: o.price };
    for (const key of ["mall", "url"] as const) {
      if (!(key in o)) continue;
      if (!isNullableString(o[key])) throw bad();
      out[key] = o[key] as string | null;
    }
    for (const key of ["shippingFee", "reviewCount"] as const) {
      if (!(key in o)) continue;
      if (!isNullableNumber(o[key])) throw bad();
      out[key] = o[key] as number | null;
    }
    if ("linkKind" in o) {
      if (o.linkKind !== null && o.linkKind !== "product" && o.linkKind !== "search") throw bad();
      out.linkKind = o.linkKind as StoredSample["linkKind"];
    }
    return out;
  });
}

/** 저장 verdict/similarity는 과거 판정이다. 읽을 때도 현재 상품·모델·수량 계약을 적용한다. */
export const storedSameSignal = (sourceTitle: string, marketTitle: string, keyword?: string) =>
  matchSignal(sourceTitle, marketTitle, keyword);

export interface StoredEvidenceInput {
  sourceTitle: string;
  keyword?: string;
  cost: number;
  /** 저장 matched 및 기존 금액 조건을 통과한 후보만 전달한다. */
  same: { title: string; price: number; reviewCount?: number | null; shippingFee?: number | null; label?: string } | null;
  band: { sampleN: number | null; samples: readonly StoredSample[] } | null;
}

export interface RevalidatedStoredEvidence {
  same: SaleInput["same"];
  predicted: SaleInput["predicted"];
  band: ProductCandidate["band"];
  samples: StoredSample[];
  notes: string[];
}

/** I/O 없이 저장 근거를 재검증한다. 잘린 표본의 예전 통계는 복구·추정하지 않는다. */
export function revalidateStoredProductEvidence(input: StoredEvidenceInput): RevalidatedStoredEvidence {
  const out: RevalidatedStoredEvidence = { same: null, predicted: null, band: null, samples: [], notes: [] };
  const same = input.same;
  if (same) {
    if (storedSameSignal(input.sourceTitle, same.title, input.keyword).confidence === "same") {
      out.same = { price: same.price, label: same.label ?? same.title, reviewCount: same.reviewCount ?? null, shippingFee: same.shippingFee ?? null };
    } else {
      out.notes.push(offerComparisonIssue(input.sourceTitle, same.title) ?? "저장된 동일상품 연결이 현재 상품명·모델·규격 기준을 통과하지 못해 제외했습니다 — 시장가 재대조 필요");
    }
  }
  const saved = input.band;
  if (!saved) return out;
  const n = saved.sampleN;
  if (n === null || !Number.isInteger(n) || n <= 0 || saved.samples.length < n) {
    out.notes.push(n != null && n > saved.samples.length
      ? `예측 표본 ${n}건 중 ${saved.samples.length}건만 저장되어 전체 시세를 재검증할 수 없습니다 — 예전 예측가 사용 보류 · 시장가 재대조 필요`
      : "저장 예측의 전체 표본 수가 없어 완전성을 확인할 수 없습니다 — 예전 예측가 사용 보류 · 시장가 재대조 필요");
    return out;
  }
  const band = priceBand(input.sourceTitle, saved.samples.map((s) => ({
    name: s.title, price: s.price, source: "stored", link: s.url ?? null,
    mallName: s.mall, shippingFee: s.shippingFee, reviewCount: s.reviewCount,
  })), input.cost, input.keyword);
  if (!band) {
    out.notes.push("저장 예측 표본을 현재 상품·수량·규격 기준으로 다시 걸렀으나 유효 표본이 부족합니다 — 예전 예측가 사용 보류 · 시장가 재대조 필요");
    return out;
  }
  // priceBand의 검증 결과와 같은 오퍼를 보이되 옛 선택 칸의 '기록 없음'을 보존한다.
  const key = (s: StoredSample) => JSON.stringify([s.title, s.price, s.mall ?? null, marketLink(s.url, s.title)?.url ?? null]);
  const originals = new Map(saved.samples.map((s) => [key(s), s]));
  out.samples = (band.allSamples ?? band.samples).map((s) => {
    const value = { title: s.title, price: s.price, mall: s.mall, url: s.link };
    return { ...(originals.get(key(value)) ?? value) };
  });
  out.band = band;
  out.predicted = { price: band.median, sampleN: out.samples.length, soldN: band.soldSamples, samples: out.samples,
    shipped: band.shipped, label: `같은 종류 상품 ${out.samples.length}건 시세(저장 전체 표본 재검증 · 판매가는 최소마진가)` };
  if (out.samples.length !== saved.samples.length) out.notes.push(`저장 표본 ${saved.samples.length}건 중 현재 기준을 통과한 ${out.samples.length}건으로 시세를 다시 계산했습니다`);
  return out;
}
