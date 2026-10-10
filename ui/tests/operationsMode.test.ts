import assert from "node:assert/strict";
import test from "node:test";
import { modeOfListing, modeOfVendorSku, stockKeyOf } from "../src/lib/api/contract/operations.ts";

test("판매자 상품코드 접두어로 매입 방식을 정한다", () => {
  assert.equal(modeOfVendorSku("OVS-P-1688-123456-01@2"), "overseas_proxy");
  assert.equal(modeOfVendorSku("OVS-S-taobao-9"), "overseas_stock");
  assert.equal(modeOfVendorSku("DOMEGGOOK-123-01@3"), "domestic");
});

test("모르는 코드는 국내로 간주하지 않는다", () => {
  assert.equal(modeOfVendorSku("MY-OWN-1"), null);
  assert.equal(modeOfVendorSku(null), null);
  assert.equal(modeOfVendorSku(""), null);
});

test("장부에 방식이 없으면 옛 도매 등록분이다", () => {
  assert.equal(modeOfListing({}), "domestic");
  assert.equal(modeOfListing({ sourcingMode: "overseas_stock" }), "overseas_stock");
});

test("재고 키 — 묶음 개수를 떼고 플랫폼은 소문자, 사입이 아니면 null", () => {
  assert.equal(stockKeyOf("OVS-S-Taobao-9@3"), "OVS-S-taobao-9");
  assert.equal(stockKeyOf("OVS-S-1688-123456"), "OVS-S-1688-123456");
  assert.equal(stockKeyOf("OVS-S-1688-123-01@2"), "OVS-S-1688-123", "옵션 키도 뗀다(상품 단위)");
  assert.equal(stockKeyOf("OVS-P-1688-123456"), null);
  assert.equal(stockKeyOf("DOMEGGOOK-1@2"), null);
  assert.equal(stockKeyOf(undefined), null);
});

import { localPhone, modeCounts, modeFrom, nextStage, ordersHref, parseKrw, prevStage, splitCustomsWarnings, viewFrom } from "../src/lib/orders/modes.ts";
import { checkLot, checkReorder, daysText, salesText, summarize } from "../src/lib/stock/stock.ts";

test("주문 화면 방식·탭 — 주소에서 읽고, 방식마다 첫 탭이 다르다", () => {
  assert.equal(modeFrom("overseas_proxy"), "overseas_proxy");
  assert.equal(modeFrom("xx"), "all");
  assert.equal(viewFrom(null, "overseas_proxy"), "proxy");
  assert.equal(viewFrom("proxy", "domestic"), "approve", "구매대행이 아니면 보드 탭이 없다");
  assert.equal(viewFrom(null, "overseas_stock"), "invoice");
  assert.equal(viewFrom("return", "overseas_stock"), "return");
  assert.equal(viewFrom("invoice", "domestic"), "invoice", "홈의 도매 발주 링크(?mode=domestic&tab=invoice)");
  assert.equal(viewFrom("invoice", "overseas_stock"), "invoice", "홈의 사입 출고 링크(?mode=overseas_stock&tab=invoice)");
  assert.equal(ordersHref("/v2/orders", "overseas_proxy", "proxy"), "/v2/orders?mode=overseas_proxy");
  assert.equal(ordersHref("/v2/orders", "overseas_proxy", "invoice"), "/v2/orders?mode=overseas_proxy&tab=invoice");
  assert.equal(ordersHref("/v2/orders", "all", "approve"), "/v2/orders");
});

test("방식 건수 — 상품코드로 나누고, 모르는 코드는 전체에만", () => {
  const rows = [{ vendorSku: "DOMEGGOOK-1" }, { vendorSku: "OVS-P-1688-1" }, { vendorSku: null }, { vendorSku: "OVS-S-1688-2@2" }];
  const c = modeCounts(rows.slice(0, 2) as never, rows.slice(2) as never);
  assert.deepEqual(c, { all: 4, domestic: 1, overseas_proxy: 1, overseas_stock: 1 });
  assert.equal(modeCounts(null, []).all, null);
});

test("구매대행 단계 · 실결제액 · 통관 전화", () => {
  assert.equal(nextStage("todo")?.stage, "bought");
  assert.equal(nextStage("shipped"), null);
  assert.equal(prevStage("todo"), null);
  assert.equal(prevStage("warehouse"), "bought");
  assert.equal(prevStage("canceled"), "todo");
  assert.deepEqual(parseKrw("18,400원"), { ok: true, value: 18400 });
  assert.deepEqual(parseKrw(""), { ok: true, value: null });
  assert.equal(parseKrw("12.5").ok, false);
  assert.equal(localPhone("+82-10-1111-2222"), "010-1111-2222");
  assert.equal(localPhone("+1 555 0100"), "+1 555 0100");
  const w = splitCustomsWarnings(["통관부호 없음", "...(2026-02-02~) 안내"]);
  assert.deepEqual([w.problems.length, w.notes.length], [1, 1]);
});

test("사입 재고 — 요약·표기·입력 검사", () => {
  const s = summarize([
    { status: "out", capital: 0, inbound: 0 },
    { status: "ok", capital: 1000, inbound: 60 },
    { status: "unknown", capital: null, inbound: 0 },
  ] as never);
  assert.deepEqual([s.skus, s.capital, s.capitalUnknown, s.inbound, s.counts.out], [3, 1000, 1, 60, 1]);
  assert.equal(salesText(null), "모름");
  assert.equal(salesText(0.1), "30일 3개");
  assert.equal(salesText(1.4), "하루 1.4개");
  assert.equal(daysText({ onHand: 0, daysLeft: null, dailySales: 1 }), "0일");
  const d = { kind: "adjust" as const, qty: "-2", unitCost: "", note: "", fromLotId: null };
  assert.equal(checkLot("OVS-S-1688-1", d).ok, false, "조정은 사유 필수");
  const ok = checkLot("OVS-S-1688-1", { ...d, note: "파손" });
  assert.ok(ok.ok && ok.req.qty === -2);
  const rec = checkLot("OVS-S-1688-1", { kind: "received", qty: "48", unitCost: "2,900", note: "", fromLotId: 3 });
  assert.ok(rec.ok && rec.req.fromLotId === 3 && rec.req.unitCost === 2900);
  assert.equal(checkLot("OVS-S-1688-1", { kind: "ordered", qty: "0", unitCost: "", note: "", fromLotId: null }).ok, false);
  assert.equal(checkReorder("20").ok, true);
  assert.equal(checkReorder("-1").ok, false);
});
