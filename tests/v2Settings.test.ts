import assert from "node:assert/strict";
import test from "node:test";

import { groupsOf, parseKeys, parseOutboundShippingFee, parseTarget } from "../app/api/v2/_lib/settings.ts";
import { EDITABLE_ENV_KEYS } from "../lib/env.ts";

test("키 그룹 — 편집 가능한 키를 빠짐없이 한 번씩, 상태는 받은 함수 그대로(값 없음)", () => {
  const groups = groupsOf((k) => (k === "COUPANG_VENDOR_ID" ? "설정됨 · 8자" : null), () => 0);
  const keys = groups.flatMap((g) => g.fields.map((f) => f.key));
  assert.deepEqual([...keys].sort(), [...EDITABLE_ENV_KEYS].sort());
  assert.equal(new Set(keys).size, keys.length);
  const vendor = groups.flatMap((g) => g.fields).find((f) => f.key === "COUPANG_VENDOR_ID");
  assert.equal(vendor?.state, "설정됨 · 8자");
  assert.ok(!JSON.stringify(groups).includes("secret-value"));
});

test("키 저장 — 모르는 키 거절 · 빈칸 무시 · 줄바꿈 거절 · 넣으면서 지우기 거절", () => {
  assert.deepEqual(parseKeys({ values: { COUPANG_VENDOR_ID: " A123 ", EXA_API_KEY: "" } }), { ok: true, values: { COUPANG_VENDOR_ID: "A123" }, clear: [] });
  const bad = parseKeys({ values: { HOME: "x" } });
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.reason, /HOME/);
  assert.equal(parseKeys({ values: { EXA_API_KEY: "a\nb" } }).ok, false);
  assert.equal(parseKeys({ values: { EXA_API_KEY: "a" }, clear: ["EXA_API_KEY"] }).ok, false);
  assert.deepEqual(parseKeys({ values: {}, clear: ["SERPAPI_API_KEY"] }), { ok: true, values: {}, clear: ["SERPAPI_API_KEY"] });
  assert.equal(parseKeys({ values: { EXA_API_KEY: "  " } }).ok, false, "바꿀 값이 없다");
});

test("목표 — 범위·표기", () => {
  assert.deepEqual(parseTarget("10,000,000원"), { ok: true, value: 10_000_000 });
  assert.equal(parseTarget(0).ok, false);
  assert.equal(parseTarget("abc").ok, false);
});

test("사입 출고 택배비 — 0 ~ 100,000원 정수 · 표기 허용 · 빈칸·소수·범위 밖 거절", () => {
  assert.deepEqual(parseOutboundShippingFee("3,000원"), { ok: true, value: 3_000 });
  assert.deepEqual(parseOutboundShippingFee(0), { ok: true, value: 0 }, "0 은 택배비 없음이라는 선택");
  assert.equal(parseOutboundShippingFee("").ok, false);
  assert.equal(parseOutboundShippingFee(null).ok, false);
  assert.equal(parseOutboundShippingFee(2500.5).ok, false);
  assert.equal(parseOutboundShippingFee(100_001).ok, false);
  assert.equal(parseOutboundShippingFee(-1).ok, false);
});
