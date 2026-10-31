import assert from "node:assert/strict";
import test from "node:test";
import { basisView, complianceItems, reasonBullets, reviewExcerpt, saleBasisLabel, storedOffers } from "../src/lib/desk/model.ts";

test("주인 화면 문구에서 수정 필요·수정 요청을 빼고 이유는 3줄까지", () => {
  assert.equal(reviewExcerpt("🔴 막힘\n수정 필요 — 사진"), "막힘");
  assert.deepEqual(
    reasonBullets("검색량이 늘었습니다\n수정 필요\n재고가 있습니다\n마진이 남습니다\n네 번째", ["옛 줄"]),
    ["검색량이 늘었습니다", "재고가 있습니다", "마진이 남습니다"],
  );
  assert.deepEqual(reasonBullets(null, []), []);
  assert.deepEqual(reasonBullets("", ["→ 시세가 그대로입니다"]), ["시세가 그대로입니다"]);
});

test("가격 근거는 기존 초안 값만 말하고 2단계 배지로 바꾸지 않는다", () => {
  assert.equal(basisView("confirmed").label, "기존 근거 · 같은 상품");
  assert.match(basisView("band").fallback, /2단계/);
  assert.equal(basisView("floor").tone, "warn");
  assert.doesNotMatch(basisView("band").label, /중앙값\(대체\)/);
  assert.doesNotMatch(basisView("confirmed").label, /동일상품 실판매가/);
});

test("저장된 시장 근거만 목록으로 만들고, 없으면 빈 배열", () => {
  const rows = storedOffers({
    collectedAt: "2026-10-31T10:00:00.000Z",
    matched: { title: "집게", price: 12900, url: "https://example.test/a", mall: "쿠팡", shippingFee: 0, basis: "title", reviewCount: 3 },
    samples: [{ title: "유사", price: 10000 }],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.seller, "쿠팡");
  assert.equal(rows[0]?.ship, 0);
  assert.equal(rows[1]?.seller, "판매자 기록 없음");
  assert.deepEqual(storedOffers({ collectedAt: null, matched: null, samples: [] }), []);
});

test("2단계 가격 배지는 동일상품 · 중앙값 대체 · 최소마진가 대체", () => {
  assert.equal(saleBasisLabel("exact").label, "동일상품 실판매가");
  assert.equal(saleBasisLabel("exact").tone, "ok");
  assert.equal(saleBasisLabel("median").label, "중앙값(대체)");
  assert.equal(saleBasisLabel("minmargin").label, "최소마진가(대체)");
  assert.equal(saleBasisLabel("minmargin").tone, "warn");
});

test("검사 5종은 기록이 없으면 통과라고 하지 않는다", () => {
  const items = complianceItems({ copyNotes: [], trademark: null, kc: null, overseas: false });
  assert.deepEqual(items.map((i) => i.label), ["문구", "상표", "이미지 사용권", "법무", "KC"]);
  assert.equal(items.every((i) => i.known === false), true);
  const known = complianceItems({ copyNotes: ["문구 금지어 0건"], trademark: { level: "IP", brands: ["호환"] }, kc: "CB1", overseas: true });
  assert.equal(known.find((i) => i.label === "문구")?.known, true);
  assert.match(known.find((i) => i.label === "이미지 사용권")?.note ?? "", /해외/);
  assert.equal(known.find((i) => i.label === "법무")?.known, false);
});
