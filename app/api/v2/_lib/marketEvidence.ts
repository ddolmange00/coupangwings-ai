import type {
  MarketBundleRow,
  MarketEvidence,
  MarketOverseas,
  MarketSaleLine,
  MarketSellerRow,
  MarketSupply,
  MarketSupplySide,
} from "@/ui/src/lib/api/contract/market";
import type { KeywordProduct } from "../../../../lib/db.ts";
import type { SupplyDetail } from "../../../../lib/domeggook.ts";
import { calcMargin, priceEvidenceOf, type SaleDecision, type SaleInput } from "../../../../lib/margin.ts";
import { marketLink } from "../../../../lib/marketLinks.ts";
import type { DraftEvidence } from "../../../../lib/productDraft.ts";
import { supplyPageUrl } from "../../../../lib/sourcingLinks.ts";
import { minMarginRateFor } from "../../../../lib/sourcingPolicy.ts";
import { bundleTable, supplySides, type ShippingRule, type SupplySide, type SupplySideDetail } from "../../../../lib/supplyCompare.ts";
import { OVERSEAS_SOURCES, isOverseasProductUrl, type SupplySource } from "../../../../lib/supplyOptions.ts";
import { parseSamples, revalidateStoredProductEvidence, type RevalidatedStoredEvidence, type StoredSample } from "../../../../lib/storedProductEvidence.ts";

/**
 * "시장 근거" 패널 조립 — 등록 화면(#33) · SKU 상세(#18·#18c) · 초안 검수(#29)가 이 파일 하나로 같은 모양(contract/market.ts)을 만든다.
 * 순수 함수다(I/O 없음 — 도매꾹 상세·설정값은 라우트가 읽어 넘긴다).
 * 🔴 판매가 판정은 여기서 다시 내지 않는다 — 호출자가 lib/margin.ts judgeSale 결과(decision)를 넘기고, 여기서는 어느 행을 썼는지만 표시한다.
 * 🔴 모름(null)과 기록 없음(옛 초안·옛 대조에 그 칸이 없음 — unrecorded)을 가른다. 0 으로 메우지 않는다.
 */

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const ceil10 = (n: number) => Math.ceil(n / 10) * 10;

// ─────────────────────────────────────────────────────────────────────────
// 국내 판매처 표
// ─────────────────────────────────────────────────────────────────────────

/** 행 하나 — 선택 칸이 undefined 면 기록 없음(unrecorded), null 이면 모름 */
function sellerRow(
  role: MarketSellerRow["role"],
  x: { title: string; price: number; url?: string | null; mall?: string | null; shippingFee?: number | null; reviewCount?: number | null },
  usedForPrice: boolean,
): MarketSellerRow {
  const unrecorded: MarketSellerRow["unrecorded"] = [];
  if (x.mall === undefined) unrecorded.push("mall");
  if (x.shippingFee === undefined) unrecorded.push("shippingFee");
  if (x.reviewCount === undefined) unrecorded.push("reviewCount");
  const shippingFee = x.shippingFee != null && x.shippingFee >= 0 ? x.shippingFee : null;
  const reviewCount = x.reviewCount ?? null;
  return {
    role,
    title: x.title,
    price: x.price,
    mall: x.mall?.trim() ? x.mall.trim() : null,
    shippingFee,
    total: shippingFee === null ? null : x.price + shippingFee,
    reviewCount,
    sold: priceEvidenceOf(reviewCount),
    // 🔴 옛 행의 광고·중계 주소는 상품명 검색 주소로 바뀐다(lib/marketLinks.ts) — 막힌 링크를 내보내지 않는다
    link: marketLink(x.url, x.title),
    usedForPrice,
    unrecorded,
  };
}

/** 초안 근거(evidence.matched · band.samples) → 표. 짝이 맨 위, 그다음 같은 종류 표본 */
export function draftSellers(e: Pick<DraftEvidence, "matched" | "band">, basis: SaleDecision["basis"]): MarketSellerRow[] {
  const rows: MarketSellerRow[] = [];
  if (e.matched) rows.push(sellerRow("same", e.matched, basis === "same"));
  for (const s of e.band?.samples ?? []) rows.push(sellerRow("sample", s, basis === "predicted"));
  return rows;
}

/** SKU 저장 대조에서 쓰는 열(lib/db.ts productByNo) */
export type StoredMatch = Pick<
  KeywordProduct,
  | "market"
  | "name"
  | "cost"
  | "verdict"
  | "market_source"
  | "market_name"
  | "market_price"
  | "similarity"
  | "matched_date"
  | "market_link"
  | "market_mall"
  | "market_shipping_fee"
  | "market_review_count"
  | "predicted_price"
  | "predicted_n"
  | "predicted_samples"
  | "predicted_sold_n"
> & { keyword?: string };

export interface PickedMatches<T extends StoredMatch> {
  /** 같은 상품으로 확인된 가장 최근 대조(가격 있음) */
  same: T | null;
  /** 판매가 예측이 있는 가장 최근 대조 */
  predicted: T | null;
  /** 그 예측의 표본(JSON 해석) */
  samples: StoredSample[];
  /** 이 시장의 저장된 대조 수 */
  count: number;
  evidence: RevalidatedStoredEvidence;
}

/**
 * SKU 한 건의 저장 대조(새것 먼저)에서 판정 입력을 고른다 — SKU 상세(#18)·매입 방식 비교(#18c)가 같은 규칙.
 * 🔴 predicted_samples 가 깨졌으면 던진다(parseSamples) — 조용히 빈 표본으로 두지 않는다.
 */
export function pickSkuMatches<T extends StoredMatch>(rows: readonly T[], origin: "supply" | "dome"): PickedMatches<T> {
  const mine = rows.filter((m) => (m.market === "dome" ? "dome" : "supply") === origin);
  // 최신 실패 뒤의 오래된 성공을 다시 채택하지 않는다. 한 회차의 원제목·가격·표본을 함께 검증한다.
  const latest = mine[0] ?? null;
  const samples = parseSamples(latest?.predicted_samples ?? null);
  const evidence = revalidateStoredProductEvidence({
    sourceTitle: latest?.name ?? "", keyword: latest?.keyword, cost: latest?.cost ?? 0,
    same: latest?.verdict === "matched" && latest.market_price != null && latest.market_price > 0
      ? { title: latest.market_name ?? "", price: latest.market_price, label: `${latest.market_source ?? "시장"} ${latest.market_name ?? ""}`.trim(), reviewCount: latest.market_review_count, shippingFee: latest.market_shipping_fee } : null,
    band: latest && (latest.predicted_price != null || samples.length > 0) ? { sampleN: latest.predicted_n ?? null, samples } : null,
  });
  return { same: evidence.same ? latest : null, predicted: evidence.predicted ? latest : null, samples: evidence.samples, count: mine.length, evidence };
}

/**
 * 고른 대조 → judgeSale 의 same·predicted 입력(SKU 상세와 매입 방식 비교가 같은 판매가를 쓰게).
 * 문구는 SKU 목록(app/api/v2/_lib/skus.ts applyMatch)과 같은 모양 — 배송비 합계는 판매처 표가 따로 보인다.
 */
export function skuSaleInputs(p: PickedMatches<StoredMatch>): Pick<SaleInput, "same" | "predicted"> {
  return { same: p.evidence.same, predicted: p.evidence.predicted };
}

/** SKU 저장 대조 → 표. 짝의 판매처·배송비·리뷰 수는 NULL = 모름(옛 행도 모름 — 열은 있다) */
export function skuSellers(p: PickedMatches<StoredMatch>, basis: SaleDecision["basis"]): MarketSellerRow[] {
  const rows: MarketSellerRow[] = [];
  const s = p.same;
  if (s) {
    rows.push(
      sellerRow(
        "same",
        {
          title: s.market_name ?? `${s.market_source ?? "시장"} 상품(이름 없음)`,
          price: s.market_price ?? 0,
          url: s.market_link ?? null,
          mall: s.market_mall ?? null,
          shippingFee: s.market_shipping_fee ?? null,
          reviewCount: s.market_review_count ?? null,
        },
        basis === "same",
      ),
    );
  }
  for (const x of p.samples) rows.push(sellerRow("sample", x, basis === "predicted"));
  return rows;
}

// ─────────────────────────────────────────────────────────────────────────
// 판매가 근거 한 줄
// ─────────────────────────────────────────────────────────────────────────

/**
 * 시장 가격대 — 표본 통계(초안 band: 전체 표본의 최저·최고)가 있으면 그것에 짝 가격을 더하고, 없으면 표의 가격.
 * 가격이 하나도 없으면 null.
 */
function rangeOf(sellers: readonly MarketSellerRow[], band: { low: number; high: number; sampleN: number } | null): MarketSaleLine["range"] {
  const same = sellers.find((r) => r.role === "same") ?? null;
  if (band) {
    const prices = [band.low, band.high, ...(same ? [same.price] : [])];
    return {
      low: Math.min(...prices),
      high: Math.max(...prices),
      n: band.sampleN + (same ? 1 : 0),
      label: `${same ? "같은 상품 1건 + " : ""}같은 종류 표본 ${band.sampleN}건`,
    };
  }
  if (!sellers.length) return null;
  const prices = sellers.map((r) => r.price);
  return { low: Math.min(...prices), high: Math.max(...prices), n: sellers.length, label: `아래 표 ${sellers.length}건` };
}

/** 판매 흔적 안내를 낼 화면 — SKU 상세는 짝의 대조 출처(product_match.market_source)로 경우를 가른다 */
export type RematchWhere = { kind: "sku"; sameSource: string | null } | { kind: "draft" };

/**
 * 판매 흔적을 몰라 판매가 근거가 막혔나 — 짝의 리뷰 수를 모르거나(옛 대조·다나와), 짝이 등록가뿐인데 예측 표본의 판매 흔적 수를 모를 때
 * (lib/margin.ts judgeSale 의 predictedUsable 규칙과 같은 조건). 경우마다 **사실만** 말한다 — 다시 대조해서 풀릴 수 있는 경우만 action true.
 *   · SKU 네이버 짝의 리뷰 수 없음 — 단건 [시장가 대조](app/api/product-match)가 짝의 리뷰 수를 다시 읽는다(market_review_count 저장)
 *   · SKU 다나와 짝 — 다나와는 리뷰 수를 주지 않는다. 다시 대조해도 같다
 *   · SKU 예측 표본의 판매 흔적 수 없음 — 단건 대조는 같은 종류 표본을 모으지 않아 predicted_sold_n 을 채우지 못한다(배치 대조 lib/sourcingPipeline.ts 만 채운다)
 *   · 초안 — 초안 판정은 초안을 만들 때 저장한 근거만 본다. SKU 상세 대조 결과는 새로 만드는 초안부터 반영된다
 */
function rematchOf(
  decision: SaleDecision,
  sellers: readonly MarketSellerRow[],
  predicted: { soldN: number | null } | null,
  where: RematchWhere,
): MarketSaleLine["rematch"] {
  if (decision.basis === "same") return null;
  const same = sellers.find((r) => r.role === "same");
  if (!same) return null;
  const sameUnknown = same.sold === "unknown";
  const soldNUnknown = predicted != null && predicted.soldN == null && decision.basis === "unknown";
  if (!sameUnknown && !soldNUnknown) return null;
  if (where.kind === "draft") {
    const what = sameUnknown
      ? "같은 상품의 리뷰 수를 모릅니다(리뷰 수를 저장하기 전의 옛 초안이거나 리뷰 수를 주지 않는 판매처) — 판매 흔적 미확인이라 판매가 근거가 아닙니다"
      : "같은 종류 표본의 판매 흔적 수 기록이 없습니다(옛 초안)";
    return { text: `${what}. 초안 판정은 만들 때 모은 근거로 합니다 — SKU 상세의 대조 결과는 새로 만드는 초안부터 반영됩니다`, action: true };
  }
  if (sameUnknown) {
    if ((where.sameSource ?? "").startsWith("danawa")) {
      return { text: "같은 상품이 다나와 대조 결과입니다 — 다나와는 리뷰 수를 주지 않아 판매 흔적을 알 수 없습니다(판매가 근거가 아닙니다)", action: false };
    }
    return {
      text: "같은 상품의 리뷰 수가 없습니다(리뷰 수를 저장하기 전의 옛 대조이거나 판매처가 리뷰 수를 주지 않음) — 판매 흔적 미확인이라 판매가 근거가 아닙니다. 옛 대조라면 [시장가 대조]를 다시 하면 리뷰 수를 읽습니다",
      action: true,
    };
  }
  return {
    text: "같은 종류 표본의 판매 흔적 수 기록이 없습니다(옛 대조) — 단건 [시장가 대조]는 같은 종류 표본을 다시 모으지 않아 이 기록을 채우지 못합니다(자동 소싱의 배치 대조가 다시 모을 때 채웁니다)",
    action: false,
  };
}

export function saleLineOf(input: {
  decision: SaleDecision;
  /** 화면 말로 바꾼 근거 문구(호출 화면과 같은 문장) */
  basisLabel: string;
  myPrice: number | null;
  sellers: readonly MarketSellerRow[];
  band: { low: number; high: number; sampleN: number } | null;
  /** 판매가 예측 입력이 있었으면 그 표본의 판매 흔적 수(null = 기록 없음) */
  predicted: { soldN: number | null } | null;
  where: RematchWhere;
}): MarketSaleLine {
  const d = input.decision;
  return {
    basis: d.basis,
    basisLabel: input.basisLabel,
    judgement: d.judgement,
    reason: d.reason,
    price: d.price,
    myPrice: input.myPrice != null && input.myPrice > 0 ? input.myPrice : null,
    range: rangeOf(input.sellers, input.band),
    rematch: rematchOf(d, input.sellers, input.predicted, input.where),
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 해외 최저가(초안 후보)
// ─────────────────────────────────────────────────────────────────────────

/**
 * 초안 evidence.alternatives → 해외 칸. 🔴 옛 초안에는 카테고리·검색 페이지 주소가 남아 있을 수 있어 lib/supplyOptions.ts isOverseasProductUrl 로
 * 한 번 더 거르고 버린 수를 문장으로 남긴다. 국내 도매 후보(같은 상품번호의 다른 시장)는 해외 칸에 넣지 않고 그렇다고 적는다.
 */
export function draftOverseas(alternatives: DraftEvidence["alternatives"]): MarketOverseas {
  const overseas = alternatives.filter((a) => OVERSEAS_SOURCES.includes(a.source as SupplySource));
  const domestic = alternatives.length - overseas.length;
  const kept = overseas.filter((a) => isOverseasProductUrl(a.url));
  const dropped = overseas.length - kept.length;
  const notes: string[] = [];
  if (dropped) notes.push(`상품 상세가 아닌 주소(카테고리·검색 페이지) ${dropped}건 제외 — 옛 초안에 남아 있던 후보`);
  if (domestic) notes.push(`국내 도매 후보 ${domestic}건은 해외 칸에 넣지 않았습니다(위탁·사입 칸 참고)`);
  if (!alternatives.length) notes.push("초안을 만들 때 초안 원가보다 싼 해외 후보가 없었습니다(더 싼 후보만 남깁니다)");
  else if (!kept.length) notes.push("남은 해외 상품 후보가 없습니다");
  const rows = kept
    .map((a) => ({
      platform: a.source,
      title: null,
      landedCost: a.landedCost,
      priceNote: "수입원가(관세·부가세 반영) — 국제배송비 미공표면 하한",
      moq: a.moq === undefined || a.moq === null ? null : `${a.moq.toLocaleString("ko-KR")}개`,
      moqRecorded: a.moq !== undefined,
      url: a.url,
    }))
    .sort((a, b) => a.landedCost - b.landedCost);
  return { origin: "draft", rows, note: notes.length ? notes.join(" · ") : null };
}

// ─────────────────────────────────────────────────────────────────────────
// 위탁·사입 두 칸 + 묶음 원가표
// ─────────────────────────────────────────────────────────────────────────

/** 배송 규칙 → 사람 말. 계산 불가(unknown)면 사유를 그대로 */
export function shippingText(rule: ShippingRule): { text: string; unknown: string | null; raw: string } {
  const who = rule.bearer === "S" ? "공급사 부담" : rule.bearer === "P" ? "선결제 — 셀러가 주문 때 냄" : "구매자 선택(선불·착불)";
  if (rule.unknown != null || rule.fee == null) {
    return { text: `수량별 배송비 계산 불가 — ${rule.unknown ?? "규칙 미확인"} · ${who}`, unknown: rule.unknown ?? "규칙 미확인", raw: rule.raw };
  }
  if (rule.bearer === "S") return { text: "무료배송(공급사 부담)", unknown: null, raw: rule.raw };
  if (rule.type === "수량별차등" && rule.tiers?.length) {
    return { text: `${rule.tiers.map((t) => `${t.qty}개 이상 주문당 ${won(t.fee)}`).join(" · ")} · ${who}`, unknown: null, raw: rule.raw };
  }
  if (rule.type === "수량별비례" && rule.tiers?.length) {
    const [first, next] = rule.tiers;
    return { text: `${first.qty}개까지 ${won(first.fee)}${next ? ` · 이후 ${next.qty}개마다 ${won(next.fee)} 추가` : " · 초과 수량 배송비 미확인"} · ${who}`, unknown: null, raw: rule.raw };
  }
  if (rule.fee === 0) return { text: "무료배송(공급사 부담)", unknown: null, raw: rule.raw };
  const body =
    rule.perUnits != null
      ? `${rule.perUnits}개까지 ${won(rule.fee)} · 넘으면 ${rule.perUnits}개마다 ${won(rule.fee)} 더`
      : `주문 1건 ${won(rule.fee)}(수량 무관)`;
  return { text: `${body} · ${who}`, unknown: null, raw: rule.raw };
}

/** 한 시장 칸의 상세 — lib/supplyCompare.ts SupplySideDetail + 1건 배송비·부담(손익분기·같은 판매가 마진용) */
export type SideDetail = SupplySideDetail & Pick<SupplyDetail, "shippingFee" | "shippingBearer">;
export type SideInput = { ok: true; detail: SideDetail } | { ok: false; reason: string };

/**
 * 묶음 원가표의 시장 개당가 = **판정 판매가**(lib/margin.ts judgeSale 의 price — 근거가 동일상품·판매가 예측일 때).
 * 🔴 판매가 근거를 한 화면에 두 개 두지 않는다 — 판정과 묶음표가 다른 값을 쓰면 서로를 부정한다. 판매가 미상이면 null + 사유.
 */
export function marketUnitOf(decision: Pick<SaleDecision, "basis" | "price" | "sampleN">): { unit: MarketSupply["marketUnit"]; reason: string | null } {
  if (decision.basis === "same" && decision.price != null) {
    return { unit: { price: decision.price, n: 1, label: "판매가 판정의 동일상품가(판매 흔적 있음)" }, reason: null };
  }
  if (decision.basis === "predicted" && decision.price != null) {
    const n = decision.sampleN ?? 0;
    return { unit: { price: decision.price, n, label: `판매가 판정의 예측가(같은 종류 ${n}건 중앙값)` }, reason: null };
  }
  return { unit: null, reason: "판매가 미상 — 시장 판매가 근거가 없어 시장가와 비교하지 않고 판매가도 채우지 않습니다(직접 정하십시오)" };
}

/**
 * 한 시장 칸 — 손익분기·같은 판매가 마진의 1개 원가:
 *   사입 = 묶음 원가표 1개 행(bundleTable — 개당가 + 입고 배송비 몫 + 출고 택배비)과 **같은 함수·같은 값**(한 화면에 사입 원가 모델이 둘이 되지 않게)
 *   위탁 = 개당가 + 공급사 1건 배송비(SupplyDetail.shippingFee · 선결제일 때만 셀러 부담 — calcMargin 의 shippingBearer 규칙)
 * 반품배송비는 넣지 않는다(반품률 실측 전 — lib/margin.ts calcMargin returnRate 기본 0).
 */
function sideView(side: SupplySide, got: SideInput, current: boolean, salePrice: number | null, outboundShippingFee: number, categoryFeeRate?: number): MarketSupplySide {
  const minMarginRate = minMarginRateFor(side.market);
  const d = got.ok ? got.detail : null;
  const cost = side.unitPrice;
  const one = side.market === "dome" ? bundleTable({ side, units: [1], outboundShippingFee, minMarginRate, categoryFeeRate })[0] : null;
  const unitCost =
    side.market === "dome"
      ? one && one.totalCost != null
        ? { costPrice: one.totalCost, shippingFee: 0, shippingBearer: "C" }
        : null
      : d && cost != null
        ? { costPrice: cost, shippingFee: d.shippingFee, shippingBearer: d.shippingBearer }
        : null;
  const breakEven = unitCost ? calcMargin({ sellPrice: 0, ...unitCost, categoryFeeRate }).breakEvenPrice : null;
  const m = unitCost && salePrice != null && salePrice > 0 ? calcMargin({ sellPrice: salePrice, ...unitCost, categoryFeeRate }) : null;
  return {
    market: side.market,
    label: side.label,
    url: side.url,
    current,
    available: side.available,
    reason: side.reason,
    unitPrice: cost,
    moq: side.moq,
    tiers: side.tiers.map((t) => ({ qty: t.qty, price: t.price })),
    shipping: side.shippingRule ? shippingText(side.shippingRule) : null,
    minMarginRate,
    breakEven,
    initialCapital: side.market === "dome" && cost != null && side.moq != null ? cost * side.moq : null,
    atSale: m && salePrice != null ? { price: salePrice, marginUnit: m.margin, marginRate: m.marginRate, pass: m.marginRate >= minMarginRate } : null,
  };
}

function bundleRows(side: SupplySide, outboundShippingFee: number, unit: MarketSupply["marketUnit"], categoryFeeRate?: number): MarketBundleRow[] {
  return bundleTable({ side, outboundShippingFee, minMarginRate: minMarginRateFor(side.market), categoryFeeRate }).map((r) => {
    const marketPrice = unit ? unit.price * r.units : null;
    const recommended = marketPrice != null && r.minMarginPrice != null ? r.minMarginPrice <= marketPrice : null;
    const vsMarket =
      marketPrice == null
        ? "시장 개당가 모름 — 비교 불가"
        : r.minMarginPrice == null
          ? "최소마진가 계산 불가 — 비교 불가"
          : r.minMarginPrice <= marketPrice
            ? `최소마진가가 시장 ${r.units}개 ${won(marketPrice)}보다 ${won(marketPrice - r.minMarginPrice)} 쌈`
            : `최소마진가가 시장 ${r.units}개 ${won(marketPrice)}보다 ${won(r.minMarginPrice - marketPrice)} 비쌈`;
    return {
      ...r,
      marketPrice,
      recommended,
      vsMarket,
      // 🔴 시장 판매가 근거가 없으면 판매가를 채우지 않는다 — 최소마진가로 판매가를 채우지 않는 원칙(lib/margin.ts judgeSale)
      suggestedPrice: r.minMarginPrice == null || marketPrice == null ? null : ceil10(Math.max(r.minMarginPrice, marketPrice)),
    };
  });
}

/**
 * 위탁·사입 두 칸 + 묶음 원가표. 한 시장 조회가 실패하면 그 칸에 사유(available false · reason)가 실리고 묶음 줄은 note 에 사유.
 * salePrice = 같은 판매가에 비출 값(SKU 판매 근거가). 등록 화면은 null(마진은 등록 폼이 입력가로 따로 본다).
 * decision = 판매가 판정 — 묶음표의 시장 개당가가 이 판매가다(marketUnitOf).
 */
export function supplySection(input: {
  no: string;
  current: "supply" | "dome";
  got: { supply: SideInput; dome: SideInput };
  salePrice: number | null;
  outboundShippingFee: number;
  decision: Pick<SaleDecision, "basis" | "price" | "sampleN" | "fee">;
}): MarketSupply {
  const sides = supplySides(input.no, input.got);
  const { unit, reason } = marketUnitOf(input.decision);
  // 판정이 쓴 카테고리 수수료(lib/fees.ts)를 두 칸·묶음표에도 — 한 화면에 요율이 둘이 되지 않게. 옛 판정(fee 없음)은 상한.
  const feeRate = input.decision.fee?.rate;
  return {
    supply: sideView(sides.supply, input.got.supply, input.current === "supply", input.salePrice, input.outboundShippingFee, feeRate),
    dome: sideView(sides.dome, input.got.dome, input.current === "dome", input.salePrice, input.outboundShippingFee, feeRate),
    bundles: { supply: bundleRows(sides.supply, input.outboundShippingFee, unit, feeRate), dome: bundleRows(sides.dome, input.outboundShippingFee, unit, feeRate) },
    outboundShippingFee: input.outboundShippingFee,
    marketUnit: unit,
    marketUnitReason: reason,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 화면별 조립
// ─────────────────────────────────────────────────────────────────────────

const supplyLinksOf = (no: string) => ({ supply: supplyPageUrl(no, "supply"), dome: supplyPageUrl(no, "dome") });

/**
 * 초안 경로(등록 준비 #33 · 초안 검수 #29).
 * supply = 두 시장 상세(등록 준비만 — 외부 조회가 있는 버튼 경로). 검수 화면은 조회하지 않아 null + supplyNote.
 */
export function draftMarketEvidence(input: {
  no: string;
  sourceTitle: string;
  keyword?: string;
  cost?: number;
  market: "supply" | "dome";
  evidence: Pick<DraftEvidence, "matched" | "band" | "alternatives">;
  decision: SaleDecision;
  basisLabel: string;
  myPrice: number | null;
  supply: { got: { supply: SideInput; dome: SideInput }; outboundShippingFee: number } | null;
  supplyNote: string | null;
}): MarketEvidence {
  const e = input.evidence;
  const checked = revalidateStoredProductEvidence({
    sourceTitle: input.sourceTitle, keyword: input.keyword, cost: input.cost ?? 0,
    same: e.matched,
    band: e.band ? { sampleN: e.band.sampleN, samples: e.band.samples } : null,
  });
  const sellers: MarketSellerRow[] = [];
  if (checked.same && e.matched) sellers.push(sellerRow("same", e.matched, input.decision.basis === "same"));
  for (const sample of checked.samples) sellers.push(sellerRow("sample", sample, input.decision.basis === "predicted"));
  const band = checked.band;
  const sellersNote = [...checked.notes, ...(!sellers.length ? ["현재 기준으로 사용할 수 있는 국내 시장 근거가 없습니다"] : [])].join(" · ") || null;
  return {
    sellers,
    sellersNote,
    sale: saleLineOf({
      decision: input.decision,
      basisLabel: input.basisLabel,
      myPrice: input.myPrice,
      sellers,
      band: band ? { low: band.low, high: band.high, sampleN: checked.samples.length } : null,
      predicted: band ? { soldN: band.soldSamples } : null,
      where: { kind: "draft" },
    }),
    overseas: draftOverseas(e.alternatives),
    supplyLinks: supplyLinksOf(input.no),
    supply: input.supply
      ? supplySection({ no: input.no, current: input.market, got: input.supply.got, salePrice: null, outboundShippingFee: input.supply.outboundShippingFee, decision: input.decision })
      : null,
    supplyNote: input.supply ? null : input.supplyNote,
  };
}

/**
 * SKU 상세(#18) — 저장된 대조만(외부 호출 0). 위탁·사입 칸은 매입 방식 비교(#18c)가 채우고, 해외는 [해외 교차 확인](#20) 뒤에 화면이 채운다.
 */
export function skuMarketEvidence(input: {
  no: string;
  picked: PickedMatches<StoredMatch>;
  decision: SaleDecision;
  basisLabel: string;
}): MarketEvidence {
  const sellers = skuSellers(input.picked, input.decision.basis);
  const emptyNote = !sellers.length
    ? input.picked.count
      ? "저장된 대조에 같은 상품도 같은 종류 표본도 없습니다"
      : "아직 시장가 대조 전입니다 — [시장가 대조]를 누르면 채워집니다"
    : null;
  const sellersNote = [...input.picked.evidence.notes, ...(emptyNote ? [emptyNote] : [])].join(" · ") || null;
  return {
    sellers,
    sellersNote,
    sale: saleLineOf({
      decision: input.decision,
      basisLabel: input.basisLabel,
      myPrice: input.decision.price,
      sellers,
      band: input.picked.evidence.band ? { low: input.picked.evidence.band.low, high: input.picked.evidence.band.high, sampleN: input.picked.samples.length } : null,
      predicted: input.picked.evidence.predicted ? { soldN: input.picked.evidence.predicted.soldN } : null,
      where: { kind: "sku", sameSource: input.picked.same?.market_source ?? null },
    }),
    overseas: null,
    supplyLinks: supplyLinksOf(input.no),
    supply: null,
    supplyNote: "위탁·사입 두 칸과 묶음 원가표는 매입 방식 비교(도매꾹 조회 2건)로 채웁니다",
  };
}
