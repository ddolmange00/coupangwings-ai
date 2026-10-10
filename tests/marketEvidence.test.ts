import assert from "node:assert/strict";
import test from "node:test";
import {
  draftMarketEvidence,
  draftOverseas,
  pickSkuMatches,
  shippingText,
  skuMarketEvidence,
  skuSaleInputs,
  supplySection,
  type SideInput,
  type StoredMatch,
} from "../app/api/v2/_lib/marketEvidence.ts";
import { shippingFromDeli } from "../lib/domeggook.ts";
import { calcMargin, judgeSale, minMarginPrice } from "../lib/margin.ts";
import { naverSearchUrl } from "../lib/marketLinks.ts";
import { judgeDraftSale, type DraftEvidence } from "../lib/productDraft.ts";

/** 시장 근거 패널 조립 — 등록 화면·SKU 상세·초안 검수가 같은 모양을 쓴다(contract/market.ts). */

// 실측 2026-09-26 도매꾹 24218943 컵홀더 — 위탁 1,960 · 사입 1,860 · 최소 3개 · 두 칸 모두 수량별비례 20+3000 · 선결제
const CUP_DELI = { pay: "선결제", dome: { type: "수량별비례", tbl: "20+3000|20+3000" }, supply: { type: "수량별비례", tbl: "20+3000|20+3000" } };
function cupSide(market: "supply" | "dome"): SideInput {
  const ship = shippingFromDeli(CUP_DELI, market);
  return {
    ok: true,
    detail: {
      priceSupply: 1_960, priceDome: 1_860, priceSupplyTiers: [], priceDomeTiers: [], domeMoq: 3, supplyUnit: 1, domeUnit: 1, inventory: 500,
      shippingRule: ship.rule, shippingFee: ship.fee ?? 0, shippingBearer: ship.bearer,
    },
  };
}
const CUP = { supply: cupSide("supply"), dome: cupSide("dome") };

/** 전체 표본을 보존한 초안. 짝은 리뷰 0 등록가이며 배송·리뷰 미확인을 구별한다. */
const NEW_EVIDENCE: Pick<DraftEvidence, "matched" | "band" | "alternatives"> = {
  matched: { title: "모벵스턴 차량용 컵홀더 회전형", price: 10_200, url: "https://ader.naver.com/v1/abc", basis: "title", priceEvidence: "listed", reviewCount: 0, mall: "스마트스토어 A", shippingFee: 3_000, linkKind: "product" },
  band: {
    low: 1_580, median: 2_250, high: 4_180, sampleN: 3, soldSamples: 2,
    samples: [
      { title: "컵홀더 A", price: 1_580, mall: "쿠팡", shippingFee: 0, url: "https://www.coupang.com/vp/products/1", linkKind: "product", reviewCount: 12 },
      { title: "컵홀더 B", price: 2_250, mall: null, shippingFee: null, url: "https://cr3.shopping.naver.com/v2/bridge?id=1", linkKind: null, reviewCount: 5 },
      { title: "컵홀더 C", price: 4_180, mall: "G마켓", shippingFee: 2_500, url: null, linkKind: null, reviewCount: 0 },
    ],
  },
  alternatives: [],
};
const NEW_DRAFT = { title: "모벵스턴 차량용 컵홀더 회전형", keyword: "컵홀더", supplySource: "도매매", priceBasis: "band" as const, price: { low: 2_140, mid: 2_250, high: 2_360, floor: 1_900 }, evidence: { ...NEW_EVIDENCE, competition: null, quality: null, marketQuality: null, collectedAt: "2026-09-26T00:00:00.000Z" } };

test("국내 판매처 — 짝 먼저·판정에 쓴 행 표시·광고·중계 주소는 검색 링크로, 배송비 모르면 합계도 모름", () => {
  const decision = judgeDraftSale(NEW_DRAFT, { cost: 1_960, costNote: null, shippingFee: 3_000, shippingBearer: "P" });
  assert.equal(decision.basis, "predicted");
  const m = draftMarketEvidence({ no: "24218943", sourceTitle: NEW_DRAFT.title, keyword: NEW_DRAFT.keyword, market: "supply", evidence: NEW_EVIDENCE, decision, basisLabel: decision.basisLabel, myPrice: 2_250, supply: null, supplyNote: "조회 안 함" });
  const [same, a, b, c] = m.sellers;
  assert.deepEqual([same?.role, same?.usedForPrice, same?.sold, same?.total, same?.mall], ["same", false, "listed", 13_200, "스마트스토어 A"]);
  assert.deepEqual(same?.link, { url: naverSearchUrl(NEW_DRAFT.title), linkKind: "search" }, "광고 클릭 주소는 내보내지 않는다");
  assert.deepEqual([a?.usedForPrice, a?.link?.linkKind, a?.sold, a?.total], [true, "product", "sold", 1_580]);
  assert.deepEqual([b?.link?.linkKind, b?.mall, b?.shippingFee, b?.total, b?.unrecorded], ["search", null, null, null, []], "중계 주소 → 검색 · null = 모름(기록 없음 아님)");
  assert.equal(c?.link?.linkKind, "search", "주소가 없으면 상품명 검색");
  assert.equal(m.sellersNote, null);
  assert.deepEqual(m.sale.range, { low: 1_580, high: 10_200, n: 4, label: "같은 상품 1건 + 같은 종류 표본 3건" });
  assert.equal(m.sale.rematch, null, "리뷰 0 은 판매 흔적 없음이지 모름이 아니다");
  assert.deepEqual([m.supply, m.supplyNote], [null, "조회 안 함"]);
  assert.deepEqual(m.supplyLinks, { supply: "https://domeme.domeggook.com/s/24218943", dome: "https://domeggook.com/24218943" });
});

test("🔴 옛 초안(선택 칸 없음) — 기록 없음으로 싣고 0 으로 메우지 않는다 · 판매 흔적 미확인이면 다시 대조 안내", () => {
  const old: Pick<DraftEvidence, "matched" | "band" | "alternatives"> = {
    matched: { title: "회전 컵홀더", price: 9_900, url: "https://cr3.shopping.naver.com/v2/bridge?x=1", basis: "image", priceEvidence: "unknown", reviewCount: null },
    band: { low: 8_000, median: 9_000, high: 10_000, sampleN: 2, soldSamples: 1, samples: [{ title: "옛 표본", price: 9_000 }] },
    alternatives: [],
  };
  const draft = { title: "회전 컵홀더", keyword: "컵홀더", supplySource: "도매꾹", priceBasis: "confirmed" as const, price: { low: 9_900, mid: 9_900, high: 9_900, floor: 7_000 }, evidence: { ...old, competition: null, quality: null, marketQuality: null, collectedAt: "" } };
  const decision = judgeDraftSale(draft, { cost: 3_000, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.equal(decision.basis, "unknown");
  const m = draftMarketEvidence({ no: "7", sourceTitle: draft.title, keyword: draft.keyword, market: "dome", evidence: old, decision, basisLabel: "판매가 미상", myPrice: 9_900, supply: null, supplyNote: null });
  assert.deepEqual(m.sellers[0]?.unrecorded, ["mall", "shippingFee"], "짝의 리뷰 수 칸은 옛 초안에도 있다(null = 모름)");
  assert.deepEqual([m.sellers[0]?.shippingFee, m.sellers[0]?.total, m.sellers[0]?.sold], [null, null, "unknown"]);
  assert.equal(m.sellers.length, 1, "잘린 표본은 현재 시세 표에 넣지 않는다");
  assert.match(m.sellersNote ?? "", /2건 중 1건만 저장.*예전 예측가 사용 보류/);
  // 초안 판정은 초안에 저장한 근거만 본다 — SKU 상세 대조는 새 초안부터 반영된다는 사실만 말한다
  assert.match(m.sale.rematch?.text ?? "", /^같은 상품의 리뷰 수를 모릅니다.*초안 판정은 만들 때 모은 근거로 합니다 — SKU 상세의 대조 결과는 새로 만드는 초안부터 반영됩니다$/);
  assert.equal(m.sale.rematch?.action, true, "SKU 상세 링크는 보인다(새 초안을 만들 곳)");
});

test("해외 최저가 — 상품 상세 주소만 · 버린 수·국내 후보는 문장으로 · 최소 주문 수량 기록 없음/모름 구별 · 싼 순", () => {
  const o = draftOverseas([
    { source: "알리바바", landedCost: 3_000, url: "https://www.alibaba.com/wholesale?SearchText=cup" },
    { source: "알리익스프레스", landedCost: 1_500, url: "https://www.aliexpress.com/item/100.html", moq: 2 },
    { source: "1688", landedCost: 900, url: "https://detail.1688.com/offer/5.html" },
    { source: "테무", landedCost: 1_100, url: "https://www.temu.com/cup-g-601.html", moq: null },
    { source: "도매꾹", landedCost: 1_860, url: "https://domeggook.com/24218943" },
  ]);
  assert.deepEqual(o.rows.map((r) => [r.platform, r.landedCost, r.moq, r.moqRecorded]), [
    ["1688", 900, null, false],
    ["테무", 1_100, null, true],
    ["알리익스프레스", 1_500, "2개", true],
  ]);
  assert.equal(o.note, "상품 상세가 아닌 주소(카테고리·검색 페이지) 1건 제외 — 옛 초안에 남아 있던 후보 · 국내 도매 후보 1건은 해외 칸에 넣지 않았습니다(위탁·사입 칸 참고)");
  assert.equal(draftOverseas([]).note, "초안을 만들 때 초안 원가보다 싼 해외 후보가 없었습니다(더 싼 후보만 남깁니다)");
});

test("🔴 묶음 원가표(24218943) — 위탁 4,960·6,920·8,880 · 시장 개당가 = 판정 판매가(예측 2,250) · 사입 칸 손익분기 = 묶음표 1개 행 원가", () => {
  const decision = judgeDraftSale(NEW_DRAFT, { cost: 1_960, costNote: null, shippingFee: 3_000, shippingBearer: "P" });
  const m = draftMarketEvidence({ no: "24218943", sourceTitle: NEW_DRAFT.title, keyword: NEW_DRAFT.keyword, market: "supply", evidence: NEW_EVIDENCE, decision, basisLabel: decision.basisLabel, myPrice: 2_250, supply: { got: CUP, outboundShippingFee: 3_000 }, supplyNote: "무시" });
  const s = m.supply!;
  assert.equal(m.supplyNote, null);
  assert.deepEqual(s.bundles.supply.map((r) => r.totalCost), [4_960, 6_920, 8_880, 12_800]);
  assert.deepEqual(s.bundles.dome.map((r) => [r.buyQty, r.totalCost]), [[3, 5_860], [3, 8_720], [3, 11_580], [5, 15_300]]);
  // 판매가 근거는 하나 — 판정(판매가 예측 = 같은 종류 9건 중앙값 2,250)의 판매가를 묶음표도 쓴다
  assert.equal(decision.price, 2_250);
  assert.deepEqual(s.marketUnit, { price: 2_250, n: 3, label: "판매가 판정의 예측가(같은 종류 3건 중앙값)" });
  const one = s.bundles.supply[0]!;
  assert.equal(one.minMarginPrice, minMarginPrice(4_960, 0, "C", 0.1));
  assert.deepEqual([one.marketPrice, one.recommended], [2_250, false]);
  assert.match(one.vsMarket, /^최소마진가가 시장 1개 2,250원보다 .+원 비쌈$/);
  assert.equal(one.suggestedPrice, Math.ceil(one.minMarginPrice! / 10) * 10, "시장가가 문턱 아래면 문턱(10원 올림)");
  // 두 칸 — 지금 매입 시장·원문 주소·배송 규칙 사람 말·손익분기·사입 초기 발주금
  assert.deepEqual([s.supply.current, s.dome.current, s.supply.url, s.dome.url], [true, false, "https://domeme.domeggook.com/s/24218943", "https://domeggook.com/24218943"]);
  assert.equal(s.supply.shipping?.text, "20개까지 3,000원 · 이후 20개마다 3,000원 추가 · 선결제 — 셀러가 주문 때 냄");
  assert.equal(s.supply.breakEven, calcMargin({ sellPrice: 0, costPrice: 1_960, shippingFee: 3_000, shippingBearer: "P" }).breakEvenPrice);
  // 🔴 사입 칸 손익분기 = 묶음표 1개 행 원가(1,860 + 입고 몫 1,000 + 출고 3,000 = 5,860)와 같은 모델 — 공급사 1건 배송비 모델이 아니다
  assert.equal(s.bundles.dome[0]!.totalCost, 5_860);
  assert.equal(s.dome.breakEven, calcMargin({ sellPrice: 0, costPrice: 5_860, shippingFee: 0, shippingBearer: "C" }).breakEvenPrice);
  assert.deepEqual([s.dome.moq, s.dome.initialCapital, s.supply.initialCapital], [3, 5_580, null]);
  assert.equal(s.supply.atSale, null, "등록 화면은 같은 판매가 마진을 싣지 않는다");
});

test("묶음 — 시장에서 5,500~5,900원에 팔리면 3개 묶음이 최소마진가 아래라 추천, 제안가는 시장가 × N", () => {
  const sold = (price: number) => ({ title: `컵홀더 ${price}`, price, mall: "쿠팡", shippingFee: 0, url: "https://www.coupang.com/vp/products/9", linkKind: "product" as const, reviewCount: 30 });
  const ev: Pick<DraftEvidence, "matched" | "band" | "alternatives"> = { matched: null, band: { low: 5_500, median: 5_700, high: 5_900, sampleN: 3, soldSamples: 3, samples: [sold(5_500), sold(5_700), sold(5_900)] }, alternatives: [] };
  const decision = judgeSale({ cost: 1_960, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, same: null, predicted: { price: 5_700, sampleN: 3, soldN: 3, samples: [], label: "같은 종류 상품 3건 중앙값" } });
  const s = draftMarketEvidence({ no: "24218943", sourceTitle: NEW_DRAFT.title, keyword: NEW_DRAFT.keyword, market: "supply", evidence: ev, decision, basisLabel: decision.basisLabel, myPrice: null, supply: { got: CUP, outboundShippingFee: 3_000 }, supplyNote: null }).supply!;
  const three = s.bundles.supply[2]!;
  assert.deepEqual([three.units, three.marketPrice, three.recommended, three.suggestedPrice], [3, 17_100, true, 17_100]);
  assert.match(three.vsMarket, /^최소마진가가 시장 3개 17,100원보다 .+원 쌈$/);
});

test("한 시장 조회 실패 — 그 칸에 사유, 묶음 줄은 계산 불가 사유(0 으로 메우지 않는다)", () => {
  const s = supplySection({ no: "1", current: "dome", got: { supply: CUP.supply, dome: { ok: false, reason: "도매꾹 조회 실패 — 없는 상품" } }, salePrice: 5_700, outboundShippingFee: 3_000, decision: { basis: "unknown", price: null, sampleN: null } });
  assert.deepEqual([s.dome.available, s.dome.reason, s.dome.unitPrice, s.dome.shipping, s.dome.breakEven, s.dome.atSale], [false, "도매꾹 조회 실패 — 없는 상품", null, null, null, null]);
  assert.deepEqual(s.bundles.dome.map((r) => [r.totalCost, r.minMarginPrice, r.recommended, r.suggestedPrice]), [[null, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]]);
  assert.equal(s.bundles.dome[0]?.note, "도매꾹 조회 실패 — 없는 상품");
  assert.deepEqual([s.marketUnit, s.marketUnitReason], [null, "판매가 미상 — 시장 판매가 근거가 없어 시장가와 비교하지 않고 판매가도 채우지 않습니다(직접 정하십시오)"]);
  assert.equal(s.bundles.supply[0]?.vsMarket, "시장 개당가 모름 — 비교 불가");
  // 🔴 시장가를 모르면 [이 묶음으로 수량 설정] 판매가를 최소마진가로 채우지 않는다
  assert.ok(s.bundles.supply.every((r) => r.minMarginPrice != null && r.suggestedPrice === null), JSON.stringify(s.bundles.supply));
  // 같은 판매가 기준 마진(SKU 화면) — 위탁 칸만
  const m = calcMargin({ sellPrice: 5_700, costPrice: 1_960, shippingFee: 3_000, shippingBearer: "P" });
  assert.deepEqual(s.supply.atSale, { price: 5_700, marginUnit: m.margin, marginRate: m.marginRate, pass: m.marginRate >= 0.1 });
});

test("배송 규칙 사람 말 — 고정·무료·계산 불가(사유 그대로)", () => {
  assert.equal(shippingText(shippingFromDeli({ pay: "선결제", supply: { type: "고정배송비", fee: "3000" } }, "supply").rule).text, "주문 1건 3,000원(수량 무관) · 선결제 — 셀러가 주문 때 냄");
  assert.equal(shippingText(shippingFromDeli({ pay: "판매자(무료배송)" }, "supply").rule).text, "무료배송(공급사 부담)");
  const tiered = shippingText(shippingFromDeli({ pay: "선결제", supply: { type: "수량별차등", tbl: "1+3000|100+2500" } }, "supply").rule);
  assert.match(tiered.text, /100개 이상 주문당 2,500원/);
  const unknown = shippingText(shippingFromDeli({ pay: "선결제", supply: { type: "금액비노출" } }, "supply").rule);
  assert.ok(unknown.unknown);
  assert.match(unknown.text, /^수량별 배송비 계산 불가 — /);
});

test("SKU 저장 대조 — 이 시장 행만 · 옛 행(리뷰 수 NULL)은 판매 흔적 미확인 → [시장가 대조] 안내 · 옛 표본은 기록 없음", () => {
  const base: StoredMatch = {
    name: "모벵스턴 차량용 컵홀더 회전형", cost: 1960, keyword: "컵홀더",
    market: "supply", verdict: "matched", market_source: "naver", market_name: "모벵스턴 차량용 컵홀더 회전형", market_price: 5_700, similarity: 0.93, matched_date: "2026-09-20",
    market_link: null, market_mall: null, market_shipping_fee: null, market_review_count: null,
    predicted_price: 2_250, predicted_n: 7, predicted_samples: '[{"title":"옛 표본","price":2000}]', predicted_sold_n: null,
  };
  const rows: StoredMatch[] = [{ ...base, market: "dome", market_price: 1 }, base];
  const picked = pickSkuMatches(rows, "supply");
  assert.equal(picked.same?.market_price, 5_700, "다른 시장(사입) 대조는 고르지 않는다");
  const decision = judgeSale({ cost: 1_960, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, ...skuSaleInputs(picked) });
  assert.equal(decision.basis, "unknown");
  const m = skuMarketEvidence({ no: "24218943", picked, decision, basisLabel: decision.basisLabel });
  assert.deepEqual([m.sellers[0]?.mall, m.sellers[0]?.unrecorded, m.sellers[0]?.sold, m.sellers[0]?.link?.linkKind], [null, [], "unknown", "search"], "SKU 짝 NULL = 모름");
  assert.equal(m.sellers.length, 1, "잘린 표본으로 전체 시세를 표시하지 않는다");
  assert.match(m.sellersNote ?? "", /7건 중 1건만 저장.*예전 예측가 사용 보류/);
  assert.match(m.sale.rematch?.text ?? "", /옛 대조라면 \[시장가 대조\]를 다시 하면 리뷰 수를 읽습니다$/);
  assert.equal(m.sale.rematch?.action, true);
  // 다나와 짝 — 리뷰 수를 주지 않는다. 다시 대조해도 같으니 버튼 없이 사실만
  const danawa = pickSkuMatches([{ ...base, market_source: "danawa_live" }], "supply");
  const dd = judgeSale({ cost: 1_960, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, ...skuSaleInputs(danawa) });
  const md = skuMarketEvidence({ no: "24218943", picked: danawa, decision: dd, basisLabel: dd.basisLabel });
  assert.deepEqual([md.sale.rematch?.action, /다나와는 리뷰 수를 주지 않아 판매 흔적을 알 수 없습니다/.test(md.sale.rematch?.text ?? "")], [false, true]);
  // 짝은 리뷰 0(판매 흔적 없음) · 예측 표본 판매 흔적 수 기록 없음 — 단건 대조로는 못 채운다는 사실만
  const listed = pickSkuMatches([{ ...base, market_review_count: 0 }], "supply");
  const dl = judgeSale({ cost: 1_960, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, ...skuSaleInputs(listed) });
  assert.equal(dl.basis, "unknown");
  const ml = skuMarketEvidence({ no: "24218943", picked: listed, decision: dl, basisLabel: dl.basisLabel });
  assert.equal(ml.sale.rematch, null);
  assert.match(ml.sellersNote ?? "", /전체 시세를 재검증할 수 없습니다/);
  assert.deepEqual([m.overseas, m.supply], [null, null]);
  // 새 행(리뷰 수·판매처·배송비·링크 있음) — 동일상품 근거, 안내 없음
  const fresh = pickSkuMatches([{ ...base, market_review_count: 40, market_mall: "쿠팡", market_shipping_fee: 0, market_link: "https://www.coupang.com/vp/products/3" }], "supply");
  const d2 = judgeSale({ cost: 1_960, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, ...skuSaleInputs(fresh) });
  const m2 = skuMarketEvidence({ no: "24218943", picked: fresh, decision: d2, basisLabel: d2.basisLabel });
  assert.deepEqual([d2.basis, m2.sellers[0]?.usedForPrice, m2.sellers[0]?.total, m2.sellers[0]?.link?.linkKind, m2.sale.rematch], ["same", true, 5_700, "product", null]);
  // 대조 전 — 빈 표 사유
  const none = pickSkuMatches([], "supply");
  const d3 = judgeSale({ cost: 1_960, shippingFee: 3_000, shippingBearer: "P", minMarginRate: 0.1, ...skuSaleInputs(none) });
  const m3 = skuMarketEvidence({ no: "1", picked: none, decision: d3, basisLabel: d3.basisLabel });
  assert.deepEqual([m3.sellers.length, m3.sellersNote, m3.sale.range], [0, "아직 시장가 대조 전입니다 — [시장가 대조]를 누르면 채워집니다", null]);
});
