import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { GateHit, GateLevel } from "../lib/legalGateView.ts";
import { MAX_FEE_CHOICE } from "../lib/margin.ts";
import type { SourceItem } from "../lib/multiSource.ts";
import type { OverseasLegalBook } from "../lib/overseasLegal.ts";
import { buildOverseasDraft, overseasLegalName, type OverseasDraftInput } from "../lib/overseasDraft.ts";
import { judgeDraftSale, readDraft, saveDraft } from "../lib/productDraft.ts";
import { renderDraft } from "../lib/draftRender.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import { overseasSnapshot } from "../lib/supplySnapshot.ts";
import { bundleUnitsOf, overseasTaskOf } from "../app/api/v2/_lib/orders.ts";
import { overseasRegisterView } from "../app/api/v2/_lib/register.ts";
import {
  OVS_SKU_MAX,
  coupangModeFields,
  defaultOverseasInputs,
  overseasVendorSku,
  parseOverseasDraftReq,
  proxyBuyLimit,
  type OverseasMode,
} from "../ui/src/lib/api/contract/overseas.ts";

// 규칙표 원본(defaults) — 순수 함수에 그대로 넘긴다
const book = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "defaults", "legal_gates.json"), "utf-8")) as { overseas: OverseasLegalBook }).overseas;
const hit = (id: string, level: GateLevel): GateHit => ({ id, level, label: id, detail: "", action: "확인하십시오", matchedOn: "" });

/** 1688 CNY 20 · 환율 190(= 3,800원) · 게시 배송비 0 · MOQ 2 */
const ITEM: SourceItem = {
  id: "123456", platform: "1688", title: "便携式迷你加湿器", priceMin: 20, priceMax: null, currency: "CNY", priceKrw: 3800, fxRate: 190,
  shippingPrice: 0, minOrderQty: 2, seller: "义乌", rating: null, reviewCount: null, salesText: "", url: "https://detail.1688.com/offer/123456.html",
  image: "https://cbu01.alicdn.com/img/a.jpg", category: "", brand: "", maker: "", discountText: "", collectedAt: "2026-10-10T00:00:00.000Z",
};
const SAME = { url: "https://www.coupang.com/vp/products/1", price: 19900, reviewCount: 120, shippingFee: 0, title: "휴대용 미니 가습기" };
const NOW = () => new Date("2026-10-10T01:00:00Z");

function input(mode: OverseasMode, over: Partial<OverseasDraftInput> = {}, inputs: Partial<OverseasDraftInput["inputs"]> = {}): OverseasDraftInput {
  return {
    item: ITEM, keyword: "미니가습기", mode, same: SAME,
    inputs: { ...defaultOverseasInputs(mode), ...inputs },
    fee: MAX_FEE_CHOICE, usdKrw: 1380, fxAsOf: "2026-10-10", verdict: { hits: [], reason: null }, book, now: NOW,
    ...over,
  };
}
const PROXY = (o: Partial<OverseasDraftInput> = {}, i: Partial<OverseasDraftInput["inputs"]> = {}) => input("overseas_proxy", o, { forwarderKrw: 6000, ...i });
const STOCK = (o: Partial<OverseasDraftInput> = {}, i: Partial<OverseasDraftInput["inputs"]> = {}) =>
  input("overseas_stock", o, { orderQty: 100, freightKrw: 50_000, customsFeeKrw: 30_000, inboundKrw: 20_000, outboundShipKrw: 3_000, stockQty: 100, ...i });

test("구매대행 초안 — 원가 = 상품 3,800 + 배대지 6,000 + 매출 부가세 차이 891 = 10,691 · 추천가 19,800 · 상품코드 OVS-P", () => {
  const r = buildOverseasDraft(PROXY());
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(r.draft.id, "ovs-p-1688-123456@2026-10-10");
  assert.equal(r.draft.sourcingMode, "overseas_proxy");
  assert.equal(r.draft.supplyCost, 10_691);
  assert.equal(r.source.cost.perSaleKrw, 10_691);
  assert.equal(r.source.cost.shipBorneKrw, 0);
  // 판매 흔적 있는 국내 동일상품 19,900원 → 100원 아래(lib/pricing.ts) · 근거 confirmed
  assert.equal(r.draft.priceBasis, "confirmed");
  assert.equal(r.draft.price.mid, 19_800);
  assert.equal(r.draft.price.floor, 14_644);
  assert.ok(r.draft.marginRate! > 0.34 && r.draft.marginRate! < 0.341);
  assert.equal(r.sku, "OVS-P-1688-123456");
  // USD 2.75(3,800 ÷ 1,380) → 한도 150 안 54개
  assert.equal(r.source.cost.deMinimis?.status, "exempt");
  assert.equal(r.source.cost.deMinimis?.maxUnitsWithinLimit, 54);
  assert.equal(r.source.fx.rate, 190);
  assert.match(r.source.fx.source, /open\.er-api\.com/);
  // 사실 조각만 — 사양은 지어내지 않는다(렌더가 부족으로 올린다)
  assert.deepEqual(r.draft.sections!.map((x) => x.heading), ["대표이미지", "상품 사진", "검색어"]);
  assert.ok(renderDraft(r.draft).missing.some((m) => m.startsWith("상품 사양")));
});

test("사입 초안 — 로트 100개 원가 (CIF 430,000 + 관세 34,400 + 통관 30,000 + 입고 20,000) ÷ 100 = 5,144 · 출고 택배 3,000 은 배송비 칸", () => {
  const r = buildOverseasDraft(STOCK());
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(r.draft.id, "ovs-s-1688-123456@2026-10-10");
  assert.equal(r.source.cost.perSaleKrw, 5_144);
  assert.equal(r.draft.supplyCost, 8_144);
  assert.deepEqual(r.draft.evidence.cost, { unit: 5_144, shipBorne: 3_000, shipFee: 3_000, shipBearer: "P" });
  assert.deepEqual(r.source.cost.lot, { qty: 100, moq: 2, workingCapitalKrw: 560_840, vatPrepayKrw: 46_440 });
  assert.equal(r.draft.price.mid, 19_800);
  assert.equal(r.sku, "OVS-S-1688-123456");
});

test("동일상품 리뷰 0 → 판매가 근거 없음 · floor(최소마진가 임시값) — 사람이 판매가를 정해야 등록", () => {
  const r = buildOverseasDraft(PROXY({ same: { ...SAME, reviewCount: 0 } }));
  assert.ok(r.ok);
  assert.equal(r.draft.priceBasis, "floor");
  assert.equal(r.draft.price.mid, r.draft.price.floor);
  assert.equal(r.draft.evidence.pricing?.salePrice ?? null, null);
});

test("검수 판정(judgeDraftSale) — 해외는 운영자 동일상품을 상품명으로 다시 대조하지 않는다(중국어 원문 ↔ 한국어 상품명이라도 추천 유지)", () => {
  const r = buildOverseasDraft(PROXY());
  assert.ok(r.ok);
  const d = judgeDraftSale(r.draft, { cost: r.draft.supplyCost, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.equal(d.basis, "same");
  assert.equal(d.judgement, "추천");
  // 해외 최소마진(PRODUCT_MARGIN_POLICY.minimumOverseas)으로 본다 — 같은 초안을 국내로 읽으면 문턱이 다르다
  const asDomestic = judgeDraftSale({ ...r.draft, sourcingMode: "domestic", supplySource: "도매매" }, { cost: r.draft.supplyCost, costNote: null, shippingFee: 0, shippingBearer: "C" });
  assert.notEqual(asDomestic.basis, "same", "국내로 읽으면 상품명 재대조가 동일상품을 뺀다");
});

test("법무 — 구매대행 어린이제품 차단 · 별표13 가습기는 고지 · 사입 인증번호 없음은 초안에서 막지 않는다(등록이 막는다) · 규칙표 없음 차단", () => {
  const kids = buildOverseasDraft(PROXY({ verdict: { hits: [hit("cert-kids", "CERT")], reason: null } }));
  assert.ok(!kids.ok);
  assert.equal(kids.status, 422);
  assert.match(kids.reason, /어린이제품/);

  const humid = buildOverseasDraft(PROXY({ verdict: { hits: [hit("cert-electric", "CERT")], reason: null } }));
  assert.ok(humid.ok, humid.ok ? "" : humid.reason);
  assert.equal(humid.source.legal.status, "notice");
  assert.deepEqual(humid.source.legal.notice, book.proxyNotice.always);

  const stockCert = buildOverseasDraft(STOCK({ verdict: { hits: [hit("cert-electric", "CERT")], reason: null } }));
  assert.ok(stockCert.ok);
  assert.equal(stockCert.source.legal.status, "blocked");
  assert.equal(stockCert.source.legal.requiresCertNumber, true);
  assert.match(stockCert.reviewNote, /🔴 .*인증·신고번호 없이 등록할 수 없습니다/);

  const block = buildOverseasDraft(STOCK({ verdict: { hits: [hit("block-drug", "BLOCK")], reason: null } }));
  assert.ok(!block.ok);
  assert.match(block.reason, /취급 불가/);

  const noBook = buildOverseasDraft(PROXY({ book: null }));
  assert.ok(!noBook.ok);
  assert.match(noBook.reason, /규칙표/);
  const noJudge = buildOverseasDraft(PROXY({ verdict: { hits: [], reason: "legal_gates.json 없음" } }));
  assert.ok(!noJudge.ok);
  assert.match(noJudge.reason, /법무 판정 불가/);
});

test("구매대행 한도 초과(구매자 세금) → 초안 안 만듦 · 관부가세 포함 판매로 바꾸면 만든다", () => {
  // CNY 20 × 60개 = USD 165 > 150
  const over = buildOverseasDraft(PROXY({}, { unitsPerOrder: 60 }));
  assert.ok(!over.ok);
  assert.match(over.reason, /소액면세 한도/);
  const seller = buildOverseasDraft(PROXY({}, { unitsPerOrder: 60, taxBearer: "seller" }));
  assert.ok(seller.ok, seller.ok ? "" : seller.reason);
});

test("법무 판정 상품명 — 국내 동일상품명을 더하고 '구매대행' 단어는 뺀다(gate-food-import 오탐 방지)", () => {
  assert.equal(overseasLegalName("便携式加湿器", "[해외구매대행] 미니 가습기"), "[해외 ] 미니 가습기 便携式加湿器");
  assert.equal(overseasLegalName("mini humidifier", null, "미니 가습기"), "미니 가습기 mini humidifier");
});

test("상품코드 — 형식·묶음·금지 글자·자체 상한 50자 · 주문 발주 안내(OVS_SKU)와 왕복", () => {
  assert.deepEqual(overseasVendorSku("overseas_proxy", "1688", "123456"), { ok: true, sku: "OVS-P-1688-123456" });
  assert.deepEqual(overseasVendorSku("overseas_stock", "AliExpress", "1005006123456789", 3), { ok: true, sku: "OVS-S-aliexpress-1005006123456789@3" });
  assert.deepEqual(overseasVendorSku("overseas_proxy", "temu", "601099", 1), { ok: true, sku: "OVS-P-temu-601099" });
  assert.equal(overseasVendorSku("overseas_proxy", "1688", "12-34").ok, false);
  assert.equal(overseasVendorSku("overseas_proxy", "1688", "12@34").ok, false);
  const long = overseasVendorSku("overseas_proxy", "aliexpress", "9".repeat(40), 99);
  assert.equal(long.ok, false);
  assert.ok(OVS_SKU_MAX === 50);
  assert.equal(bundleUnitsOf("OVS-S-aliexpress-1005006123456789@3"), 3);
  const task = overseasTaskOf(
    { orderItems: [{ externalVendorSkuCode: "OVS-P-1688-123456", shippingCount: 2, sellerProductId: 9 }] } as never,
    [{ coupang_product_id: "9", dome_no: "", market: "overseas_proxy", sourcingMode: "overseas_proxy", sourcePlatform: "1688", sourceItemId: "123456" }],
  );
  assert.equal(task?.mode, "overseas_proxy");
  assert.equal(task?.url, "https://detail.1688.com/offer/123456.html");
  assert.equal(task?.qty, 2);
});

test("쿠팡 등록 칸 — 구매대행 AGENT_BUY · OVERSEAS_PURCHASED · pccNeeded \"true\" / 사입·국내 SEQUENCIAL · NOT_ · false", () => {
  assert.deepEqual(coupangModeFields("overseas_proxy"), { deliveryMethod: "AGENT_BUY", overseasPurchased: "OVERSEAS_PURCHASED", pccNeeded: "true" });
  assert.deepEqual(coupangModeFields("overseas_stock"), { deliveryMethod: "SEQUENCIAL", overseasPurchased: "NOT_OVERSEAS_PURCHASED", pccNeeded: false });
  assert.deepEqual(coupangModeFields("domestic"), coupangModeFields("overseas_stock"));
});

test("1인 구매 한도 — 한도 안 54개 ÷ 한 건 개수 · 한 건이 넘으면 거절 · 사입·관부가세 포함 판매는 0(제한 없음)", () => {
  const r = buildOverseasDraft(PROXY());
  assert.ok(r.ok);
  assert.deepEqual(proxyBuyLimit(r.source, 1).ok && (proxyBuyLimit(r.source, 1) as { limit: number }).limit, 54);
  assert.equal((proxyBuyLimit(r.source, 5) as { limit: number }).limit, 10);
  assert.equal(proxyBuyLimit(r.source, 55).ok, false);
  assert.equal((proxyBuyLimit({ ...r.source, inputs: { ...r.source.inputs, taxBearer: "seller" } }, 55) as { limit: number }).limit, 0);
  const noUsd = buildOverseasDraft(PROXY({ usdKrw: null }));
  assert.ok(noUsd.ok);
  assert.equal(proxyBuyLimit(noUsd.source, 1).ok, false, "USD 환율 없음 → 한도를 모른다 → 등록 거절");
  const s = buildOverseasDraft(STOCK());
  assert.ok(s.ok);
  assert.equal((proxyBuyLimit(s.source, 1) as { limit: number }).limit, 0);
});

test("등록 준비 값(overseasRegisterView) — 방식별 칸·상품코드·한도·상세페이지 고지가 등록과 같은 함수", () => {
  const r = buildOverseasDraft(PROXY({ verdict: { hits: [hit("cert-electric", "CERT")], reason: null } }, { forwarderName: "트리오링크" }));
  assert.ok(r.ok);
  const v = overseasRegisterView(r.draft)!;
  assert.equal(v.fields.deliveryMethod, "AGENT_BUY");
  assert.equal(v.vendorSku, "OVS-P-1688-123456");
  assert.equal(v.maximumBuyForPerson, 54);
  assert.ok(v.notices.some((n) => /미화 150달러 이하/.test(n)));
  assert.ok(v.notices.includes(book.proxyNotice.always[0]!));
  assert.match(v.consignment!, /배송대행업체 트리오링크/);
  assert.equal(overseasRegisterView({ sourcingMode: "domestic", overseas: null }), null);
});

test("상세페이지 — 구매대행은 위탁(도매매) 고지 대신 구매대행 안내·관부가세·§36·배송대행업체 위탁 · 사입은 국내 창고 출고", () => {
  const p = buildOverseasDraft(PROXY({ verdict: { hits: [hit("cert-electric", "CERT")], reason: null } }));
  assert.ok(p.ok);
  const html = renderDraft(p.draft, { policy: { initialFee: 6000, returnFee: 6000, outboundDays: 10, phone: null } }).html;
  assert.match(html, /해외 구매대행 상품 안내/);
  assert.match(html, /개인통관고유부호/);
  assert.match(html, /안전관리대상제품/);
  assert.match(html, /10일 안에 해외 판매처에서 구매해 국제 배송/);
  assert.match(html, /배송대행업체에 제공/);
  assert.doesNotMatch(html, /도매매|위탁판매 상품입니다/);
  const s = buildOverseasDraft(STOCK());
  assert.ok(s.ok);
  const sh = renderDraft(s.draft, { policy: { initialFee: 3000, returnFee: 3000, outboundDays: 2, phone: null } }).html;
  assert.match(sh, /직접 수입해 국내 창고에서 출고/);
  assert.match(sh, /2일 안에 국내 창고에서 출고/);
  assert.doesNotMatch(sh, /도매매|개인통관고유부호/);
});

test("공급원 스냅샷 — 구매대행 판매 한 건 개수 고정 · 사입 입고 수량이 판매 가능 수량 · 원가 미입력이면 원가 장부를 안 쓴다", () => {
  const p = buildOverseasDraft(PROXY());
  assert.ok(p.ok);
  const ps = overseasSnapshot(p.draft, 3000);
  assert.ok(ps.ok);
  assert.equal(ps.snap.imageReusable, false);
  assert.equal(ps.snap.imageAckRequired, true);
  assert.equal(ps.snap.countryName, null, "출발국은 원산지가 아니다");
  assert.deepEqual(ps.snap.shipping(1), { ok: true, fee: 0, outbound: 6000, note: ps.snap.shipping(1).ok ? (ps.snap.shipping(1) as { note: string }).note : "" });
  assert.equal(ps.snap.shipping(2).ok, false);
  assert.deepEqual(ps.snap.cost, { ok: true, cost: 10_691, basis: ps.snap.cost.ok ? ps.snap.cost.basis : "" });
  assert.equal(ps.snap.outbound.days, 10);

  const s = buildOverseasDraft(STOCK({}, { stockQty: 40 }));
  assert.ok(s.ok);
  const ss = overseasSnapshot(s.draft, 3000);
  assert.ok(ss.ok);
  assert.equal(ss.snap.inventory, 40);
  assert.equal(ss.snap.outbound.days, 2);
  assert.equal((ss.snap.shipping(3) as { fee: number }).fee, 3000);

  const missing = buildOverseasDraft(PROXY({}, { forwarderKrw: null }));
  assert.ok(missing.ok);
  assert.equal(missing.source.cost.shippingMissing, true);
  const ms = overseasSnapshot(missing.draft, 3000);
  assert.ok(ms.ok);
  assert.equal(ms.snap.cost.ok, false);
  assert.match(missing.reviewNote, /🔴 원가 미입력/);

  assert.equal(overseasSnapshot({ ...p.draft, overseas: null }, 3000).ok, false);
});

test("초안 요청 본문 — 동일상품 주소·가격 필수 · 숫자 범위 · 기본 출고 소요일(구매대행 10 · 사입 2)", () => {
  assert.equal(parseOverseasDraftReq({ mode: "overseas_proxy", same: { url: "ftp://x", price: 1000 } }).ok, false);
  assert.equal(parseOverseasDraftReq({ mode: "domestic", same: SAME }).ok, false);
  const ok = parseOverseasDraftReq({ mode: "overseas_proxy", same: { ...SAME, reviewCount: "" }, inputs: { forwarderKrw: "6000", unitsPerOrder: 2 } });
  assert.ok(ok.ok);
  assert.equal(ok.req.same.reviewCount, null);
  assert.equal(ok.req.inputs.forwarderKrw, 6000);
  assert.equal(ok.req.inputs.unitsPerOrder, 2);
  assert.equal(ok.req.inputs.outboundDays, 10);
  const st = parseOverseasDraftReq({ mode: "overseas_stock", same: SAME });
  assert.ok(st.ok);
  assert.equal(st.req.inputs.outboundDays, 2);
  assert.equal(parseOverseasDraftReq({ mode: "overseas_stock", same: SAME, inputs: { outboundDays: 0 } }).ok, false);
  assert.equal(parseOverseasDraftReq({ mode: "overseas_stock", same: SAME, inputs: { freightKrw: -1 } }).ok, false);
});

test("스키마 — 옛 product_draft 에 sourcing_mode·overseas_json 을 가산 · 두 번 돌려도 같다 · 옛 행은 domestic · 해외 초안 저장·읽기 왕복", () => {
  const db = new DatabaseSync(":memory:");
  // 열 가산 전 모양(2026-10-10 이전 — registration_json 도 없음)
  db.exec(`CREATE TABLE product_draft (
    id TEXT PRIMARY KEY, keyword TEXT NOT NULL, title TEXT NOT NULL, supply_source TEXT NOT NULL, supply_no TEXT NOT NULL,
    supply_url TEXT NOT NULL, supply_cost INTEGER NOT NULL, price_basis TEXT NOT NULL, price_low INTEGER NOT NULL, price_mid INTEGER NOT NULL,
    price_high INTEGER NOT NULL, price_floor INTEGER NOT NULL, margin_rate REAL, evidence_json TEXT NOT NULL, sections_json TEXT,
    status TEXT NOT NULL DEFAULT 'draft', review_notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, reviewed_at TEXT)`);
  db.prepare("INSERT INTO product_draft(id,keyword,title,supply_source,supply_no,supply_url,supply_cost,price_basis,price_low,price_mid,price_high,price_floor,evidence_json,created_at,updated_at) VALUES('old@1','k','t','도매매','1','u',1000,'floor',1,1,1,1,?,'2026-01-01','2026-01-01')")
    .run(JSON.stringify({ matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-01-01" }));
  ensureSourcingSchema(db);
  ensureSourcingSchema(db);
  const cols = (db.prepare("PRAGMA table_info(product_draft)").all() as { name: string; dflt_value: string | null; notnull: number }[]);
  const mode = cols.find((c) => c.name === "sourcing_mode");
  assert.ok(mode && cols.some((c) => c.name === "overseas_json") && cols.some((c) => c.name === "registration_json"));
  assert.equal(mode.notnull, 1);
  assert.equal(mode.dflt_value, "'domestic'");
  assert.equal(cols.filter((c) => c.name === "sourcing_mode").length, 1);
  assert.equal(readDraft(db, "old@1")?.sourcingMode, "domestic");
  assert.equal(readDraft(db, "old@1")?.overseas, null);

  const r = buildOverseasDraft(PROXY());
  assert.ok(r.ok);
  assert.deepEqual(saveDraft(db, r.draft), { saved: true, reason: null });
  const back = readDraft(db, r.draft.id)!;
  assert.equal(back.sourcingMode, "overseas_proxy");
  assert.equal(back.overseas?.itemId, "123456");
  assert.equal(back.overseas?.cost.perSaleKrw, 10_691);
  assert.equal(back.supplyUrl, ITEM.url, "해외 매입처 주소는 도매꾹 주소로 바꾸지 않는다");
  db.close();
});

test("구매대행 + KC 표시 — 초안 고지는 번호 자리표시, 사양 KC 칸 번호로 미리보기·전송이 같은 문장을 그린다", () => {
  const r = buildOverseasDraft(PROXY({ verdict: { hits: [hit("cert-electric", "CERT")], reason: null } }, { kcMarked: true }));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.match(r.source.legal.notice!.at(-1)!, /\(번호 확인 필요\)/);
  const filled = renderDraft(r.draft, { spec: { kcCert: "HU07001-20001" } }).html;
  assert.match(filled, /KC 도안 및 인증\(신고\)번호 HU07001-20001/);
  assert.doesNotMatch(filled, /번호 확인 필요/);
  // 같은 입력이면 같은 해시 — 미리보기(등록 화면 사양)와 등록(create 사양)이 같은 문장
  assert.equal(renderDraft(r.draft, { spec: { kcCert: "HU07001-20001" } }).htmlDigest, renderDraft(r.draft, { spec: { kcCert: "HU07001-20001" } }).htmlDigest);
  // 저장된 등록 입력의 KC 번호도 등록 준비 값(overseasRegisterView)에 채운다
  const v = overseasRegisterView({ ...r.draft, registration: { ...(r.draft.registration ?? {}), spec: { kcCert: "HU07001-20001" } } as never })!;
  assert.ok(v.notices.some((n) => n.includes("HU07001-20001")));
});
