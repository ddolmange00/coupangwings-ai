import assert from "node:assert/strict";
import test from "node:test";

import { renderDraft, searchTags } from "../lib/draftRender.ts";
import type { DraftSection, ProductDraft } from "../lib/productDraft.ts";

const draft = (sections: DraftSection[] | null): ProductDraft => ({
  id: "supply:1@2026-09-03",
  keyword: "수저통",
  title: "스텐 수저통 3구",
  supplySource: "도매매",
  supplyNo: "1",
  supplyUrl: "https://domeggook.com/1",
  supplyCost: 5_000,
  priceBasis: "band",
  price: { low: 9_500, mid: 10_000, high: 10_500, floor: 7_000 },
  marginRate: 0.3,
  evidence: {
    matched: null, band: null, competition: null, alternatives: [],
    quality: null, marketQuality: null, collectedAt: "2026-09-03",
  },
  sections,
  status: "draft",
  reviewNotes: null,
  createdAt: "2026-09-03",
  updatedAt: "2026-09-03",
  reviewedAt: null,
});

const FULL: DraftSection[] = [
  { kind: "hero", heading: "스텐 수저통 3구", body: "물빠짐 스텐 수저통입니다.", from: "generated" },
  { kind: "seo", heading: "검색어", body: "수저통, 스텐수저통, 물빠짐수저통", from: "generated" },
  {
    kind: "spec", heading: "상품 정보", from: "supply",
    body: "분류 · 생활용품 > 주방용품\n원산지 · 중국\n제조 · 데몬하우스\n모델 · K-3",
    data: { 분류: "생활용품 > 주방용품", 원산지: "중국", 제조: "데몬하우스", 모델: "K-3" },
  },
  { kind: "option", heading: "선택 옵션", body: "5가지 옵션 중에서 고르실 수 있습니다.", from: "supply" },
  { kind: "image", heading: "대표이미지", body: "https://cdn1.domeggook.com/main.jpg", from: "supply" },
  { kind: "image", heading: "상품 사진", body: "https://x.com/a.jpg\nhttps://x.com/b.jpg", from: "supply" },
];

test("🔴 검수한 그 내용이 등록된다 — 조각이 상세페이지가 된다", () => {
  const r = renderDraft(draft(FULL));
  assert.equal(r.heroImage, "https://cdn1.domeggook.com/main.jpg");
  assert.deepEqual(r.detailImages, ["https://x.com/a.jpg", "https://x.com/b.jpg"]);
  assert.equal(r.summary, "물빠짐 스텐 수저통입니다.");
  assert.deepEqual(r.missing, []);
  for (const needle of ["스텐 수저통 3구", "물빠짐 스텐 수저통입니다.", "cdn1.domeggook.com/main.jpg", "x.com/b.jpg", "중국", "데몬하우스"]) {
    assert.ok(r.html.includes(needle), `HTML 에 "${needle}" 이 없다`);
  }
});

test("🔴 구조 값을 쿠팡 사양 자리에 놓는다 — body 를 다시 쪼개지 않는다", () => {
  const r = renderDraft(draft(FULL));
  assert.equal(r.spec.madeIn, "중국");
  assert.equal(r.spec.maker, "데몬하우스");
  assert.equal(r.spec.modelNo, "K-3");
  assert.equal(r.spec.extra?.["분류"], undefined, "분류는 쿠팡 카테고리로 따로 가므로 사양표에 넣지 않는다");
});

test("이름이 다른 사양은 버리지 않고 extra 로 간다", () => {
  const s = [...FULL];
  s[2] = { ...s[2], data: { 원산지: "중국", 용량: "1.2L", 인증: "KC" } };
  const r = renderDraft(draft(s));
  assert.equal(r.spec.madeIn, "중국");
  assert.deepEqual(r.spec.extra, { 용량: "1.2L", 인증: "KC" });
});

test("🔴 없는 것은 지어내지 않고 없다고 말한다", () => {
  const r = renderDraft(draft([FULL[0]]));
  assert.equal(r.heroImage, null);
  assert.equal(r.missing.length, 3, JSON.stringify(r.missing));
  assert.ok(r.missing.some((m) => /대표이미지/.test(m)));
  assert.ok(r.missing.some((m) => /상품 사진/.test(m)));
  assert.ok(r.missing.some((m) => /사양/.test(m)));
});

test("조각이 아예 없어도 죽지 않는다", () => {
  const r = renderDraft(draft(null));
  assert.equal(r.missing.length, 3);
  assert.ok(r.html.includes("스텐 수저통 3구"), "제목만이라도 나온다");
});

test("🔴 검색어는 본문에 싣지 않는다 — 키워드 나열은 어뷰징으로 본다", () => {
  const r = renderDraft(draft(FULL));
  assert.ok(!r.html.includes("스텐수저통, 물빠짐수저통"), "검색어가 본문에 실렸다");
  assert.deepEqual(searchTags(draft(FULL)), ["수저통", "스텐수저통", "물빠짐수저통"]);
});

test("옵션·주의 조각은 셀링포인트로 올라간다 — 사실이라 지어낸 것이 아니다", () => {
  const r = renderDraft(draft(FULL));
  assert.ok(r.html.includes("5가지 옵션 중에서 고르실 수 있습니다."));
});

test("위탁판매 고지는 항상 붙는다 — 끌 수 없는 필수 문구다", () => {
  assert.ok(renderDraft(draft(FULL)).html.includes("위탁판매 고지"));
  assert.ok(renderDraft(draft(null)).html.includes("위탁판매 고지"));
});
