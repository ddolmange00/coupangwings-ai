import assert from "node:assert/strict";
import test from "node:test";
import { last30Of, payoutRows, taxOf, taxWindow } from "../app/api/v2/_lib/results.ts";

/** S12 #51·#52 — 실효 수수료율 분모 · 지급 정렬 · 분기 30일 상한 */

test("30일 매출 · 실효 수수료율(매출 0 이면 null)", () => {
  const r = last30Of([{ saleAmount: 10000, serviceFee: 1000, serviceFeeVat: 100, settlementAmount: 8900 }, { salePrice: 5000, quantity: 2, serviceFee: 500 }]);
  assert.equal(r.sales, 20000);
  assert.equal(r.feeRate, 0.08);
  assert.equal(r.rows, 2);
  assert.equal(last30Of([]).feeRate, null);
});

test("지급 — 지급일 최근 먼저, 상태어", () => {
  const rows = payoutRows([{ paymentDate: "2026-08-10", status: "DONE", finalAmount: 1 }, { paymentDate: "2026-09-10", status: "SUBJECT" }]);
  assert.deepEqual(rows.map((r) => `${r.paymentDate}:${r.status}`), ["2026-09-10:지급 예정", "2026-08-10:지급 완료"]);
});

test("분기 구간 — 30일 상한이면 잘렸다고 적는다, 매출 부가세 = 매출 ÷ 11", () => {
  const w = taxWindow(new Date(2026, 8, 24));
  assert.equal(w.quarter, 3);
  assert.equal(w.truncated, true);
  assert.equal(taxWindow(new Date(2026, 9, 10)).truncated, false);
  const t = taxOf([{ recognitionDate: "2026-09-01", saleAmount: 11000, serviceFeeVat: 100 }]);
  assert.equal(t.salesVat, 1000);
  assert.equal(t.inputVat, 100);
  assert.equal(t.quarters[0]?.quarter, "2026 3분기");
});
