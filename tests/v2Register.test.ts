import assert from "node:assert/strict";
import test from "node:test";
import { certOptions, parseRegister, rejection, reshapePrepare } from "../app/api/v2/_lib/register.ts";

/** #33·#35 어댑터 — 옛 등록 라우트 응답 ↔ v2 계약. 게이트 판단은 옛 라우트가 하고 여기서는 모양만 바꾼다. */

test("인증 유형 — NOT_REQUIRED·빈 값은 빼고 이름·필수 여부를 라벨로", () => {
  assert.deepEqual(
    certOptions([{ certificationType: "NOT_REQUIRED" }, { certificationType: "KC_SAFE", name: "안전인증", required: "MANDATORY" }, null, { name: "x" }]),
    [{ value: "KC_SAFE", label: "안전인증 · MANDATORY" }],
  );
});

test("등록 재료 — 매입가는 시장 구분을 따르고, 필수옵션 힌트를 붙인다", () => {
  const p = reshapePrepare("dome:3@x", {
    no: "3", market: "dome", title: "수저통", categoryCode: "7890", predictedCategory: { id: "7890", name: "수저통" }, categoryPredictionError: null,
    draft: { id: "dome:3@x", price: { mid: 12000 } },
    source: { priceSupply: 5000, priceDome: 4200, shippingFee: 3000, shippingBearer: "P", inventory: 40, apiModel: "", imageReusable: true, heroImage: "h.jpg", categoryPath: ["주방"] },
    vision: { spec: { modelNo: "K-3", madeIn: "중국", extra: { a: "b" }, brand: " " } },
    meta: { mandatoryAttributes: [{ attributeTypeName: "색상", exposureStandard: "EXPOSED" }, { attributeTypeName: "수량", basicUnit: "개" }], noticeGroups: ["주방용품"], certifications: [] },
    margin: null,
    blockers: ["도매꾹 재고 0"],
  });
  assert.equal(p.source.costPrice, 4200);
  assert.equal(p.sellPrice, 12000);
  assert.deepEqual(p.spec, { modelNo: "K-3", madeIn: "중국" }, "빈 칸·extra 는 싣지 않는다");
  assert.deepEqual(p.meta?.mandatoryAttributes, [{ name: "색상", hint: "EXPOSED" }, { name: "수량", hint: "단위 개" }]);
  assert.deepEqual(p.blockers, ["도매꾹 재고 0"]);
});

test("등록 본문 — 초안 id·카테고리·판매가·고시·승인요청 여부가 없으면 사유", () => {
  const good = { draftId: "a", categoryCode: "7890", sellPrice: 12000, noticeGroup: "주방용품", certificationType: "", requestApproval: false, spec: { modelNo: "K" }, attributes: [{ attributeTypeName: "색상", attributeValueName: "흰색" }] };
  const r = parseRegister(good);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.req.categoryCode, 7890);
    assert.equal(r.req.certificationType, "NOT_REQUIRED");
  }
  assert.equal(parseRegister({ ...good, draftId: "" }).ok, false);
  assert.equal(parseRegister({ ...good, sellPrice: 0 }).ok, false);
  assert.equal(parseRegister({ ...good, requestApproval: "yes" }).ok, false);
  assert.equal(parseRegister({ ...good, attributes: [{ attributeTypeName: 1 }] }).ok, false);
});

test("거절 결과 — 사유 원문·막힌 칸·보낸 본문을 그대로", () => {
  assert.deepEqual(rejection(400, { error: "원산지를 반드시 입력해야 합니다", field: "madeIn" }), { created: false, reason: "원산지를 반드시 입력해야 합니다", field: "madeIn", missing: [], payload: null, httpStatus: 400 });
  const r = rejection(502, { error: "쿠팡 400", payload: { a: 1 } });
  assert.deepEqual(r.payload, { a: 1 });
  assert.match(rejection(500, {}).reason, /HTTP 500/);
});
