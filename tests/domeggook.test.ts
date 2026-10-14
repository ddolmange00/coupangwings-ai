import assert from "node:assert/strict";
import test from "node:test";
import { imageUrlsFromHtml, parseDeliFee, parsePrice, parseSupplyOptions, shippingFromDeli, supplyDetail } from "../lib/domeggook.ts";
import { shippingForUnits } from "../lib/supplyCompare.ts";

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

/** 1건 배송비·부담 주체만 — 위탁 칸(예전 shippingFromDeli 가 늘 읽던 칸) */
const oneOrder = (deli: Record<string, unknown>) => {
  const r = shippingFromDeli(deli, "supply");
  return { fee: r.fee, bearer: r.bearer };
};

test("🔴 무료배송은 셀이 null 이거나 fee 없는 고정배송비여도 0원·S 다 — 실상품 12건 원문(2026-09-06), 옛 파서는 '형식 모름'으로 버렸다", () => {
  assert.deepEqual(oneOrder({ method: "택배", pay: "무료배송", supply: null }), { fee: 0, bearer: "S" });
  assert.deepEqual(oneOrder({ pay: "무료배송", supply: { type: "고정배송비" } }), { fee: 0, bearer: "S" });
  assert.deepEqual(oneOrder({ pay: "판매자(무료배송)", supply: { type: "고정배송비", fee: 3000 } }), { fee: 0, bearer: "S" });
  assert.deepEqual(oneOrder({ pay: "선결제", supply: { type: "고정배송비", fee: "3000" } }), { fee: 3_000, bearer: "P" });
  assert.deepEqual(oneOrder({ pay: "구매자(선불,착불)선택", supply: { type: "수량별비례", tbl: "30+3000|30+3000" } }), { fee: 3_000, bearer: "C" });
  assert.deepEqual(oneOrder({ pay: "선결제", supply: { type: "고정배송비" } }), { fee: null, bearer: "P" }, "유료인데 액수가 없으면 여전히 모름이다");
});

test("배송비와 수량별 규칙 모두 조회한 시장 칸 — 다른 시장 배송비로 대체하지 않는다", () => {
  const deli = { pay: "선결제", dome: { type: "고정배송비", fee: "4000" }, supply: { type: "고정배송비", fee: "2500" } };
  assert.equal(shippingFromDeli(deli, "supply").fee, 2_500);
  assert.equal(shippingFromDeli(deli, "dome").fee, 4_000, "사입 조회는 dome 입고 배송비");
  assert.equal(shippingFromDeli(deli, "supply").rule.fee, 2_500);
  assert.equal(shippingFromDeli(deli, "dome").rule.fee, 4_000, "시장 근거 패널의 사입 계산은 dome 칸 규칙");
  // dome 칸이 없어도 실패가 아니다 — 1건 배송비는 supply 칸으로 알고, 사입 규칙만 모름(사유)
  const noDome = shippingFromDeli({ pay: "선결제", supply: { type: "고정배송비", fee: "3000" } }, "dome");
  assert.equal(noDome.fee, null);
  assert.equal(noDome.rule.fee, null);
  assert.match(noDome.rule.unknown ?? "", /deli\.dome 칸이 없습니다/);
  // 두 시장 모두 결과 불변 — 예전 식(parseDeliFee(deli.supply))과 표본 전부에서 같다
  const samples: Record<string, unknown>[] = [
    { pay: "선결제", supply: { type: "수량별비례", tbl: "20+3000|20+3000" }, dome: { type: "고정배송비", fee: 9000 } },
    { pay: "선결제", supply: { type: "수량별차등", tbl: "1+3000|100+3000" }, dome: null },
    { pay: "구매자(선불,착불)선택", supply: { type: "고정배송비", fee: 3000 }, dome: { type: "고정배송비", fee: 5000 } },
    { pay: "선결제", supply: { type: "착불", tbl: "??" }, dome: { type: "고정배송비", fee: 3000 } },
  ];
  for (const d of samples) {
    for (const market of ["supply", "dome"] as const) assert.equal(shippingFromDeli(d, market).fee, parseDeliFee((d[market] ?? {}) as Record<string, unknown>));
  }
});

test("배송비 규칙 — 수량별비례(24218943 실측 20+3000|20+3000)·고정(49959915)·무료, 모르는 형식은 unknown 사유", () => {
  const cup = shippingFromDeli({ pay: "선결제", dome: { type: "수량별비례", tbl: "20+3000|20+3000" }, supply: { type: "수량별비례", tbl: "20+3000|20+3000" } }, "dome").rule;
  assert.deepEqual([cup.type, cup.bearer, cup.fee, cup.perUnits, cup.unknown], ["수량별비례", "P", 3_000, 20, null]);
  assert.match(cup.raw, /deli\.dome=.*20\+3000/);
  assert.deepEqual([1, 20, 21, 40, 41].map((n) => shippingForUnits(cup, n)), [3_000, 3_000, 6_000, 6_000, 9_000], "20개마다 한 번");
  const clip = shippingFromDeli({ pay: "선결제", supply: { type: "고정배송비", fee: "3000" } }, "supply").rule;
  assert.deepEqual([clip.fee, clip.perUnits, clip.unknown], [3_000, null, null]);
  assert.deepEqual([1, 5, 100].map((n) => shippingForUnits(clip, n)), [3_000, 3_000, 3_000], "고정 = 주문 1건에 한 번");
  const free = shippingFromDeli({ pay: "무료배송", supply: null }, "supply").rule;
  assert.equal(shippingForUnits(free, 7), 0);
  // 모르는 형식 — 1건 값은 있어도(수량별차등) 수량별로는 null + 사유
  const tiered = shippingFromDeli({ pay: "선결제", supply: { type: "수량별차등", tbl: "1+3000|100+3000" } }, "supply");
  assert.equal(tiered.fee, 3_000);
  assert.equal(shippingForUnits(tiered.rule, 2), 3_000);
  assert.equal(tiered.rule.unknown, null);
  const uneven = shippingFromDeli({ pay: "선결제", supply: { type: "수량별비례", tbl: "20+3000|10+5000" } }, "supply").rule;
  assert.equal(shippingForUnits(uneven, 1), 3_000);
  assert.equal(shippingForUnits(uneven, 21), 8_000);
  assert.equal(uneven.unknown, null);
  const odd = shippingFromDeli({ pay: "선결제", supply: { type: "지역별", fee: 3000 } }, "supply").rule;
  assert.match(odd.unknown ?? "", /모르는 배송비 형식 type="지역별"/);
  assert.equal(shippingForUnits(odd, 1), null);
});

test("supplyDetail — 시장별 공급 배송비, 요청한 시장 칸이 없으면 미확인", async () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.DOMEGGOOK_API_KEY;
  process.env.DOMEGGOOK_API_KEY = "test-key";
  const body = {
    domeggook: {
      basis: { title: "컵홀더" },
      price: { dome: "1860", supply: "1960" },
      qty: { domeMoq: "3", inventory: "500", supplyUnit: "1", domeUnit: "1" },
      deli: { pay: "선결제", dome: { type: "고정배송비", fee: "4000" }, supply: { type: "수량별비례", tbl: "20+3000|20+3000" } },
    },
  };
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  try {
    const supply = await supplyDetail("24218943", "supply");
    const dome = await supplyDetail("24218943", "dome");
    assert.ok(supply.ok && dome.ok);
    if (!supply.ok || !dome.ok) return;
    assert.deepEqual([supply.data.shippingFee, supply.data.shippingBearer, supply.data.shippingRule.perUnits], [3_000, "P", 20]);
    assert.deepEqual([dome.data.shippingFee, dome.data.shippingBearer, dome.data.shippingRule.type, dome.data.shippingRule.fee, dome.data.shippingRule.perUnits], [4_000, "P", "고정배송비", 4_000, null]);
    // dome 칸 없음 — 조회는 성공, 사입 규칙만 unknown 사유
    body.domeggook.deli = { pay: "선결제", supply: { type: "수량별비례", tbl: "20+3000|20+3000" } } as typeof body.domeggook.deli;
    const bare = await supplyDetail("24218943", "dome");
    assert.equal(bare.ok, false);
    if (!bare.ok) assert.match(bare.reason, /배송비 형식을 모릅니다/);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.DOMEGGOOK_API_KEY;
    else process.env.DOMEGGOOK_API_KEY = realKey;
  }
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
  assert.deepEqual(r.options?.items[0], { key: "00", values: ["블루"], label: "블루", addPrice: 0, stock: 9427, sellable: true, hidden: false, ended: false });
  assert.equal(r.options?.items[5].addPrice, 300, "위탁 = supPrice");
  assert.equal(parseSupplyOptions(CLIP, "dome").options?.items[5].addPrice, 0, "사입 = domPrice");
});

test("🔴 매입처 옵션 — 두 단계(티셔츠 4색×4사이즈): 키 \"00_00\" 를 단계별 값으로 풀고 품절·숨김·시장별 판매 여부를 그대로 싣는다", () => {
  const r = parseSupplyOptions(TEE, "supply");
  assert.equal(r.error, null);
  assert.equal(r.options?.items.length, 16);
  assert.deepEqual(r.options?.items[0], { key: "00_00", values: ["네이비", "95(115)"], label: "네이비/95(115)", addPrice: 0, stock: 0, sellable: true, hidden: true, ended: true });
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

// 61398842 차량용 정전기 햇빛가리개 — 등록 준비가 `조합 "00" 의 hid="2" 가 0/1 이 아닙니다` 로 옵션 전체를 못 읽어 한 가지로만 올릴 수 있었다(2026-10-11 초안 반려).
// 공급사 상세 글은 OPTION 01 운전석용 1P · OPTION 02 조수석용 1P. 실 selectOpt 원문은 아직 못 받았다 — 조합 "00" 의 실제 이름은 모르고 모양만 재현한다.
const SHADE_OPTS = ["숨긴 옵션", "운전석용 1P", "조수석용 1P"];
const shade = (hid00: unknown) =>
  JSON.stringify({
    type: "combination",
    set: [{ name: "옵션", opts: SHADE_OPTS }],
    data: Object.fromEntries(
      SHADE_OPTS.map((o, i) => [`0${i}`, { name: o, dom: "1", domPrice: "0", sup: "1", supPrice: "0", qty: "100", hid: i === 0 ? hid00 : "0" }]),
    ),
  });

test("🔴 매입처 옵션 — hid \"1\" 판매종료·\"2\" 숨김은 못 사는 옵션으로 읽되 까닭을 가르고, 모르는 hid 는 여전히 사유다(61398842)", () => {
  const r = parseSupplyOptions(shade("2"), "supply");
  assert.equal(r.error, null, "숨김 조합 하나 때문에 옵션 전체를 버리지 않는다");
  assert.deepEqual(
    r.options?.items.map((it) => [it.key, it.label, it.hidden, it.ended]),
    [["00", "숨긴 옵션", true, false], ["01", "운전석용 1P", false, false], ["02", "조수석용 1P", false, false]],
  );
  const num = parseSupplyOptions(shade(2), "supply").options?.items[0];
  assert.deepEqual([num?.hidden, num?.ended], [true, false], "숫자 2 도 같다");
  const ended = parseSupplyOptions(shade("1"), "supply").options?.items[0];
  assert.deepEqual([ended?.hidden, ended?.ended], [true, true], "판매종료도 못 사되, 까닭은 숨김과 가른다");
  for (const hid of ["3", "-1", "Y", "", null, undefined]) {
    const bad = parseSupplyOptions(shade(hid), "supply");
    assert.equal(bad.options, null, `hid=${JSON.stringify(hid)}`);
    assert.match(bad.error ?? "", /조합 "00" 의 hid=.* 가 0\(판매중\)\/1\(판매종료\)\/2\(숨김\) 이 아닙니다/, `hid=${JSON.stringify(hid)}`);
  }
});

test("supplyDetail — 숨김 조합(hid 2)이 있어도 옵션을 싣고, 살 수 있는 옵션 수에서는 뺀다(61398842)", async () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.DOMEGGOOK_API_KEY;
  process.env.DOMEGGOOK_API_KEY = "test-key";
  const body = {
    domeggook: {
      basis: { title: "차량용 정전기 햇빛가리개" },
      price: { dome: "3000", supply: "3200" },
      qty: { domeMoq: "1", inventory: "200", supplyUnit: "1", domeUnit: "1" },
      deli: { pay: "선결제", supply: { type: "고정배송비", fee: "3000" } },
      selectOpt: shade("2"),
    },
  };
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  try {
    const r = await supplyDetail("61398842", "supply");
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.data.optionsError, null);
    assert.equal(r.data.options?.items.length, 3);
    assert.equal(r.data.optionCount, 2, "운전석용·조수석용만 — 숨긴 조합은 'N가지 옵션'에 세지 않는다");
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.DOMEGGOOK_API_KEY;
    else process.env.DOMEGGOOK_API_KEY = realKey;
  }
});


test("협의 배송비·할부 설명·깨진 계단가를 무료/단일 공급가로 만들지 않는다", () => {
  assert.equal(parseDeliFee({ type: "고정배송비", fee: "협의" }), null);
  assert.equal(parseDeliFee({ type: "고정배송비", fee: "30,000원 이상 무료" }), null);
  assert.equal(parsePrice("월 3,000원").price, 0);
  assert.equal(parsePrice("0+3000|20+2500").price, 0);
  assert.equal(parsePrice("1+3000|x+2500").price, 0);
  assert.equal(shippingFromDeli({ pay: "선결제", supply: { type: "고정배송비", fee: "협의" } }, "supply").rule.fee, null);
});


test("공식 배송 구간 계약 — 차등은 경계 수량, 비례는 첫 구간 이후 반복 가산", () => {
  const tiered = shippingFromDeli({ pay: "선결제", dome: { type: "수량별차등", tbl: "1+2500|20+2350|40+2100|60+2000" } }, "dome").rule;
  assert.deepEqual([1,19,20,39,40,60].map((n) => shippingForUnits(tiered, n)), [2500,2500,2350,2350,2100,2000]);
  const proportional = shippingFromDeli({ pay: "선결제", dome: { type: "수량별비례", tbl: "50+2500|100+2000" } }, "dome").rule;
  assert.deepEqual([1,50,51,150,151,250].map((n) => shippingForUnits(proportional, n)), [2500,2500,4500,4500,6500,6500]);
  assert.equal(shippingFromDeli({ pay: "무료배송", supply: { pay: "선결제", type: "고정배송비", fee: 3000 } }, "supply").fee, 3000);
  assert.equal(shippingFromDeli({ pay: "선결제", dome: { type: "고정배송비", fee: 4000 } }, "supply").fee, 4000);
});
