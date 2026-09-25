import { SOURCE_LABEL, type SourceItem } from "./multiSource.ts";
import type { SupplyMatchVerdict } from "./supplyMatchInterpretation.ts";

/**
 * 🔴 이 파일은 화면(브라우저 번들)에서도 읽힌다 — lib/domeggook.ts(node:fs)에 두면 옛 /sourcing 화면 빌드가 깨진다(2026-09-25).
 * 매입처 상품 원문 주소 — 시장별로 다르다. 도매매(위탁) 상품을 도매꾹 주소로 열면 사입가(다른 가격·최소 수량)가 보인다
 * (실측 2026-09-25: 49959915 도매매 1,500원·최소 1개 / 도매꾹 1,200원·최소 5개). 도매매 상품 주소 domeme.domeggook.com/s/{번호} 는 200 확인.
 */
export function supplyPageUrl(no: string, market: "dome" | "supply"): string {
  const id = encodeURIComponent(no);
  return market === "dome" ? `https://domeggook.com/${id}` : `https://domeme.domeggook.com/s/${id}`;
}

export function productAnalysisHref(item: Pick<SourceItem, "platform" | "id">, keyword: string): string {
  return `/sourcing/product/${encodeURIComponent(item.platform)}/${encodeURIComponent(item.id)}?keyword=${encodeURIComponent(keyword)}`;
}

type RegistrationTarget = Pick<
  SourceItem,
  "platform" | "id" | "title" | "url" | "image" | "seller"
>;

function setOptional(params: URLSearchParams, key: string, value: string | null | undefined) {
  const normalized = value?.trim();
  if (normalized) params.set(key, normalized);
}

function addTargetContext(params: URLSearchParams, target: RegistrationTarget) {
  params.set("targetPlatform", target.platform);
  params.set("targetId", target.id);
  params.set("targetTitle", target.title);
  setOptional(params, "targetUrl", target.url);
  setOptional(params, "targetImage", target.image);
  setOptional(params, "targetSeller", target.seller);
}

/**
 * 판매상품에서 등록을 시작하되 아직 국내 매입 후보가 없을 때도 선택 문맥을 잃지 않는다.
 * 등록기는 이 정보를 판매 기준으로만 보여 주고, 실제 등록 원천인 도매상품번호는 별도로 받는다.
 */
export function targetRegistrationHref(target: RegistrationTarget, keyword: string): string {
  const params = new URLSearchParams({ keyword });
  addTargetContext(params, target);
  return `/products/new?${params.toString()}`;
}

/** 기존 도매상품 탐색 화면에서 선택한 원문 정보를 등록 작업대로 넘긴다. */
export function wholesaleRegistrationHref(input: {
  no: string;
  market: "supply" | "dome";
  sellPrice?: number | null;
  keyword?: string | null;
  sourceTitle?: string | null;
  sourceUrl?: string | null;
  sourceImage?: string | null;
}): string {
  const params = new URLSearchParams({ no: input.no, market: input.market });
  if (input.sellPrice && input.sellPrice > 0) {
    params.set("price", String(Math.round(input.sellPrice)));
  }
  setOptional(params, "keyword", input.keyword);
  setOptional(params, "sourceTitle", input.sourceTitle);
  setOptional(params, "sourceUrl", input.sourceUrl);
  setOptional(params, "sourceImage", input.sourceImage);
  return `/products/new?${params.toString()}`;
}

/** 플랫폼은 수집 경로이고 seller가 실제 판매처다. 둘을 같은 라벨로 표현하지 않는다. */
export function retrievalChannelLabel(item: Pick<SourceItem, "platform" | "retrievalLabel">): string {
  if (item.platform === "naver") return "네이버 검색 경유";
  return item.retrievalLabel ?? SOURCE_LABEL[item.platform];
}

/**
 * 판매상품 분석에서 고른 국내 매입 후보를 기존 등록 작업대로 넘긴다.
 * 상품 원문(판매처)과 등록 원천(도매 상품)을 섞지 않도록 두 제목과 동일도 근거를 함께 보존한다.
 */
export function domesticRegistrationHref(input: {
  no: string;
  market: "supply" | "dome";
  sellPrice: number;
  keyword: string;
  target: RegistrationTarget;
  sourceTitle: string;
  sourceUrl?: string;
  sourceImage?: string;
  matchVerdict: Exclude<SupplyMatchVerdict, "different">;
  confidence: number;
}): string {
  const params = new URLSearchParams({
    no: input.no,
    market: input.market,
    price: String(Math.max(0, Math.round(input.sellPrice))),
    keyword: input.keyword,
    sourceTitle: input.sourceTitle,
    match: input.matchVerdict,
    confidence: String(Math.max(0, Math.min(100, Math.round(input.confidence)))),
  });
  addTargetContext(params, input.target);
  setOptional(params, "sourceUrl", input.sourceUrl);
  setOptional(params, "sourceImage", input.sourceImage);
  return `/products/new?${params.toString()}`;
}
