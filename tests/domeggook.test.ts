import assert from "node:assert/strict";
import test from "node:test";
import { imageUrlsFromHtml, parseDeliFee, parsePrice, shippingFromDeli } from "../lib/domeggook.ts";

test("도매꾹 계단가는 숫자를 이어 붙이지 않고 최소 수량 단가를 쓴다", () => {
  const result = parsePrice("1+9700|20+9650|40+9500");
  assert.equal(result.price, 9_700);
  assert.deepEqual(result.tiers, [
    { qty: 1, price: 9_700 },
    { qty: 20, price: 9_650 },
    { qty: 40, price: 9_500 },
  ]);
});

test("🔴 상세 배송비 — 고정·수량별비례·수량별차등 셋 다 1건 주문 배송비를 읽고, 모르는 형식은 null 이다 (실상품 원문 2026-09-05)", () => {
  assert.equal(parseDeliFee({ type: "고정배송비", fee: 3000 }), 3_000);
  assert.equal(parseDeliFee({ type: "고정배송비", fee: "2500" }), 2_500);
  assert.equal(parseDeliFee({ type: "수량별비례", tbl: "300+3000|300+3000" }), 3_000, "옛 파서는 이걸 0(무료)로 읽었다");
  assert.equal(parseDeliFee({ type: "수량별차등", tbl: "1+3000|100+3000" }), 3_000);
  assert.equal(parseDeliFee({ type: "무료배송" }), 0);
  assert.equal(parseDeliFee({ type: "착불", tbl: "??" }), null, "못 읽으면 0 이 아니라 null — 호출부가 실패로 올린다");
  assert.equal(parseDeliFee({}), null);
});

test("🔴 상세 이미지 추출은 따옴표 종류를 가리지 않는다 — 홑따옴표 HTML 이 0장으로 나와 사진 없는 초안이 나갔다(53971425)", () => {
  const html = `<div style="text-align : center;"> <img src='https://gi.esmplus.com/pkei7000/RD_0262/RD_0262_DETAIL.jpg' /><!--SEP--><br>` +
    `<img src="https://cdn1.domeggook.com/a.jpg"><IMG SRC=https://x.com/b.png alt=x><img src="//cdn.x.com/c.jpg"><img src="data:image/png;base64,AAA">` +
    `<img src='https://gi.esmplus.com/pkei7000/RD_0262/RD_0262_DETAIL.jpg'>`;
  assert.deepEqual(imageUrlsFromHtml(html), [
    "https://gi.esmplus.com/pkei7000/RD_0262/RD_0262_DETAIL.jpg",
    "https://cdn1.domeggook.com/a.jpg",
    "https://x.com/b.png",
    "https://cdn.x.com/c.jpg",
  ]);
});

test("🔴 무료배송은 셀이 null 이거나 fee 없는 고정배송비여도 0원·S 다 — 실상품 12건 원문(2026-09-06), 옛 파서는 '형식 모름'으로 버렸다", () => {
  assert.deepEqual(shippingFromDeli({ method: "택배", pay: "무료배송", supply: null }), { fee: 0, bearer: "S" });
  assert.deepEqual(shippingFromDeli({ pay: "무료배송", supply: { type: "고정배송비" } }), { fee: 0, bearer: "S" });
  assert.deepEqual(shippingFromDeli({ pay: "판매자(무료배송)", supply: { type: "고정배송비", fee: 3000 } }), { fee: 0, bearer: "S" });
  assert.deepEqual(shippingFromDeli({ pay: "선결제", supply: { type: "고정배송비", fee: "3000" } }), { fee: 3_000, bearer: "P" });
  assert.deepEqual(shippingFromDeli({ pay: "구매자(선불,착불)선택", supply: { type: "수량별비례", tbl: "30+3000|30+3000" } }), { fee: 3_000, bearer: "C" });
  assert.deepEqual(shippingFromDeli({ pay: "선결제", supply: { type: "고정배송비" } }), { fee: null, bearer: "P" }, "유료인데 액수가 없으면 여전히 모름이다");
});
