import assert from "node:assert/strict";
import test from "node:test";
import { imageUrlsFromHtml, parseDeliFee, parsePrice, parseSupplyOptions, shippingFromDeli } from "../lib/domeggook.ts";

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

// 실측(2026-09-26) getItemView selectOpt 원문 모양 — 49959915 클립보드(단일 단계) · 44642098 티셔츠(두 단계)
const CLIP_COLORS = ["블루", "화이트", "핑크", "그린", "네이비", "블랙"];
const CLIP = JSON.stringify({
  type: "combination",
  optSort: "DA",
  set: [{ opts: CLIP_COLORS, domPrice: CLIP_COLORS.map(() => "0"), name: "색상", changeKey: CLIP_COLORS.map(() => "0") }],
  orgSet: [{ opts: CLIP_COLORS, name: "색상" }],
  data: Object.fromEntries(
    CLIP_COLORS.map((c, i) => [
      `0${i}`,
      { name: c, dom: "1", domPrice: "0", sup: "1", sam: "0", samPrice: "0", supPrice: i === 5 ? "300" : "0", qty: i === 0 ? "9427" : "100", hid: "0" },
    ]),
  ),
});
const TEE_COLORS = ["네이비", "아이보리", "그레이", "블랙"];
const TEE_SIZES = ["95(115)", "100(120)", "105(125)", "110(130)"];
const teeData: Record<string, Record<string, string>> = {};
for (const [ci, c] of TEE_COLORS.entries()) {
  for (const [si, z] of TEE_SIZES.entries()) {
    const key = `0${ci}_0${si}`;
    teeData[key] = { name: `${c}/${z}`, dom: "1", domPrice: "0", sup: "1", supPrice: "0", qty: "20", hid: "0" };
  }
}
teeData["00_00"] = { name: "네이비/95(115)", dom: "1", domPrice: "0", sup: "1", supPrice: "0", qty: "0", hid: "1" };
teeData["03_03"] = { ...teeData["03_03"], dom: "0", domPrice: "1000" };
const TEE = JSON.stringify({ type: "combination", set: [{ name: "컬러", opts: TEE_COLORS }, { name: "사이즈", opts: TEE_SIZES }], data: teeData });

test("🔴 매입처 옵션 — 단일 단계(클립보드 6색): 키·값·이름·추가금·재고·판매 가능을 시장 칸으로 읽는다", () => {
  const r = parseSupplyOptions(CLIP, "supply");
  assert.equal(r.error, null);
  assert.deepEqual(r.options?.sets, [{ name: "색상", values: CLIP_COLORS }]);
  assert.equal(r.options?.items.length, 6);
  assert.deepEqual(r.options?.items[0], { key: "00", values: ["블루"], label: "블루", addPrice: 0, stock: 9427, sellable: true, hidden: false });
  assert.equal(r.options?.items[5].addPrice, 300, "위탁 = supPrice");
  assert.equal(parseSupplyOptions(CLIP, "dome").options?.items[5].addPrice, 0, "사입 = domPrice");
});

test("🔴 매입처 옵션 — 두 단계(티셔츠 4색×4사이즈): 키 \"00_00\" 를 단계별 값으로 풀고 품절·숨김·시장별 판매 여부를 그대로 싣는다", () => {
  const r = parseSupplyOptions(TEE, "supply");
  assert.equal(r.error, null);
  assert.equal(r.options?.items.length, 16);
  assert.deepEqual(r.options?.items[0], { key: "00_00", values: ["네이비", "95(115)"], label: "네이비/95(115)", addPrice: 0, stock: 0, sellable: true, hidden: true });
  const last = r.options?.items[15];
  assert.deepEqual([last?.key, last?.values, last?.sellable], ["03_03", ["블랙", "110(130)"], true]);
  const dome = parseSupplyOptions(TEE, "dome").options?.items[15];
  assert.deepEqual([dome?.sellable, dome?.addPrice], [false, 1000], "사입 = dom·domPrice");
});

test("🔴 매입처 옵션 — 깨진 JSON·모르는 type·set 과 안 맞는 키는 사유(옵션 없음으로 삼키지 않는다), 없음·조합 1개는 null", () => {
  const broken = parseSupplyOptions("{\"type\":\"combination\",", "supply");
  assert.equal(broken.options, null);
  assert.match(broken.error ?? "", /JSON 형식 오류/);
  const other = parseSupplyOptions(JSON.stringify({ type: "single", set: [], data: {} }), "supply");
  assert.equal(other.options, null);
  assert.match(other.error ?? "", /모르는 옵션 형식 type="single"/);
  const badKey = parseSupplyOptions(JSON.stringify({ type: "combination", set: [{ name: "색상", opts: ["a", "b"] }], data: { "00": { name: "a", sup: "1", supPrice: "0", qty: "1", hid: "0" }, "00_01": { name: "x", sup: "1", supPrice: "0", qty: "1", hid: "0" } } }), "supply");
  assert.match(badKey.error ?? "", /조합 키 "00_01" 가 옵션 단계 1개와 맞지 않습니다/);
  const outOfRange = parseSupplyOptions(JSON.stringify({ type: "combination", set: [{ name: "색상", opts: ["a"] }], data: { "00": { name: "a", sup: "1", supPrice: "0", qty: "1", hid: "0" }, "05": { name: "z", sup: "1", supPrice: "0", qty: "1", hid: "0" } } }), "supply");
  assert.match(outOfRange.error ?? "", /값 1개 밖/);
  const noQty = parseSupplyOptions(JSON.stringify({ type: "combination", set: [{ name: "색상", opts: ["a", "b"] }], data: { "00": { name: "a", sup: "1", supPrice: "0", hid: "0" }, "01": { name: "b", sup: "1", supPrice: "0", qty: "1", hid: "0" } } }), "supply");
  assert.match(noQty.error ?? "", /재고 qty=null/, "재고 칸이 없으면 0 으로 메우지 않는다");
  assert.deepEqual(parseSupplyOptions(undefined, "supply"), { options: null, error: null });
  assert.deepEqual(parseSupplyOptions("", "supply"), { options: null, error: null });
  const one = parseSupplyOptions(JSON.stringify({ type: "combination", set: [{ name: "색상", opts: ["a"] }], data: { "00": { name: "a", sup: "1", supPrice: "0", qty: "5", hid: "0" } } }), "supply");
  assert.deepEqual(one, { options: null, error: null }, "조합 1개는 옵션 없음");
});

test("🔴 매입처 옵션 — 조합 이름이 키 번호로 푼 값과 다르면(옵션 순서 기준 불일치) 옵션 등록을 막는다", () => {
  const swapped = parseSupplyOptions(JSON.stringify({ type: "combination", set: [{ name: "색상", opts: ["블루", "화이트"] }], data: { "00": { name: "화이트", sup: "1", supPrice: "0", qty: "1", hid: "0" }, "01": { name: "블루", sup: "1", supPrice: "0", qty: "1", hid: "0" } } }), "supply");
  assert.equal(swapped.options, null);
  assert.match(swapped.error ?? "", /이름 "화이트" 이 번호로 푼 값 "블루" 과 다릅니다/);
});
