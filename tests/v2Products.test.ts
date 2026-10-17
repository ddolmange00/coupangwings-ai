import assert from "node:assert/strict";
import test from "node:test";
import { buildProductRows, countsOf, matchesFilter, matchesMode, modeCountsOf, productIdFromPath, registrationDetail, registrationIndex, writesFor } from "../app/api/v2/_lib/products.ts";

/** S9·S10 모양 — 한 번만 · 노출제한·경보·하한 열 · 등록 경로·등록자 · 쓰기 기록 */

const log = [
  { at: "2026-09-20T01:00:00Z", action: "product-create", worker: "민수", target: "5001", result: "attempt" as const, before: { market: "supply", title: "수저통", sellPrice: 12000, costPrice: 5000, shippingFee: 3000, categoryCode: 7890, draftId: "supply:5001@x", requestApproval: false } },
  { at: "2026-09-20T01:00:05Z", action: "product-create", worker: "민수", target: "5001", result: "ok" as const, before: { market: "supply", title: "수저통", sellPrice: 12000, costPrice: 5000, shippingFee: 3000, categoryCode: 7890, draftId: "supply:5001@x", requestApproval: false }, extra: { sellerProductId: "900" } },
  { at: "2026-09-21T01:00:00Z", action: "item-price", worker: "대표", target: "77", result: "attempt" as const, before: { price: 13000, force: false } },
  { at: "2026-09-21T01:00:02Z", action: "item-price", worker: "대표", target: "77", result: "fail" as const, reason: "쿠팡 400" },
  { at: "2026-09-22T01:00:00Z", action: "item-quantity", worker: "대표", target: "77", result: "attempt" as const, before: { quantity: 5 } },
  { at: "2026-09-22T01:00:00Z", action: "item-stop", worker: "대표", target: "999", result: "ok" as const },
];

test("상품 표 — 같은 상품 한 번 · 노출제한 유형 · 경보 · 하한 · 원가 · 등록 경로", () => {
  const rows = buildProductRows({
    products: [{ sellerProductId: 900, sellerProductName: "수저통", statusName: "승인완료" }, { sellerProductId: 900, sellerProductName: "수저통" }, { sellerProductId: 901, sellerProductName: "외부 상품" }, {}],
    violations: [{ code: "MOTA_V2", label: "필수 구매옵션 미입력", severity: "노출제한", ids: new Set(["901"]) }, { code: "ATTR", label: "옵션 수정 필요", severity: "노출낮음", ids: new Set(["900"]) }],
    openAlerts: [{ coupang_product_id: null, dome_no: "5001", kind: "soldout", detail: "재고 0", created_at: "2026-09-23" }],
    listings: [{ coupang_product_id: "900", dome_no: "5001", market: "supply", name: "수저통", registered_at: "2026-09-20" }],
    costs: { "900": { cost: 5000, shipping: 0, updatedAt: "" } },
    registrations: registrationIndex(log),
    floor: (key) => (key === "900" ? { status: "below", floor: 13000, price: 12000, reason: "하한 미달" } : { status: "unknown", floor: null, price: null, reason: "판매가를 확인하지 못했습니다" }),
  });
  assert.deepEqual(rows.map((r) => r.sellerProductId), ["900", "901"]);
  const [a, b] = rows;
  assert.equal(a?.alerts, 1, "경보는 원상품 번호로도 잇는다");
  assert.match(a?.alertLabel ?? "", /품절/);
  assert.deepEqual(a?.registration, { via: "app", by: "민수", at: "2026-09-20T01:00:05Z", draftId: "supply:5001@x" });
  assert.equal(a?.costSet, true);
  assert.equal(b?.registration.via, "external");
  assert.equal(b?.floor.reason, "판정 불가 — 목록 응답에 판매가 없음");
  assert.deepEqual(countsOf(rows), { all: 2, blocked: 1, alert: 1, belowFloor: 1, priceCheck: 0, rejected: 0 });
  assert.equal(a?.chip, "approved", "승인완료 + 노출낮음(노출제한 아님) = 승인완료");
  assert.equal(a?.check, null, "점검 기록을 넘기지 않으면 null");
  assert.equal(matchesFilter(a!, "blocked"), false, "노출낮음은 노출제한 필터에 들지 않는다");
  assert.equal(a?.mode, "domestic", "장부에 방식이 없으면 옛 도매 등록분 — 국내 위탁");
  assert.equal(b?.mode, null, "장부에 없는 상품은 방식 모름(국내로 간주하지 않는다)");
});

test("방식 탭 — 장부의 매입 방식으로 나누고, 장부에 없으면 방식 모름 · 해외 장부의 빈 원상품 번호로 경보를 잇지 않는다", () => {
  const rows = buildProductRows({
    products: [{ sellerProductId: 1 }, { sellerProductId: 2 }, { sellerProductId: 3 }, { sellerProductId: 4 }],
    violations: [],
    openAlerts: [{ coupang_product_id: null, dome_no: "", kind: "soldout", detail: null, created_at: "2026-10-10" }],
    listings: [
      { coupang_product_id: "1", dome_no: "5001", market: "supply", name: "a", registered_at: "x", sourcingMode: "domestic" },
      { coupang_product_id: "2", dome_no: "", market: "1688", name: "b", registered_at: "x", sourcingMode: "overseas_proxy" },
      { coupang_product_id: "3", dome_no: "", market: "taobao", name: "c", registered_at: "x", sourcingMode: "overseas_stock" },
    ],
    costs: {},
    registrations: new Map(),
    floor: () => ({ status: "unknown", floor: null, price: null, reason: "" }),
  });
  assert.deepEqual(rows.map((r) => r.mode), ["domestic", "overseas_proxy", "overseas_stock", null]);
  assert.deepEqual(rows.map((r) => r.alerts), [0, 0, 0, 0]);
  assert.deepEqual(modeCountsOf(rows), { all: 4, domestic: 1, overseas_proxy: 1, overseas_stock: 1, unknown: 1 });
  assert.equal(matchesMode(rows[3]!, "unknown"), true);
  assert.equal(matchesMode(rows[3]!, "domestic"), false);
});

test("등록 이력 — 원천·등록자·초안, 기록 없으면 null", () => {
  const d = registrationDetail("900", registrationIndex(log), [{ coupang_product_id: "900", dome_no: "5001", market: "supply", name: "수저통", registered_at: "2026-09-20" }]);
  assert.equal(d?.by, "민수");
  assert.equal(d?.domeNo, "5001");
  assert.equal(d?.sourceUrl, "https://domeme.domeggook.com/s/5001", "위탁(도매매) 상품은 도매매 원문 — 도매꾹 주소는 사입가 화면이다");
  assert.equal(d?.sellPrice, 12000);
  assert.equal(d?.draftId, "supply:5001@x");
  assert.equal(registrationDetail("1", registrationIndex(log), []), null);
});

test("쓰기 기록 — 결과가 있으면 결과만(시도의 변경값을 붙여), 결과 없는 시도는 그대로, 남의 옵션은 빼고", () => {
  const w = writesFor(log, "900", ["77"]);
  assert.deepEqual(w.map((x) => `${x.action}:${x.result}:${x.detail ?? ""}`), ["재고 변경:attempt:5개", "판매가 변경:fail:13,000원", "상품 등록:ok:판매가 12,000원"]);
  assert.equal(w[1]?.reason, "쿠팡 400");
});

test("경로의 상품ID — 숫자만", () => {
  assert.equal(productIdFromPath("/api/v2/products/123/items/9"), "123");
  assert.equal(productIdFromPath("/api/v2/products/abc"), null);
});

test("등록 상태 칩 · 가격 점검 필터 · 반려 필터 · 승인요청 쓰기 기록", () => {
  const rows = buildProductRows({
    products: [
      { sellerProductId: 1, statusName: "승인반려" },
      { sellerProductId: 2, statusName: "승인완료" },
      { sellerProductId: 3, statusName: "임시저장" },
    ],
    violations: [{ code: "MOTA_V2", label: "필수 구매옵션 미입력", severity: "노출제한", ids: new Set(["2"]) }],
    openAlerts: [],
    listings: [],
    costs: {},
    registrations: new Map(),
    floor: () => ({ status: "unknown", floor: null, price: null, reason: "" }),
    checks: new Map([["3", { needsPrice: true, priceAction: "raise" as const, priceHeadline: "최소마진 미달 — 올림", rejectReason: null, checkedAt: "2026-10-11T00:00:00Z", sale: null, catalogWarning: null }]]),
  });
  assert.deepEqual(rows.map((r) => r.chip), ["rejected", "limited", "draft"]);
  assert.equal(matchesFilter(rows[0]!, "rejected"), true);
  assert.equal(matchesFilter(rows[2]!, "priceCheck"), true);
  assert.equal(matchesFilter(rows[1]!, "priceCheck"), false);
  assert.equal(countsOf(rows).priceCheck, 1);
  const w = writesFor(
    [
      { at: "2026-10-11T01:00:00Z", action: "product-approval-request", worker: "민수", target: "3", result: "attempt", before: { statusName: "임시저장" } },
      { at: "2026-10-11T01:00:01Z", action: "product-approval-request", worker: "민수", target: "3", result: "ok" },
    ],
    "3",
    [],
  );
  assert.equal(w.length, 1);
  assert.equal(w[0]?.action, "승인요청");
  assert.equal(w[0]?.result, "ok");
});
