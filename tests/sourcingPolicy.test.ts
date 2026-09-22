import test from "node:test";
import assert from "node:assert/strict";
import {
  KEYWORD_POLICY,
  PRODUCT_MARGIN_POLICY,
  keywordSupplyState,
  minMarginRateFor,
  newListingViability,
} from "../lib/sourcingPolicy.ts";

test("키워드는 넓게 유입하고 공급으로 통과/보류/제외를 나눈다", () => {
  assert.equal(KEYWORD_POLICY.intakeMinMonthlyQc, 1_000);
  assert.equal(keywordSupplyState(3_000, 20), "confirmed");
  assert.equal(keywordSupplyState(1_500, 50), "confirmed");
  assert.equal(keywordSupplyState(12_000, 12), "candidate");
  assert.equal(keywordSupplyState(12_000, 0), "rejected");
});

test("상품 마진선 — 최소는 판매 방식별(위탁 10% · 사입 15% · 해외 15%), 우선검토 15%, 강한 수익 20%", () => {
  assert.deepEqual(PRODUCT_MARGIN_POLICY, {
    minimum: 0.10,
    minimumDome: 0.15,
    minimumOverseas: 0.15,
    priority: 0.15,
    strong: 0.20,
    minimumUnitProfitKrw: 1_000,
  });
  assert.equal(minMarginRateFor("supply"), 0.10);
  assert.equal(minMarginRateFor("dome"), 0.15);
  assert.equal(minMarginRateFor("overseas"), 0.15);
});

test("신규등록은 표본 8개와 판매흔적을 확보해야 strong/viable 이다", () => {
  assert.equal(newListingViability({ sampleN: 8, soldSamples: 2, floor: 9_000, median: 10_000, p75: 12_000, hasPriceHint: true }), "strong");
  assert.equal(newListingViability({ sampleN: 8, soldSamples: 1, floor: 11_000, median: 10_000, p75: 12_000, hasPriceHint: true }), "viable");
  assert.equal(newListingViability({ sampleN: 7, soldSamples: 3, floor: 9_000, median: 10_000, p75: 12_000, hasPriceHint: true }), "watch");
  assert.equal(newListingViability({ sampleN: 10, soldSamples: 4, floor: 13_000, median: 10_000, p75: 12_000, hasPriceHint: true }), "uncompetitive");
});
