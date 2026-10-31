import type { DatabaseSync } from "node:sqlite";
import type { ProductDetail } from "./productResolve.ts";
import { judgeSale, priceEvidenceOf, type PriceEvidence, type SaleDecision } from "./margin.ts";
import { revalidateStoredProductEvidence } from "./storedProductEvidence.ts";
import type { PriceRecommendation } from "./pricing.ts";
import type { MarketLinkKind } from "./marketLinks.ts";
import { minMarginRateFor } from "./sourcingPolicy.ts";
import { supplyPageUrl } from "./sourcingLinks.ts";
import type { KeywordReason } from "../ui/src/lib/api/contract/keywords.ts";
import { parseRegistration, type DraftRegistration } from "../ui/src/lib/api/contract/registration.ts";
import type { OverseasDraftSource, SourcingMode } from "../ui/src/lib/api/contract/overseas.ts";

/**
 * 등록 초안 — 상세페이지 생성부터 사람 승인까지가 여기서 산다.
 *
 * 🔴 왜 DB 에 두는가: 대표님 구상(2026-09-03) — "상세페이지를 데이터베이스에 저장해서
 *    클로드 자동화 시켜서 매일 몇시에 어느 데이터베이스 확인해서 실제 타당한지 보고
 *    상세페이지 개선해줘." 그러려면 초안이 **다시 열어 볼 수 있는 상태로** 남아야 한다.
 *
 * 🔴 **재검증에 필요한 것을 함께 저장한다.** 초안 문장만 읽고 다듬는 것은 검수가 아니라 윤문이다.
 *    "이 가격이 아직 타당한가"를 판정하려면 당시 근거(매입 원문·시세·짝)가 있어야
 *    그때와 지금을 대조할 수 있다. evidence 가 그 자리다.
 */

/** 가격을 무엇에 근거해 정했나. 강한 순이다. */
export type PriceBasis =
  /** 같은 상품이 시장에서 확인됐다 — 그 가격이 정답이다. */
  | "confirmed"
  /** 같은 상품은 없고 **이 상품과 비슷한 것들**이 이 값에 팔린다 — 그 자리에 건다. */
  | "band"
  /**
   * 이 상품으로는 아무것도 못 찾아 **키워드 전체 표본**의 분포에 걸었다. 약한 근거다.
   *
   * 🔴 band 와 반드시 구분한다. 대표님이 명시적으로 거부한 방식이 이것이다 —
   *    "그 상품 위의 쇼파 카테고리 전체 가격 평균은 중요하지가 않아... 어림짐작으로는
   *    마진계산이 전혀 메리트가 없다." 실측(2026-09-03): "[홈앤비전]걸이형 타공 스텐
   *    사각 수저통" 초안이 근거를 band 로 적었지만 evidence.band 는 null 이었다 —
   *    상품별 밴드가 아니라 키워드 표본에서 나온 값이었고, 이름이 그 사실을 가리고 있었다.
   */
  | "pool"
  /** 시세를 못 봤다 — 최소 마진 하한만으로 정했다. 가장 약한 근거다. */
  | "floor";

export type DraftStatus =
  /** 막 만들어졌다. 아직 아무도 안 봤다. */
  | "draft"
  /** AI 검수를 거쳤다. 사람이 볼 차례다. */
  | "ai_reviewed"
  /** 로컬 등록 검사를 통과했다. 아직 승인은 아니다. */
  | "ready"
  /** 상위 N건 밖이라 승인 대기에서 빼 둔 것. 행은 남고 사유가 draft_queue 에 있다. */
  | "held"
  /** 사람이 승인했다. 등록해도 된다. */
  | "approved"
  /** 등록됐다. */
  | "listed"
  /** 접었다 — 사유는 review_notes 에 남는다. */
  | "dropped"
  /** 휴지통 — 자료와 기록을 보관하며 복원 후 재승인이 필요하다. */
  | "trashed";

/** 상세페이지 한 조각. 통짜 HTML 이 아니라 조각이라 **부분 재생성**이 된다. */
export interface DraftSection {
  /**
   * hero=대표 문구 · spec=규격 · option=옵션 · shipping=배송 · caution=주의 · seo=검색어 ·
   * image=상품 사진(body 에 URL 을 줄바꿈으로 나열) ·
   * highlight=강조 문구(핵심 셀링포인트, 줄마다 1개 — 있으면 option·caution 첫 줄 대신 쓴다) ·
   * detail=내용 블록(data.block = 구성품 composition · 사이즈 size · 옵션 안내 options · 사용법 usage · 관리 care · 주의 caution — ui/src/lib/api/contract/detailContent.ts)
   */
  kind: "hero" | "spec" | "option" | "shipping" | "caution" | "seo" | "image" | "highlight" | "detail";
  heading: string;
  body: string;
  /**
   * 이 문장이 어디서 나왔나. 🔴 **지어낸 문장과 원문에서 온 문장을 구별한다** —
   * 검수 AI 가 "이건 원문 대조 대상"과 "이건 카피라 취향 문제"를 갈라야 하기 때문이다.
   * human = 검수 화면에서 사람이 고침 · agent = 외부 에이전트가 PATCH 로 고침(사람 수정과 기록에서 구분한다).
   * 둘 다 다시 만들기가 덮지 않는다.
   */
  from: "supply" | "market" | "generated" | "human" | "agent";
  /**
   * 조각이 지닌 **구조화된 값**. body 는 사람이 읽는 문자열이라 등록에 필요한 구조를 잃는다 —
   * "원산지 · 중국 / 제조 · 데몬하우스" 를 다시 쪼개 파싱하는 것은 취약하다.
   * 🔴 조각이 곧 소스여야 등록까지 한 줄로 흐른다. 표시와 구조를 함께 지닌다.
   */
  data?: Record<string, string>;
}

/** 판정 당시의 근거. 나중에 지금과 대조해 "아직 타당한가"를 본다. */
export interface DraftEvidence {
  /** 공급 API의 상품명. 사람이 편집한 판매 제목과 대조 원문을 분리한다. 옛 초안은 title로 재검사한다. */
  sourceTitle?: string;
  /**
   * 같은 상품으로 확인된 시장 상품(있을 때만). 🔴 판매 흔적(priceEvidence sold)이 없으면 이 가격은 판매가 근거가 아니다(lib/margin.ts judgeSale).
   * mall·shippingFee·linkKind 는 2026-09-26 이후 초안부터 있다(옛 초안은 undefined = 기록 없음).
   */
  matched: {
    title: string;
    price: number;
    /** 광고·중계 주소가 아닌 링크(lib/marketLinks.ts). linkKind search 면 상품명 검색 주소다 */
    url: string | null;
    basis: "image" | "title";
    /** 이 가격에 실제로 팔린 흔적이 있나. listed = 올라와 있을 뿐 아무도 안 샀다. */
    priceEvidence: PriceEvidence;
    reviewCount: number | null;
    /** 판매처(몰). null = 모름 */
    mall?: string | null;
    /** 그 시장 상품의 배송비. 0 = 무료 · null = 모름 */
    shippingFee?: number | null;
    linkKind?: MarketLinkKind | null;
  } | null;
  /** 비슷한 상품들이 팔리던 값 */
  band: {
    low: number;
    median: number;
    high: number;
    sampleN: number;
    /**
     * 표본 중 **실제로 팔린 흔적(리뷰>0)이 있는 것**의 수.
     * 🔴 0 이면 이 시세는 "아무도 안 산 값들의 평균"이다 — 검수가 그렇게 말해야 한다.
     */
    soldSamples: number;
    /**
     * 밴드를 이룬 전체 상품들. 옛 초안은 상위 8건만 저장됐을 수 있어 sampleN과 대조한다. 🔴 개수만 저장하면 검수가 **무엇 때문에 이 값이 나왔는지** 못 본다 —
     * "시세 12,815원"만 남으면 그 안에 서랍용 칸막이가 섞였는지 알 길이 없다.
     * mall·shippingFee·url·linkKind·reviewCount 는 2026-09-26 이후 초안부터 있다(옛 초안은 undefined = 기록 없음 · null = 모름).
     */
    samples: {
      title: string;
      price: number;
      mall?: string | null;
      shippingFee?: number | null;
      url?: string | null;
      linkKind?: MarketLinkKind | null;
      reviewCount?: number | null;
    }[];
  } | null;
  /** 경쟁 — 그때 판매처가 몇 곳이었나 */
  competition: { sellerCount: number; coupangLowest: number | null } | null;
  /**
   * 매입처 비교에서 진 후보들. 최선이 품절나면 여기서 고른다.
   * moq = 최소 주문 수량(null = 모름) — 2026-09-26 이후 초안부터 있다(옛 초안은 undefined = 기록 없음).
   */
  alternatives: { source: string; landedCost: number; url: string; moq?: number | null }[];
  /** **매입처**의 품질 신호(없으면 null). 해외 매입 별점은 아직 소스가 없다(실측 2026-09-03). */
  quality: { rating: number | null; reviewCount: number | null } | null;
  /**
   * **시장에서 확인된 같은 상품**의 별점·리뷰. 짝이 확정됐을 때만 채운다.
   *
   * 🔴 quality(매입처)와 다른 축이다. 이건 **우리가 팔 바로 그 상품이 시장에서 어떻게 받아들여지나**다 —
   *    별점이 낮으면 싸게 사도 반품으로 돌아온다(대표님 2026-09-03: "싸다고 샀다가 상품이
   *    개판이면 걍 무조건 반품이잖아"). 리뷰 수는 그 가격이 실제로 팔린 값이라는 증거이기도 하다.
   *    네이버 공급자(SerpApi·Bright Data)만 준다 — 다나와는 안 준다.
   */
  marketQuality: { rating: number | null; reviewCount: number | null } | null;
  /** 이 근거를 언제 모았나. 재검증이 "며칠 전 값"인지 알아야 한다. */
  collectedAt: string;
  /**
   * 원가 분해 — supplyCost(실질원가)는 셀러 부담 배송비를 합친 값이라 SKU 화면의 "원가"와 숫자가 달라 보였다
   * (실측 2026-09-24: 63411861 목록 원가 4,050원 vs 초안 7,050원 = 4,050 + 배송 3,000).
   * unit = lib/margin.ts purchaseCost 의 원가(해당 시장 · 최소 주문 수량 상세 공급가). 2026-09-24 이전 초안에는 없다.
   */
  cost?: { unit: number; shipBorne: number; shipFee: number; shipBearer: string };
  /** 초안을 만들 때의 판매가 근거·판정(lib/margin.ts judgeSale). 2026-09-24 이전 초안에는 없다. */
  judgement?: { basis: "same" | "predicted" | "unknown"; judgement: "추천" | "비추천" | "판단 보류"; reason: string; minMarginPrice: number | null };
  /**
   * 초안을 만들 때의 공급사 최소 재판매가(도매꾹 상세, 0 = 미설정 → null). 검수 화면의 판정(judgeDraftSale)이 이 값으로
   * 재판매가 규칙을 다시 본다. 2026-09-25 이전 초안에는 없다(undefined — 그때는 모른다).
   */
  resaleMinimum?: number | null;
  /**
   * 초안을 만들 때 그 키워드의 추천 사유 카드(keyword_score.reasons 복사 — lib/db.ts readKeywordReasons, lib/sourcingRun.ts draftReasons).
   * 5단계에서 "무슨 이유로 고른 키워드가 실제로 팔렸나"(사유별 적중률)를 대조하는 자리다. 2026-09-26 이전 초안에는 없다(undefined).
   * 채점 행이 없거나 옛 행이면 빈 배열(그때 사유가 기록되지 않았다).
   */
  keywordReasons?: KeywordReason[];
  /**
   * 공급사 사업자명(도매꾹 seller.company.name) — 상세페이지 위탁·개인정보 처리 위탁 고지의 수탁자(lib/detailPage.ts consignmentNotice).
   * 미리보기(외부 조회 0)가 등록과 같은 고지를 그리게 초안에 남긴다. 2026-10-01 이전 초안·개인 정회원 공급사는 없다(등록 때 상세로 채운다).
   */
  supplier?: string | null;
  /**
   * 추천 판매가와 그 근거(lib/pricing.ts recommendPrice — 카테고리 수수료 · 최소 수익가 · 시장 위치 · 광고 시나리오 [가정]).
   * 2026-10-10 이후 초안부터 있다(lib/sourcingRun.ts 가 applyPriceRecommendation 으로 싣는다). 옛 초안은 undefined.
   * 🔴 판정(judgeDraftSale)은 여기 fee(카테고리 수수료)로 다시 본다 — 고정 10.9% 로 다시 보면 저수수료 카테고리가 추천→비추천으로 뒤집힌다.
   */
  pricing?: PriceRecommendation;
}

export interface ProductDraft {
  id: string;
  keyword: string;
  title: string;
  supplySource: string;
  supplyNo: string;
  supplyUrl: string;
  supplyCost: number;
  priceBasis: PriceBasis;
  price: { low: number; mid: number; high: number; floor: number };
  marginRate: number | null;
  evidence: DraftEvidence;
  sections: DraftSection[] | null;
  status: DraftStatus;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  /**
   * 쿠팡 등록 입력(카테고리·고시·구매옵션·인증·판매가·추가 이미지). 없으면 null(아직 안 정함 · 옛 DB).
   * 🔴 saveDraft 는 이 칸을 쓰지 않는다 — 사람이 정한 것을 재생성이 덮지 않게, 저장은 saveRegistration 한 곳.
   */
  registration?: DraftRegistration | null;
  /**
   * 매입 방식(CP-28) — product_draft.sourcing_mode. 없으면(옛 행·옛 DB) domestic. 🔴 supplySource 글자로 추정하지 않는다.
   */
  sourcingMode?: SourcingMode;
  /** 해외 매입 원문(product_draft.overseas_json) — 해외 초안만. 국내는 null */
  overseas?: OverseasDraftSource | null;
}

/** 초안의 매입 방식 — 열 값(없으면 domestic) */
export function draftModeOf(draft: Pick<ProductDraft, "sourcingMode">): SourcingMode {
  return draft.sourcingMode ?? "domestic";
}

/**
 * 초안 판매가의 판정 — lib/margin.ts judgeSale 을 초안 값으로 돌린다(SKU 목록·SKU 상세와 같은 함수).
 *   confirmed → 동일상품 · band → 판매가 예측 · floor(최소마진가 임시 기입)·pool(옛 규칙의 키워드 전체 표본) → 판매가 미상.
 * cost 는 호출자가 준다 — 검수 화면은 초안의 실질원가(supplyCost, 배송비 포함 · shipping 0), 등록 준비는 지금 도매꾹 원가.
 * 공급사 최소 재판매가도 같은 규칙으로 본다 — 호출자가 지금 도매꾹 값을 주면(등록 준비) 그것, 안 주면(undefined) 초안에 기록된 값.
 */
export function judgeDraftSale(
  draft: Pick<ProductDraft, "title" | "keyword" | "supplySource" | "priceBasis" | "price" | "evidence" | "sourcingMode">,
  cost: { cost: number | null; costNote: string | null; shippingFee: number; shippingBearer: string; resaleMinimum?: number | null },
): SaleDecision {
  // 🔴 방식은 열에서(CP-28) — 예전에는 supplySource 글자로 추정했다(도매꾹·도매매가 아니면 해외)
  const mode = draftModeOf(draft);
  const origin = mode !== "domestic" ? "overseas" : draft.supplySource === "도매꾹" ? "dome" : "supply";
  const mid = draft.price.mid;
  const band = draft.evidence.band;
  const matched = draft.evidence.matched;
  const eligibleMatch = matched && (draft.priceBasis === "confirmed" || (draft.priceBasis === "floor" && priceEvidenceOf(matched.reviewCount) !== "sold"));
  /**
   * 🔴 해외 초안의 동일상품은 **운영자가 같은 물건이라고 확인해 붙인 국내 상품**이다 — 상품명 대조(storedSameSignal)를 다시 하지 않는다.
   *    해외 원문(중국어·영어)과 국내 상품명(한국어)은 글자 유사도가 낮아(실측 "Portable mini humidifier" ↔ "휴대용 미니 가습기" 0.4) 다시 대조하면
   *    초안을 만들 때 '추천'이던 판정이 검수·등록 준비에서 '판매가 미상'으로 뒤집힌다.
   */
  const checked = mode !== "domestic"
    ? {
        same: eligibleMatch ? { price: matched.price, label: `운영자 확인 국내 동일상품 ${matched.title}`, reviewCount: matched.reviewCount, shippingFee: matched.shippingFee ?? null } : null,
        predicted: null,
        notes: [] as string[],
      }
    : revalidateStoredProductEvidence({
        sourceTitle: draft.evidence.sourceTitle ?? draft.title,
        keyword: draft.keyword,
        cost: cost.cost ?? 0,
        same: eligibleMatch ? { ...matched, label: matched.title } : null,
        band: draft.priceBasis === "band" && band ? { sampleN: band.sampleN, samples: band.samples } : null,
      });
  const decision = judgeSale({
    ...cost,
    resaleMinimum: cost.resaleMinimum !== undefined ? cost.resaleMinimum : (draft.evidence.resaleMinimum ?? null),
    minMarginRate: minMarginRateFor(origin),
    // 초안을 만들 때 고른 카테고리 수수료(추천가와 같은 요율) — 없으면(옛 초안) judgeSale 이 상한 요율로 본다
    ...(draft.evidence.pricing?.fee ? { fee: draft.evidence.pricing.fee } : {}),
    // 등록할 무료배송 판매가가 mid다. 원문 경쟁상품 배송비를 다시 더하지 않는다.
    same: checked.same ? { ...checked.same, price: mid, shippingFee: 0 } : null,
    predicted: checked.predicted ? { ...checked.predicted, price: mid, shipped: null } : null,
    sellPrice: mid,
  });
  if (checked.notes.length) decision.reason += ` · ${checked.notes.join(" · ")}`;
  decision.assumptions = [...(decision.assumptions ?? []), "초안에 입력된 무료배송 판매가 기준이며, 해당 가격의 실제 판매 실적을 뜻하지 않습니다"];
  return decision;
}

/**
 * 상세 결과에서 초안을 만든다 — **가격 규칙은 대표님 지침 그대로**다(2026-09-03).
 *
 *   "그 제품 호출해서 동일상품 있으면 그거로 가고, 아니면 그냥 적당하게 마진 붙혀서 올리는 방식.
 *    이 상품이 1000원인데 시장에서 비슷한 상품군이 2000원에 팔린다? 1900~2100원 사이로 잡고 판다."
 *
 * 🔴 동일 상품이 있으면 **그 가격에 맞춘다**(경쟁 상대가 그 값이므로). 없으면 밴드 중앙값 ±5%.
 *    둘 다 없으면 하한만으로 내되 근거를 "floor"로 적어 약한 근거임을 남긴다.
 */
export function draftFrom(
  detail: ProductDetail,
  /**
   * 이 상품을 찾은 키워드.
   * 🔴 ProductDetail 이 안 갖고 있어서 **밖에서 받는다.** 예전에는 제목을 여기 넣었는데,
   *    그러면 검수가 키워드 표본을 다시 못 찾고(readMarketItems 가 0건) 시장 재검색의
   *    앵커도 틀린다 — 초안이 "키워드 표본으로 낸 값"이라고 적어 놓고 그 표본을
   *    되찾을 수 없는 상태였다(실측 2026-09-03).
   */
  keyword: string,
  now: () => Date = () => new Date(),
  /** 그 키워드의 추천 사유 카드(호출부가 readKeywordReasons 로 읽어 넘긴다). 생략하면 evidence 에 싣지 않는다 */
  keywordReasons?: KeywordReason[],
): ProductDraft | null {
  const supply = detail.supply;
  // 살 곳이 없으면 초안이 성립하지 않는다.
  if (!supply || supply.price <= 0) return null;

  /**
   * 🔴 매입처는 **실제로 조회한 그 상품**이다. supplyComparison 의 최선이 더 싸더라도
   *    초안의 매입처로 확정하지 않는다 — 해외 후보는 **키워드로 찾은 것**이라
   *    그게 같은 물건인지 확인되지 않았기 때문이다(실측 2026-09-03: 국내 도매 상품의
   *    초안이 "알리바바 13,606원에 사서 32,700원에 판다"로 나왔는데, 그 알리바바 상품이
   *    이 상품이라는 근거가 없었다). 더 싼 후보는 alternatives 에 제안으로만 남긴다.
   */
  const source = detail.origin === "supply" ? "도매매" : "도매꾹";
  const borne = supply.shipBearer === "S" ? 0 : (supply.shipFee ?? 0);
  const cost = supply.price + borne;
  const best = detail.supplyComparison?.best;

  const at = now().toISOString();
  // 🔴 근거의 이름이 실제로 무엇을 봤는지와 일치해야 한다. band 와 pool 을 한 이름으로
  //    묶으면 검수도 사람도 "이 값이 얼마나 믿을 만한가"를 구별할 수 없다.
  //    판매가 규칙(2026-09-24): 동일상품 → confirmed · 같은 종류 상품군 예측 → band · 판매가 미상(최소마진가 임시 기입) → floor.
  //    키워드 전체 표본(pool)은 더 이상 판매가 근거로 만들지 않는다(옛 초안 표기용으로만 남는다).
  // 🔴 근거는 판정(saleDecision, lib/margin.ts judgeSale)을 그대로 따른다 — 판매 흔적 없는 동일상품가(리뷰 0 등록가)를
  //    확정가(confirmed)로 쓰지 않는다(2026-09-26). 그때는 판매 흔적 있는 같은 종류 예측(band)이거나, 그것도 없으면
  //    짝 없는 판매가 미상과 같이 최소마진가 임시 기입(floor — lib/productResolve.ts suggested saleBasis unknown · 판정 판단 보류)이다.
  const decided = detail.saleDecision.basis;
  const basis: PriceBasis = decided === "same" ? "confirmed" : decided === "predicted" ? "band" : "floor";

  // 무료배송 판매가 = 경쟁 오퍼 상품가 + 확인된 배송비. 원문 상품가는 evidence에 따로 보관한다.
  const price = detail.sale && decided === "same"
    ? {
        low: detail.saleDecision.price!,
        mid: detail.saleDecision.price!,
        high: detail.saleDecision.price!,
        floor: detail.margin?.breakEven ?? Math.round(cost * 1.2),
      }
    : detail.suggested
      ? {
          low: detail.suggested.low,
          mid: detail.suggested.price,
          high: detail.suggested.high,
          floor: detail.suggested.floor,
        }
      : null;
  if (!price || !Number.isFinite(price.mid) || price.mid <= 0) return null;

  return {
    id: `${detail.id}@${at.slice(0, 10)}`,
    keyword,
    title: detail.title,
    supplySource: source,
    supplyNo: supply.no,
    supplyUrl: supply.url,
    supplyCost: Math.round(cost),
    priceBasis: basis,
    price,
    // 마진율도 초안 판매가와 같은 근거에서 — 판매 흔적 없는 동일상품가로 낸 마진(detail.margin)을 예측 초안에 싣지 않는다
    marginRate: decided === "same" ? (detail.margin?.rate ?? null) : (detail.suggested?.marginRate ?? null),
    evidence: {
      sourceTitle: detail.title,
      matched: detail.sale
        ? {
            title: detail.sale.title,
            price: detail.sale.price,
            url: detail.sale.url,
            basis: detail.sale.basis,
            priceEvidence: detail.sale.priceEvidence,
            reviewCount: detail.sale.reviewCount,
            mall: detail.sale.mall,
            shippingFee: detail.sale.shippingFee,
            linkKind: detail.sale.linkKind,
          }
        : null,
      band: detail.band
        ? {
            low: detail.band.low,
            median: detail.band.median,
            high: detail.band.high,
            // 🔴 통계에 쓴 전체 표본 수(samples 는 화면용 상위 8건이라 더 작다)
            sampleN: detail.band.sampleN ?? detail.band.samples.length,
            soldSamples: detail.band.soldSamples,
            samples: (detail.band.allSamples ?? detail.band.samples).map((s) => ({
              title: s.title,
              price: s.price,
              mall: s.mall ?? null,
              shippingFee: s.shippingFee ?? null,
              url: s.link,
              linkKind: s.linkKind ?? null,
              reviewCount: s.reviewCount ?? null,
            })),
          }
        : null,
      competition: detail.competition
        ? { sellerCount: detail.competition.sellerCount, coupangLowest: detail.competition.coupangLowest }
        : null,
      // 🔴 더 싼 곳이 있다는 **제안**이지 확정된 매입처가 아니다.
      //    해외 후보는 같은 물건인지 확인되지 않았으므로 사람이 원문을 열어 봐야 한다.
      alternatives: (detail.supplyComparison?.options ?? [])
        .filter((o) => o.landedCost < cost)
        .slice(0, 5)
        .map((o) => ({ source: o.source, landedCost: o.landedCost, url: o.url, moq: o.moq })),
      quality: best ? { rating: best.rating, reviewCount: best.reviewCount } : null,
      // 🔴 별점·리뷰가 **둘 다 없으면** 담지 않는다. 빈 껍데기를 담으면 검수가
      //    "품질 확인함"으로 오해한다 — 없는 것은 없다고 남긴다.
      marketQuality:
        detail.sale && (detail.sale.rating != null || detail.sale.reviewCount != null)
          ? { rating: detail.sale.rating, reviewCount: detail.sale.reviewCount }
          : null,
      collectedAt: at,
      cost: { unit: supply.price, shipBorne: borne, shipFee: supply.shipFee ?? 0, shipBearer: supply.shipBearer ?? "" },
      judgement: {
        basis: detail.saleDecision.basis,
        judgement: detail.saleDecision.judgement,
        reason: detail.saleDecision.reason,
        minMarginPrice: detail.saleDecision.minMarginPrice,
      },
      resaleMinimum: detail.operations?.resaleMinimum ?? null,
      ...(keywordReasons ? { keywordReasons } : {}),
      ...(detail.listing?.supplier ? { supplier: detail.listing.supplier } : {}),
    },
    sections: null,
    status: "draft",
    reviewNotes: null,
    createdAt: at,
    updatedAt: at,
    reviewedAt: null,
  };
}

/**
 * 해외 초안(CP-28 2단계) — 운영자가 붙인 **국내 동일상품**과 고른 방식(사입·구매대행)으로 초안을 만든다. 순수 함수(시험 대상).
 * 가격 규칙은 국내와 같다: 판매 흔적 있는 동일상품이 있으면 추천 판매가(lib/pricing.ts recommendPrice — 해외 최소마진·카테고리 수수료)를
 * 초안 가격으로(confirmed), 없거나 추천가를 못 만들면 최소마진가를 임시로 적고 floor — 사람이 판매가를 직접 정해야 등록된다(app/api/v2/_lib/register.ts priceNeedsHuman).
 * @param source  해외 매입 원문(lib/overseasDraft.ts overseasDraftSource — 환율·원가 분해·법무 경로 포함)
 * @param judged  그 방식의 판정·추천가(lib/overseasOpportunity.ts OverseasModeAssessment)
 */
export function draftFromOverseas(
  source: OverseasDraftSource,
  keyword: string,
  judged: {
    judge: { basis: "same" | "predicted" | "unknown"; judgement: "추천" | "비추천" | "판단 보류"; reason: string; minMarginPrice: number | null };
    pricing: PriceRecommendation | null;
  },
  now: () => Date = () => new Date(),
): ProductDraft | null {
  const perSale = Math.round(source.cost.perSaleKrw);
  if (!(perSale > 0)) return null;
  const at = now().toISOString();
  const sale = judged.pricing?.salePrice ?? null;
  const basis: PriceBasis = judged.judge.basis === "same" && sale != null ? "confirmed" : "floor";
  const floorPrice = judged.pricing?.minViablePrice ?? judged.judge.minMarginPrice;
  const price =
    basis === "confirmed"
      ? { low: judged.pricing!.range?.low ?? sale!, mid: sale!, high: judged.pricing!.range?.high ?? sale!, floor: floorPrice ?? sale! }
      : floorPrice != null && floorPrice > 0
        ? { low: floorPrice, mid: floorPrice, high: floorPrice, floor: floorPrice }
        : null;
  if (!price) return null;
  const same = source.same;
  let mall: string | null = null;
  try {
    mall = new URL(same.url).hostname.replace(/^www\./, "");
  } catch {
    mall = null;
  }
  const code = source.mode === "overseas_proxy" ? "p" : "s";
  return {
    // 국내 초안 id("{도매 상품 id}@날짜")와 겹치지 않게 접두를 둔다 — 같은 상품도 방식이 다르면 다른 초안
    id: `ovs-${code}-${source.platform}-${source.itemId}@${at.slice(0, 10)}`,
    keyword,
    title: source.title,
    supplySource: source.platformLabel,
    supplyNo: source.itemId,
    supplyUrl: source.url ?? "",
    supplyCost: perSale + Math.round(source.cost.shipBorneKrw),
    priceBasis: basis,
    price,
    marginRate: basis === "confirmed" ? (judged.pricing?.expected?.marginRate ?? null) : null,
    evidence: {
      sourceTitle: source.title,
      matched: {
        title: same.title ?? mall ?? same.url,
        price: same.price,
        url: same.url,
        // 운영자가 같은 물건이라고 확인한 링크다 — 상품명·사진 자동 대조가 아니다(판정은 judgeDraftSale 이 방식 열로 가른다)
        basis: "title",
        priceEvidence: priceEvidenceOf(same.reviewCount),
        reviewCount: same.reviewCount,
        mall,
        shippingFee: same.shippingFee,
        linkKind: "product",
      },
      band: null,
      competition: null,
      alternatives: [],
      quality: null,
      marketQuality: same.reviewCount != null ? { rating: null, reviewCount: same.reviewCount } : null,
      collectedAt: at,
      cost: { unit: perSale, shipBorne: Math.round(source.cost.shipBorneKrw), shipFee: Math.round(source.cost.shipBorneKrw), shipBearer: "P" },
      judgement: { basis: judged.judge.basis, judgement: judged.judge.judgement, reason: judged.judge.reason, minMarginPrice: judged.judge.minMarginPrice },
      resaleMinimum: null,
      supplier: null,
      ...(judged.pricing ? { pricing: judged.pricing } : {}),
    },
    sections: null,
    status: "draft",
    reviewNotes: null,
    createdAt: at,
    updatedAt: at,
    reviewedAt: null,
    sourcingMode: source.mode,
    overseas: source,
  };
}

interface Row {
  id: string;
  keyword: string;
  title: string;
  supply_source: string;
  supply_no: string;
  supply_url: string;
  supply_cost: number;
  price_basis: string;
  price_low: number;
  price_mid: number;
  price_high: number;
  price_floor: number;
  margin_rate: number | null;
  evidence_json: string;
  sections_json: string | null;
  status: string;
  review_notes: string | null;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
  /** 옛 DB(열 가산 전)·읽기 전용 연결에서는 없을 수 있다 — SELECT * 로 읽고 없으면 null */
  registration_json?: string | null;
  /** 2026-10-10 가산(CP-28) — 옛 DB·읽기 전용 연결에서는 없을 수 있다 */
  sourcing_mode?: string | null;
  overseas_json?: string | null;
}

/** 저장된 해외 매입 원문 — 깨졌거나 모양이 틀리면 null(등록 게이트가 "해외 매입 원문 없음"으로 막는다) */
function overseasOf(raw: string | null | undefined): OverseasDraftSource | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as OverseasDraftSource;
    return o && typeof o === "object" && typeof o.itemId === "string" && typeof o.platform === "string" && o.cost && o.inputs ? o : null;
  } catch {
    return null;
  }
}

function modeOf(raw: string | null | undefined): SourcingMode {
  return raw === "overseas_stock" || raw === "overseas_proxy" ? raw : "domestic";
}

/** 저장된 등록 입력 — 깨졌거나 모양이 틀리면 null(등록 화면이 다시 미리 채운다) */
function registrationOf(raw: string | null | undefined): DraftRegistration | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const r = parseRegistration(parsed, typeof parsed.updatedAt === "string" ? parsed.updatedAt : undefined);
    return r.ok ? r.value : null;
  } catch {
    return null;
  }
}

function toDraft(row: Row): ProductDraft {
  return {
    id: row.id,
    keyword: row.keyword,
    title: row.title,
    supplySource: row.supply_source,
    supplyNo: row.supply_no,
    // 국내 매입처는 시장별 원문 주소를 번호로 다시 만든다 — 2026-09-25 전 초안은 도매매 상품도 도매꾹 주소(사입가 화면)로 저장됐다
    supplyUrl:
      row.supply_source === "도매꾹" || row.supply_source === "도매매"
        ? supplyPageUrl(row.supply_no, row.supply_source === "도매꾹" ? "dome" : "supply")
        : row.supply_url,
    supplyCost: row.supply_cost,
    priceBasis: row.price_basis as PriceBasis,
    price: { low: row.price_low, mid: row.price_mid, high: row.price_high, floor: row.price_floor },
    marginRate: row.margin_rate,
    evidence: JSON.parse(row.evidence_json) as DraftEvidence,
    sections: row.sections_json ? (JSON.parse(row.sections_json) as DraftSection[]) : null,
    status: row.status as DraftStatus,
    reviewNotes: row.review_notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at,
    registration: registrationOf(row.registration_json),
    sourcingMode: modeOf(row.sourcing_mode),
    overseas: overseasOf(row.overseas_json),
  };
}

/**
 * 쿠팡 등록 입력을 저장한다 — 호출부가 ensureSourcingSchema 를 먼저 부른다(열이 없으면 여기서 던진다).
 * 🔴 updated_at 은 건드리지 않는다: 검수 목록의 "최근 처리순"이 등록 입력 자동 저장으로 흔들리지 않게(등록 입력 자체의 시각은 registration.updatedAt).
 */
export function saveRegistration(db: DatabaseSync, id: string, registration: DraftRegistration): void {
  db.prepare("UPDATE product_draft SET registration_json=? WHERE id=? AND status NOT IN ('trashed','listed')").run(JSON.stringify(registration), id);
}

/**
 * 등록 입력 저장 — 지금 저장값의 updatedAt 이 expected 일 때만(낙관적 동시성 · 저장값이 없으면 expected null).
 * 🔴 읽고 쓰는 사이에 다른 쪽(자동 채우기·다른 창)이 저장했으면 0행 — 호출자가 409 로 알린다. 한 문장이라 사이에 끼어들 틈이 없다.
 */
export function saveRegistrationIf(db: DatabaseSync, id: string, registration: DraftRegistration, expected: string | null): boolean {
  const r = db
    .prepare(
      "UPDATE product_draft SET registration_json=? WHERE id=? AND status NOT IN ('trashed','listed') AND COALESCE(json_extract(registration_json, '$.updatedAt'), '') = ?",
    )
    .run(JSON.stringify(registration), id, expected ?? "");
  return Number(r.changes) > 0;
}

/**
 * 초안을 저장한다.
 *
 * 🔴 이미 있으면 **사람이 손댄 것을 덮지 않는다.** 같은 상품을 다시 뽑았다고
 *    승인해 둔 초안이 draft 로 되돌아가면 승인이 무의미해진다.
 *    되살릴지는 사람이 정한다(status 를 draft 로 되돌리면 다음 저장이 갱신한다).
 */
export function saveDraft(db: DatabaseSync, draft: ProductDraft): { saved: boolean; reason: string | null } {
  const existing = db.prepare("SELECT status FROM product_draft WHERE id=?").get(draft.id) as
    | { status: string }
    | undefined;
  if (existing && existing.status !== "draft") {
    return { saved: false, reason: `이미 ${existing.status} 상태입니다 — 사람이 손댄 초안을 덮지 않습니다` };
  }
  db.prepare(
    `INSERT INTO product_draft(
       id, keyword, title, supply_source, supply_no, supply_url, supply_cost,
       price_basis, price_low, price_mid, price_high, price_floor, margin_rate,
       evidence_json, sections_json, status, review_notes, created_at, updated_at, reviewed_at
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       supply_source=excluded.supply_source, supply_no=excluded.supply_no, supply_url=excluded.supply_url,
       supply_cost=excluded.supply_cost, price_basis=excluded.price_basis,
       price_low=excluded.price_low, price_mid=excluded.price_mid, price_high=excluded.price_high,
       price_floor=excluded.price_floor, margin_rate=excluded.margin_rate,
       evidence_json=excluded.evidence_json, updated_at=excluded.updated_at`,
  ).run(
    draft.id, draft.keyword, draft.title, draft.supplySource, draft.supplyNo, draft.supplyUrl, draft.supplyCost,
    draft.priceBasis, draft.price.low, draft.price.mid, draft.price.high, draft.price.floor, draft.marginRate,
    JSON.stringify(draft.evidence), draft.sections ? JSON.stringify(draft.sections) : null,
    draft.status, draft.reviewNotes, draft.createdAt, draft.updatedAt, draft.reviewedAt,
  );
  // 해외 초안만 방식·원문 열을 쓴다 — 국내 저장은 열 가산 전 DB 에서도 그대로 돈다(호출부가 ensureSourcingSchema 를 먼저 부른다)
  const mode = draftModeOf(draft);
  if (mode !== "domestic") {
    db.prepare("UPDATE product_draft SET sourcing_mode=?, overseas_json=? WHERE id=?").run(mode, draft.overseas ? JSON.stringify(draft.overseas) : null, draft.id);
  }
  return { saved: true, reason: null };
}

export function readDraft(db: DatabaseSync, id: string): ProductDraft | null {
  const row = db.prepare("SELECT * FROM product_draft WHERE id=?").get(id) as Row | undefined;
  return row ? toDraft(row) : null;
}

/** 상태별 목록. 검수 자동화가 status='draft' 를 이걸로 집는다. */
export function listDrafts(db: DatabaseSync, status?: DraftStatus, limit = 50): ProductDraft[] {
  const rows = status
    ? (db
        .prepare("SELECT * FROM product_draft WHERE status=? ORDER BY updated_at DESC LIMIT ?")
        .all(status, limit) as unknown as Row[])
    : (db.prepare("SELECT * FROM product_draft WHERE status <> 'trashed' ORDER BY updated_at DESC LIMIT ?").all(limit) as unknown as Row[]);
  return rows.map(toDraft);
}

/**
 * 검수 큐(S7) 목록 — 상태 하나 + 검색어(상품명·키워드·초안 id·상품번호 부분일치). 최근 처리순.
 * 🔴 limit 을 넘으면 total 로 알린다(목록이 잘렸다는 사실을 숨기지 않는다).
 */
export function searchDrafts(
  db: DatabaseSync,
  opts: { status: DraftStatus; q?: string | null; limit?: number },
): { drafts: ProductDraft[]; total: number } {
  const limit = Math.min(1000, Math.max(1, opts.limit ?? 500));
  const q = opts.q?.trim() ?? "";
  const where = q
    ? "status=? AND (instr(title, ?) > 0 OR instr(keyword, ?) > 0 OR instr(id, ?) > 0 OR instr(supply_no, ?) > 0)"
    : "status=?";
  const args = q ? [opts.status, q, q, q, q] : [opts.status];
  const total = (db.prepare(`SELECT COUNT(*) n FROM product_draft WHERE ${where}`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(`SELECT * FROM product_draft WHERE ${where} ORDER BY updated_at DESC, id LIMIT ?`)
    .all(...args, limit) as unknown as Row[];
  return { drafts: rows.map(toDraft), total };
}

/** 상태별 건수 — 없는 상태는 0 */
export function draftCounts(db: DatabaseSync): Record<DraftStatus, number> {
  const out: Record<DraftStatus, number> = { draft: 0, ai_reviewed: 0, ready: 0, held: 0, approved: 0, listed: 0, dropped: 0, trashed: 0 };
  for (const row of db.prepare("SELECT status, COUNT(*) n FROM product_draft GROUP BY status").all() as { status: string; n: number }[]) {
    if (row.status in out) out[row.status as DraftStatus] = row.n;
  }
  return out;
}

/** 같은 상태 목록(최근 처리순)에서 이 초안의 앞·뒤 — 검수 화면의 이전/다음(J/K) */
export function draftNeighbors(
  db: DatabaseSync,
  id: string,
  status: DraftStatus,
): { prev: string | null; next: string | null; index: number; total: number } {
  const ids = (db.prepare("SELECT id FROM product_draft WHERE status=? ORDER BY updated_at DESC, id").all(status) as { id: string }[]).map((r) => r.id);
  const at = ids.indexOf(id);
  if (at < 0) return { prev: null, next: null, index: -1, total: ids.length };
  return { prev: ids[at - 1] ?? null, next: ids[at + 1] ?? null, index: at, total: ids.length };
}

/**
 * 상품 등록 화면에 보여 줄 자동 생성 초안.
 *
 * 등록이 끝난 listed 와 사람이 접은 dropped 는 기본 등록 목록에서 제외한다.
 * 검수 전(draft)도 숨기지 않는다 — 자동으로 상세페이지를 만들었는데 목록에 안 보이면
 * 사용자는 저장이 안 된 것으로 오해한다. 상태를 그대로 보여주고 승인 여부는 등록 게이트가 판단한다.
 */
export function listRegistrationDrafts(db: DatabaseSync, limit = 100): ProductDraft[] {
  const rows = db
    .prepare(
      "SELECT * FROM product_draft WHERE status IN ('draft','ai_reviewed','ready','held','approved') ORDER BY updated_at DESC LIMIT ?",
    )
    .all(limit) as unknown as Row[];
  return rows.map(toDraft);
}

/** 상세페이지 조각을 갈아 끼운다. 조각 단위라 전부 다시 만들 필요가 없다. */
export function saveSections(db: DatabaseSync, id: string, sections: DraftSection[], now = new Date()): void {
  db.prepare("UPDATE product_draft SET sections_json=?, updated_at=? WHERE id=? AND status <> 'trashed'").run(
    JSON.stringify(sections),
    now.toISOString(),
    id,
  );
}

/** 검수 결과를 남긴다. 사유 없이 상태만 바꾸지 않는다 — 왜 그렇게 판정했는지가 남아야 다음에 쓴다. */
export function recordReview(
  db: DatabaseSync,
  id: string,
  status: DraftStatus,
  notes: string,
  now = new Date(),
): void {
  const current = readDraft(db, id);
  if (current?.status === "trashed" && status !== "listed") throw new Error("휴지통의 초안입니다 — 먼저 복원하십시오");
  db.prepare("UPDATE product_draft SET status=?, review_notes=?, reviewed_at=?, updated_at=? WHERE id=?").run(
    status,
    notes,
    now.toISOString(),
    now.toISOString(),
    id,
  );
}

/** 같은 Node 프로세스의 등록과 편집·휴지통 이동을 겹치지 않게 한다. */
const REGISTRATION_KEY = Symbol.for("kaibra.draftRegistrations");
function registrations(): Set<string> {
  const state = globalThis as typeof globalThis & { [REGISTRATION_KEY]?: Set<string> };
  return state[REGISTRATION_KEY] ??= new Set<string>();
}
export const draftRegistrationPending = (id: string): boolean => registrations().has(id);
export function beginDraftRegistration(id: string): boolean {
  if (draftRegistrationPending(id)) return false;
  registrations().add(id);
  return true;
}
export const endDraftRegistration = (id: string): void => { registrations().delete(id); };

export type DraftTrashResult = { ok: true; status: DraftStatus } | { ok: false; reason: string; code: 404 | 409 };

/** 행은 지우지 않는다. listed 및 진행 중 등록은 보존하고 승인 상태로 복원하지 않는다. */
export function changeDraftTrash(db: DatabaseSync, id: string, restore: boolean, by: string | null, now = new Date()): DraftTrashResult {
  const draft = readDraft(db, id);
  if (!draft) return { ok: false, reason: `초안을 찾지 못했습니다 — ${id}`, code: 404 };
  if (draftRegistrationPending(id)) return { ok: false, reason: "쿠팡 등록이 진행 중입니다 — 결과를 기다리십시오", code: 409 };
  if (draft.status === "listed") return { ok: false, reason: "쿠팡 등록 이력은 휴지통으로 옮기지 않습니다", code: 409 };
  if (restore && draft.status !== "trashed") return { ok: false, reason: "휴지통의 초안만 복원합니다", code: 409 };
  if (!restore && draft.status === "trashed") return { ok: true, status: "trashed" };
  const status: DraftStatus = restore ? (draft.reviewedAt ? "ai_reviewed" : "draft") : "trashed";
  const stamp = now.toISOString();
  const line = `${restore ? "↩ 휴지통에서 복원 — 다시 승인 필요" : "⛔ 휴지통으로 이동"} (${stamp}${by ? ` · ${by}` : ""})`;
  const changed = db.prepare("UPDATE product_draft SET status=?, review_notes=?, updated_at=? WHERE id=? AND status=?").run(
    status, [draft.reviewNotes, line].filter(Boolean).join("\n"), stamp, id, draft.status,
  );
  if (changed.changes !== 1) return { ok: false, reason: "다른 작업에서 초안 상태가 바뀌었습니다 — 다시 불러오십시오", code: 409 };
  return { ok: true, status };
}
