import assert from "node:assert/strict";
import test from "node:test";

import { renderDraft } from "../lib/draftRender.ts";
import type { DraftSection, DraftStatus, ProductDraft } from "../lib/productDraft.ts";

/**
 * 🔴 등록 라우트(/api/products/create)의 **게이트 규칙**만 떼어 검증한다.
 *    라우트 자체는 쿠팡에 상품을 만드는 되돌릴 수 없는 행위라 테스트에서 부르지 않는다.
 *    규칙이 틀리면 검수가 접은 것이 올라간다 — 그건 검수를 한 이유를 없앤다.
 */
function gate(status: DraftStatus, missing: string[]): { allow: boolean; reason: string } {
  if (status === "dropped") return { allow: false, reason: "검수에서 접은 초안입니다" };
  if (missing.length) return { allow: false, reason: `초안에 없는 것이 있습니다 — ${missing.join(" / ")}` };
  // 🔴 fail-closed(2026-09-05): 승인 전 초안은 경고가 아니라 거부다. 경고만 남기고 통과시키던 동안
  //    자동화를 더 붙이면 사람 손을 안 거친 상세페이지가 쿠팡에 올라갈 수 있었다.
  if (status !== "approved") return { allow: false, reason: `초안 상태가 '${status}' 입니다 — 사람이 승인한 초안만 등록합니다` };
  return { allow: true, reason: "" };
}

test("🔴 검수가 접은 초안은 등록하지 않는다", () => {
  const r = gate("dropped", []);
  assert.equal(r.allow, false);
  assert.match(r.reason, /접은 초안/);
});

test("🔴 재료가 빠졌으면 등록하지 않는다 — 대표이미지 없이는 쿠팡이 받지 않는다", () => {
  const r = gate("approved", ["대표이미지 — 쿠팡은 대표이미지 없이 등록되지 않습니다"]);
  assert.equal(r.allow, false);
  assert.match(r.reason, /대표이미지/);
});

test("승인된 초안은 조용히 통과한다", () => {
  assert.deepEqual(gate("approved", []), { allow: true, reason: "" });
});

test("🔴 승인 전 초안은 등록하지 않는다 — 경고가 아니라 거부다(fail-closed)", () => {
  for (const status of ["draft", "ai_reviewed", "listed"] as DraftStatus[]) {
    const r = gate(status, []);
    assert.equal(r.allow, false, status);
    assert.match(r.reason, /사람이 승인한 초안만 등록합니다/);
  }
});

test("renderDraft.missing 이 그 게이트의 근거다 — 둘이 어긋나면 안 된다", () => {
  const sections: DraftSection[] = [
    { kind: "hero", heading: "t", body: "한 줄 소개", from: "generated" },
  ];
  const draft = {
    id: "x", keyword: "수저통", title: "스텐 수저통", supplySource: "도매매", supplyNo: "1",
    supplyUrl: "u", supplyCost: 5_000, priceBasis: "band" as const,
    price: { low: 1, mid: 2, high: 3, floor: 1 }, marginRate: 0.3,
    evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "x" },
    sections, status: "approved" as const, reviewNotes: null,
    createdAt: "x", updatedAt: "x", reviewedAt: null,
  } satisfies ProductDraft;
  const missing = renderDraft(draft).missing;
  assert.ok(missing.length > 0, "사진도 사양도 없는데 통과시키면 안 된다");
  assert.equal(gate("approved", missing).allow, false);
});

import { buildOptionItems, commonAttributeValues, normalizeAttributeValue, unitsPerSale } from "../lib/coupangAttributes.ts";
import type { SupplyOptions } from "../lib/domeggook.ts";

test("구매옵션 값 규격 — 쿠팡 문서 '단위와 함께'(수량 \"5\" 로 보낸 등록이 '유효하지 않은 구매 옵션 값 혹은 단위'로 거절, 2026-09-25)", () => {
  // 실측 카테고리 79995 메타
  const qty = { attributeTypeName: "수량", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스", "세트"] };
  const color = { attributeTypeName: "색상", dataType: "STRING", basicUnit: "없음", usableUnits: [] };
  assert.deepEqual(normalizeAttributeValue("5", qty), { ok: true, value: "5개" });
  assert.deepEqual(normalizeAttributeValue("2 세트", qty), { ok: true, value: "2세트" });
  assert.equal(normalizeAttributeValue("5kg", qty).ok, false);
  assert.equal(normalizeAttributeValue("다섯", qty).ok, false);
  assert.deepEqual(normalizeAttributeValue("블루", color), { ok: true, value: "블루" }, "단위 '없음'은 붙이지 않는다");
  const multi = normalizeAttributeValue("블루, 화이트, 핑크", color);
  assert.equal(multi.ok, false);
  assert.match(multi.ok ? "" : multi.reason, /값이 여러 개/);
  assert.equal(normalizeAttributeValue("빨강", { attributeTypeName: "맛", inputValues: ["단맛", "짠맛"] }).ok, false, "고르는 칸은 목록 값만");
});

test("판매 한 건 개수 — 원가 = 단가 × 이 개수(수량 5개 묶음을 1개 원가로 보면 건당 적자가 가려진다)", () => {
  assert.equal(unitsPerSale([{ attributeTypeName: "수량", attributeValueName: "5개" }]), 5);
  assert.equal(unitsPerSale([{ attributeTypeName: "색상", attributeValueName: "블루" }]), 1, "수량 칸이 없으면 1개 구성");
  assert.equal(unitsPerSale([{ attributeTypeName: "수량", attributeValueName: "1박스" }]), null, "박스는 개수를 모른다");
});

// 옵션 등록 조립(lib/coupangAttributes.ts buildOptionItems) — create 가 쿠팡에 보내기 전에 부르는 순수 함수
const TEE_OPTIONS: SupplyOptions = {
  sets: [{ name: "컬러", values: ["네이비", "블랙"] }, { name: "사이즈", values: ["95(115)", "100(120)"] }],
  items: [
    { key: "00_00", values: ["네이비", "95(115)"], label: "네이비/95(115)", addPrice: 0, stock: 0, sellable: true, hidden: true },
    { key: "00_01", values: ["네이비", "100(120)"], label: "네이비/100(120)", addPrice: 0, stock: 30, sellable: true, hidden: false },
    { key: "01_00", values: ["블랙", "95(115)"], label: "블랙/95(115)", addPrice: 500, stock: 5, sellable: true, hidden: false },
    { key: "01_01", values: ["블랙", "100(120)"], label: "블랙/100(120)", addPrice: 0, stock: 3000, sellable: false, hidden: false },
  ],
};
/** 고른 옵션 — label 은 고를 때 본 조합 이름(서버가 지금 옵션과 대조한다). 없는 키는 키 그대로 */
const pk = (key: string, sellPrice: number, opts: SupplyOptions = TEE_OPTIONS) => ({ key, label: opts.items.find((it) => it.key === key)?.label ?? key, sellPrice });
const META = new Map([
  ["색상", { attributeTypeName: "색상", dataType: "STRING", basicUnit: "없음" }],
  ["수량", { attributeTypeName: "수량", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개"] }],
]);
const plan = (over: Partial<Parameters<typeof buildOptionItems>[0]> = {}) =>
  buildOptionItems({
    options: TEE_OPTIONS,
    optionsError: null,
    picks: [pk("00_01", 15_000), pk("01_00", 16_000)],
    setAttributes: ["색상", "사이즈"],
    metaByName: META,
    perSale: 1,
    resaleMinimum: null,
    baseCost: 5_000,
    ...over,
  });

test("🔴 옵션 등록 — 아이템마다 이름 = 조합 이름, 판매가, 재고로 정한 최대 구매 수, 옵션 단계 → 쿠팡 구매옵션 매핑(메타 규격·자유 이름)", () => {
  const r = plan();
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.deepEqual(r.items, [
    { key: "00_01", label: "네이비/100(120)", itemName: "네이비/100(120)", salePrice: 15_000, maximumBuyCount: 30, attributes: [{ attributeTypeName: "색상", attributeValueName: "네이비" }, { attributeTypeName: "사이즈", attributeValueName: "100(120)" }], addPrice: 0, units: 1 },
    { key: "01_00", label: "블랙/95(115)", itemName: "블랙/95(115)", salePrice: 16_000, maximumBuyCount: 5, attributes: [{ attributeTypeName: "색상", attributeValueName: "블랙" }, { attributeTypeName: "사이즈", attributeValueName: "95(115)" }], addPrice: 500, units: 1 },
  ]);
  const two = plan({ perSale: 2, picks: [pk("00_01", 15_000)] });
  assert.ok(two.ok && two.items[0].maximumBuyCount === 15, "재고 30 ÷ 한 건 2개");
  const many = plan({ picks: [pk("01_01", 15_000)], options: { ...TEE_OPTIONS, items: TEE_OPTIONS.items.map((it) => ({ ...it, sellable: true })) } });
  assert.ok(many.ok && many.items[0].maximumBuyCount === 999, "쿠팡 최대 구매 수 999");
});

test("🔴 옵션 등록 — 품절·숨김·이 시장에서 안 파는·없는·두 번 고른 키는 그 키와 이유로 거절(한 번에 모아서)", () => {
  const r = plan({ picks: [pk("00_00", 15_000), pk("01_01", 15_000), pk("09_09", 15_000), pk("00_01", 15_000), pk("00_01", 15_000)] });
  assert.equal(r.ok, false);
  const reason = r.ok ? "" : r.reason;
  assert.match(reason, /'네이비\/95\(115\)'\(00_00\) — 공급사가 숨긴 옵션/);
  assert.match(reason, /\(00_00\) — 재고 0개 < 한 건에 보내는 수량 1개/);
  assert.match(reason, /\(01_01\) — 이 시장에서 팔지 않는 옵션/);
  assert.match(reason, /09_09 — 지금 도매꾹 상세에 없는 옵션/);
  assert.match(reason, /00_01 를 두 번 골랐습니다/);
  const low = plan({ perSale: 10, picks: [pk("01_00", 15_000)] });
  assert.match(low.ok ? "" : low.reason, /재고 5개 < 한 건에 보내는 수량 10개/);
  // 판매종료(hid "1")는 숨김(hid "2")과 같은 거절이되 까닭을 가른다
  const ended = plan({ picks: [pk("00_00", 15_000)], options: { ...TEE_OPTIONS, items: TEE_OPTIONS.items.map((it) => (it.key === "00_00" ? { ...it, stock: 30, ended: true } : it)) } });
  assert.match(ended.ok ? "" : ended.reason, /\(00_00\) — 공급사가 판매종료한 옵션/);
  assert.doesNotMatch(ended.ok ? "" : ended.reason, /숨긴/);
});

test("🔴 옵션 등록 — 옵션 원본 오류·옵션 없음·200개 초과·이름 수 불일치·수량/중복 이름은 거절", () => {
  assert.match((plan({ optionsError: "매입처 옵션(selectOpt)을 읽지 못했습니다 — JSON 형식 오류" }) as { reason: string }).reason, /옵션 등록 불가 — .*JSON/);
  assert.equal(plan({ options: null }).ok, false);
  const over = plan({ picks: Array.from({ length: 201 }, (_, i) => (pk(`k${i}`, 15_000))) });
  assert.match(over.ok ? "" : over.reason, /아이템 200개까지/);
  assert.match((plan({ setAttributes: ["색상"] }) as { reason: string }).reason, /옵션 단계 2개\(컬러 · 사이즈\)/);
  assert.match((plan({ setAttributes: ["색상", "색상"] }) as { reason: string }).reason, /두 단계에 겹칩니다/);
  assert.match((plan({ setAttributes: ["색상", "수량"] }) as { reason: string }).reason, /수량은 옵션 이름으로 쓸 수 없습니다/);
});

test("🔴 옵션 등록 — 옵션 판매가가 공급사 최소 재판매가 미만이면 옵션 이름과 함께 거절", () => {
  const r = plan({ resaleMinimum: 15_500 });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /'네이비\/100\(120\)'\(00_01\) — 판매가 15,000원 < 공급사 최소 재판매가 15,500원/);
  assert.doesNotMatch(r.ok ? "" : r.reason, /블랙\/95/, "16,000원 옵션은 통과");
});

test("🔴 옵션 등록 — 값 규격: 메타가 있는 이름은 그 규격(쉼표 여러 값 거절), 아이템 이름 150자 초과는 자르지 않고 거절", () => {
  const comma: SupplyOptions = { sets: [{ name: "색상", values: ["블루,화이트", "핑크"] }], items: [
    { key: "00", values: ["블루,화이트"], label: "블루,화이트", addPrice: 0, stock: 5, sellable: true, hidden: false },
    { key: "01", values: ["핑크"], label: "핑크", addPrice: 0, stock: 5, sellable: true, hidden: false },
  ] };
  const r = plan({ options: comma, setAttributes: ["색상"], picks: [pk("00", 15_000, comma), pk("01", 15_000, comma)] });
  assert.match(r.ok ? "" : r.reason, /\(00\) — 색상 "블루,화이트" — 값이 여러 개/);
  const longName = "가".repeat(151);
  const long: SupplyOptions = { sets: [{ name: "색상", values: [longName, "핑크"] }], items: [
    { key: "00", values: [longName], label: longName, addPrice: 0, stock: 5, sellable: true, hidden: false },
    { key: "01", values: ["핑크"], label: "핑크", addPrice: 0, stock: 5, sellable: true, hidden: false },
  ] };
  const l = plan({ options: long, setAttributes: ["색상"], picks: [pk("00", 15_000, long)] });
  assert.match(l.ok ? "" : l.reason, /151자로 쿠팡 아이템 이름 한도 150자/);
});

test("🔴 옵션 등록 — 공통 구매옵션에서 옵션 단계에 매긴 이름을 뺀다(아이템마다 옵션 값으로 싣는다)", () => {
  const given = new Map([["색상", "블루, 화이트"], ["수량", "2"], ["모델명/품번", "K-1"], ["소재", ""]]);
  const withOptions = commonAttributeValues(given, META, new Set(["색상"]));
  assert.deepEqual(withOptions, { values: [{ attributeTypeName: "수량", attributeValueName: "2개" }], problems: [] }, "색상은 옵션 값으로 — 공통의 '여러 값' 거절도 안 뜬다");
  const single = commonAttributeValues(given, META, new Set());
  assert.equal(single.problems.length, 1, "옵션 없이 올리면 색상 여러 값은 거절(옛 규칙 그대로)");
});

test("🔴 원가 장부 — 옵션 원가(기본 공급가 + 추가금)가 같으면 그 값, 다르면 가장 비싼 옵션 × 한 건 개수", () => {
  const same = plan({ picks: [pk("00_01", 15_000)], perSale: 2 });
  assert.ok(same.ok);
  if (same.ok) assert.deepEqual([same.ledgerCost, same.costVaries], [10_000, false]);
  const varies = plan({ perSale: 2 });
  assert.ok(varies.ok);
  if (varies.ok) assert.deepEqual([varies.ledgerCost, varies.costVaries], [11_000, true], "(5,000 + 500) × 2");
  const unknown = plan({ baseCost: null });
  assert.ok(unknown.ok && unknown.ledgerCost === null, "기본 원가 미확인이면 장부 값 없음(create 가 사유로 남긴다)");
});

test("🔴 옵션 등록 — 고를 때 본 조합 이름과 지금 도매꾹 이름이 다르면(공급사가 옵션을 바꿔 번호가 다른 옵션을 가리킴) 거절", () => {
  const r = plan({ picks: [{ key: "00_01", label: "블루/100(120)", sellPrice: 15_000 }] });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /고를 때는 '블루\/100\(120\)' 이었는데 지금 도매꾹에서는 '네이비\/100\(120\)'/);
});

// ── 묶음 판매(대표님 2026-10-01 "(라) 무료배송 + 묶음 옵션") ──
import { bundlePrice } from "../ui/src/lib/api/contract/listingRules.ts";

test("🔴 묶음 판매가 = 1개 가격 × N − 배송비 × (N−1), 100원 올림 — 어떤 묶음도 1개 이익의 N배보다 덜 남지 않는다", () => {
  // A4 클립보드 실값: 1개 6,900원(무료배송, 공급사 고정배송비 3,000원) → 2개 10,800 · 3개 14,700
  assert.equal(bundlePrice(6_900, 1, 3_000), 6_900);
  assert.equal(bundlePrice(6_900, 2, 3_000), 10_800);
  assert.equal(bundlePrice(6_900, 3, 3_000), 14_700);
  const fee = 0.1518;
  const profit = (price: number, units: number) => price * (1 - fee) - 1_500 * units - 3_000;
  for (const n of [2, 3, 5, 10]) assert.ok(profit(bundlePrice(6_900, n, 3_000), n) >= n * profit(6_900, 1), `${n}개`);
});

test("🔴 묶음 모드 — 같은 옵션을 개수별 아이템으로(이름 '네이비/100(120) 2개' · 구매옵션 수량 · 재고 ÷ 개수) · 장부는 1개 원가", () => {
  const r = plan({ picks: [{ ...pk("00_01", 15_000), units: 1 }, { ...pk("00_01", 27_000), units: 2 }] });
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.equal(r.bundle, true);
  assert.deepEqual(r.items.map((it) => [it.itemName, it.units, it.maximumBuyCount, it.attributes.at(-1)?.attributeValueName]), [
    ["네이비/100(120) 1개", 1, 30, "1개"],
    ["네이비/100(120) 2개", 2, 15, "2개"],
  ]);
  assert.equal(r.ledgerCost, 5_000, "장부는 1개 원가 — 주문 쪽이 판매자 상품코드 @개수로 곱한다");
  const dup = plan({ picks: [{ ...pk("00_01", 15_000), units: 2 }, { ...pk("00_01", 15_000), units: 2 }] });
  assert.match(dup.ok ? "" : dup.reason, /2개 묶음을 두 번 골랐습니다/);
  // 공급사 최소 재판매가는 개당 — 2개 27,000원(개당 13,500) < 14,000 이면 거절
  const resale = plan({ resaleMinimum: 14_000, picks: [{ ...pk("00_01", 27_000), units: 2 }] });
  assert.match(resale.ok ? "" : resale.reason, /개당 13,500원\(2개 27,000원\) < 공급사 최소 재판매가 14,000원/);
  // 재고보다 큰 묶음
  const big = plan({ picks: [{ ...pk("01_00", 50_000), units: 10 }] });
  assert.match(big.ok ? "" : big.reason, /재고 5개 < 한 건에 보내는 수량 10개/);
});

test("묶음 모드 — 옵션 없는 상품은 한 조합('3개' 이름)으로, 수량 구매옵션이 없는 카테고리는 묶음 불가", () => {
  const single = buildOptionItems({
    options: null, optionsError: null,
    picks: [1, 3].map((units) => ({ key: "", label: "", sellPrice: bundlePrice(6_900, units, 3_000), units })),
    setAttributes: [], metaByName: META, perSale: 1, resaleMinimum: null, baseCost: 1_500, inventory: 59_146,
  });
  assert.ok(single.ok, single.ok ? "" : single.reason);
  if (!single.ok) return;
  assert.deepEqual(single.items.map((it) => [it.itemName, it.salePrice, it.attributes]), [
    ["1개", 6_900, [{ attributeTypeName: "수량", attributeValueName: "1개" }]],
    ["3개", 14_700, [{ attributeTypeName: "수량", attributeValueName: "3개" }]],
  ]);
  const noQty = buildOptionItems({
    options: null, optionsError: null, picks: [{ key: "", label: "", sellPrice: 6_900, units: 2 }],
    setAttributes: [], metaByName: new Map([["색상", { attributeTypeName: "색상" }]]), perSale: 1, resaleMinimum: null, baseCost: 1_500, inventory: 10,
  });
  assert.match(noQty.ok ? "" : noQty.reason, /구매옵션 '수량'이 없어/);
});
