/**
 * "시장 근거" 패널 — 등록 화면(#33 RegisterPrepare.marketEvidence) · SKU 상세(#18 SkuDetail.marketEvidence + #18c SkuCompareRes.supply) ·
 * 초안 검수(#29 DraftDetail.marketEvidence)가 같은 모양을 싣고 같은 컴포넌트(ui/src/lib/market/MarketEvidence.svelte)가 그린다.
 * 서버 조립 = app/api/v2/_lib/marketEvidence.ts 한 곳(순수 함수 · 시험 대상). 화면은 루트 lib 를 읽지 않는다 — 링크·배송 규칙 문장까지 서버가 만든다.
 *
 * 🔴 모름과 기록 없음을 가른다: null = 공급자가 안 줬다(모름) · unrecorded 에 든 칸 = 옛 초안·옛 대조라 그 칸을 저장하지 않았다(기록 없음).
 *    0 으로 메우지 않는다 — 배송비 0 은 "무료"라는 주장이다.
 */
import type { SaleBasisKind, SaleJudgement } from "./skus";

/** product = 판매몰의 그 상품 페이지("상품 열기") · search = 네이버에서 상품명으로 찾기(상품 페이지 아님) */
export type MarketLinkKind = "product" | "search";

/** 판매 흔적 — 리뷰 1건 이상 sold · 리뷰 0건 listed(올라와 있을 뿐) · 리뷰 수를 못 받음 unknown */
export type SoldSignal = "sold" | "listed" | "unknown";

/** 국내 판매처 표 한 줄 */
export interface MarketSellerRow {
  /** same = 같은 상품으로 확인된 짝(맨 위) · sample = 같은 종류 표본 */
  role: "same" | "sample";
  title: string;
  /** 상품가(배송비 제외) */
  price: number;
  /** 판매몰. null = 모름 */
  mall: string | null;
  /** 배송비. 0 = 무료 · null = 모름 */
  shippingFee: number | null;
  /** 합계 = 상품가 + 배송비. 배송비를 모르면 null */
  total: number | null;
  /** 리뷰 수. null = 모름 */
  reviewCount: number | null;
  sold: SoldSignal;
  /** 광고·중계 주소가 아닌 링크(lib/marketLinks.ts). 상품명도 없으면 null */
  link: { url: string; linkKind: MarketLinkKind } | null;
  /** 판매가 판정(judgeSale)에 쓴 행 — 동일상품이면 짝, 판매가 예측이면 표본 */
  usedForPrice: boolean;
  /** 옛 기록이라 저장하지 않은 칸 — 화면은 "기록 없음"(모름과 다르다) */
  unrecorded: ("mall" | "shippingFee" | "reviewCount")[];
}

/** 판매가 근거 한 줄 — lib/margin.ts judgeSale 결과 + 시장 가격대 */
export interface MarketSaleLine {
  basis: SaleBasisKind;
  basisLabel: string;
  judgement: SaleJudgement;
  /** 판정 사유(판매 흔적 사유 포함) */
  reason: string;
  /** 판매가 근거 가격(동일상품가·예측가). 미상이면 null */
  price: number | null;
  /** 내 판매가(초안 권장가 · SKU 판매 근거가). 모르면 null — 등록 화면은 입력 판매가로 바꿔 본다 */
  myPrice: number | null;
  /** 시장 가격대(상품가) — 표본 통계가 있으면 그것(전체 표본), 없으면 표의 가격. 가격이 하나도 없으면 null */
  range: { low: number; high: number; n: number; label: string } | null;
  /**
   * 판매 흔적을 몰라(옛 대조·옛 초안·다나와) 판매가 근거가 막힌 경우의 안내. 없으면 null.
   * action = 다시 대조하면 풀릴 수 있다(SKU 화면 [시장가 대조] · 초안 화면 SKU 상세 링크를 보인다). false 면 안내만(다시 대조해도 같다).
   */
  rematch: { text: string; action: boolean } | null;
}

/** 해외 최저가 한 줄 */
export interface MarketOverseasRow {
  /** 1688 · 알리익스프레스 · 테무 … */
  platform: string;
  /** 상품명(초안 후보는 이름을 저장하지 않았다 — null) */
  title: string | null;
  /** 수입원가(원). 모르면 null + priceNote */
  landedCost: number | null;
  /** 가격 주석(국제배송 미표기 = 하한 · 원가를 못 낸 사유) */
  priceNote: string | null;
  /** 최소 주문 수량 표기. null = 모름 */
  moq: string | null;
  /** false = 옛 초안이라 최소 주문 수량을 저장하지 않았다(기록 없음) */
  moqRecorded: boolean;
  url: string | null;
}

export interface MarketOverseas {
  /** draft = 초안을 만들 때 모은 후보 · crosscheck = SKU 화면 [해외 교차 확인] 결과 */
  origin: "draft" | "crosscheck";
  /** 수입원가 싼 순(모르는 값은 뒤) */
  rows: MarketOverseasRow[];
  /** 거른 수·빈 이유 문장. 없으면 null */
  note: string | null;
}

/** 한 시장(위탁 도매매 · 사입 도매꾹) 칸 — lib/supplyCompare.ts SupplySide 를 화면 말로 */
export interface MarketSupplySide {
  market: "supply" | "dome";
  label: "위탁(도매매)" | "사입(도매꾹)";
  /** 매입처 상품 원문 주소(시장별) — 못 사도 확인용으로 늘 싣는다 */
  url: string;
  /** 지금 보는 SKU · 초안의 매입 시장 */
  current: boolean;
  available: boolean;
  /** available=false 인 이유(조회 실패 원문 포함) */
  reason: string | null;
  /** 개당 공급가(최소 주문 수량 구간가). 모르면 null */
  unitPrice: number | null;
  /** 최소 주문 수량. 조회 실패면 null */
  moq: number | null;
  tiers: { qty: number; price: number }[];
  /** 배송 규칙 — text 는 "20개까지 3,000원 …" 식 사람 말, unknown 이면 계산 불가 사유 · raw 는 도매꾹 원문. 조회 실패면 null */
  shipping: { text: string; unknown: string | null; raw: string } | null;
  /** 이 시장 최소마진율(위탁 10% · 사입 15%) */
  minMarginRate: number;
  /**
   * 손익분기(1개 · 수수료 상한 · 반품배송비 미포함). 1개 원가 = 위탁: 공급가 + 공급사 배송비(선결제일 때만) ·
   * 사입: 묶음 원가표 1개 행과 같은 값(공급가 + 입고 배송비 몫 + 출고 택배비). 원가나 사입 배송 규칙을 모르면 null
   */
  breakEven: number | null;
  /** 사입 초기 발주금 = 개당가 × 최소 주문 수량. 위탁·원가 모름이면 null */
  initialCapital: number | null;
  /** 같은 판매가(SKU 판매 근거가)에 비춘 개당 마진 — 판매가를 모르거나 등록 화면이면 null */
  atSale: { price: number; marginUnit: number; marginRate: number; pass: boolean } | null;
}

/** 묶음 원가표 한 줄 — lib/supplyCompare.ts BundleRow + 시장가 비교 */
export interface MarketBundleRow {
  units: number;
  buyQty: number;
  goodsCost: number | null;
  shipping: number | null;
  totalCost: number | null;
  perUnit: number | null;
  minMarginPrice: number | null;
  /** 계산 근거 또는 계산 불가 사유 */
  note: string;
  /** 시장가 × 묶음 개수. 시장 개당가를 모르면 null */
  marketPrice: number | null;
  /** 최소마진가 ≤ 시장가 × N 이면 true(추천) · 비교 불가면 null */
  recommended: boolean | null;
  /** 시장가 대비 문장("시장 11,400원보다 1,200원 쌈" · 비교 불가 사유) */
  vsMarket: string;
  /** [이 묶음으로 수량 설정] 판매가 — max(최소마진가, 시장가 × N) 10원 올림. 최소마진가나 시장 개당가를 모르면 null(최소마진가로 채우지 않는다) */
  suggestedPrice: number | null;
}

export interface MarketSupply {
  supply: MarketSupplySide;
  dome: MarketSupplySide;
  bundles: { supply: MarketBundleRow[]; dome: MarketBundleRow[] };
  /** 사입 출고 택배비(설정 화면 값) */
  outboundShippingFee: number;
  /**
   * 시장 개당가 = 판매가 판정의 판매가(동일상품가 · 판매가 예측가 — 판매가 근거를 둘로 나누지 않는다). n = 근거 건수 · label = 근거 한 줄.
   * 판매가 미상이면 null + marketUnitReason
   */
  marketUnit: { price: number; n: number; label: string } | null;
  marketUnitReason: string | null;
}

export interface MarketEvidence {
  sellers: MarketSellerRow[];
  /** 표가 비었거나 잘렸을 때 그 사실(예: "같은 종류 표본은 대조 때 상위 3건만 저장") */
  sellersNote: string | null;
  sale: MarketSaleLine;
  /** 해외 최저가 — SKU 화면은 [해외 교차 확인] 전이면 null */
  overseas: MarketOverseas | null;
  /** 두 시장 원문 주소 — 상세 조회 없이도 늘 있다 */
  supplyLinks: { supply: string; dome: string };
  /** 위탁·사입 두 칸 + 묶음 원가표 — 도매꾹 조회가 필요해 없을 수 있다(null + supplyNote) */
  supply: MarketSupply | null;
  /** supply 가 null 인 이유 */
  supplyNote: string | null;
}
