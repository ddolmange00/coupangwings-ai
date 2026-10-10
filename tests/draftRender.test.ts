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

test("공급처 전체 옵션 수를 실제 판매 옵션 수처럼 자동 강조하지 않는다", () => {
  const r = renderDraft(draft([...FULL, { kind: "caution", heading: "주의", body: "화기 가까이 두지 마십시오", from: "supply" }]));
  assert.ok(!r.html.includes("5가지 옵션 중에서 고르실 수 있습니다."));
  assert.ok(r.html.includes("화기 가까이 두지 마십시오"));
});

test("위탁판매 고지는 항상 붙는다 — 끌 수 없는 필수 문구다 · 수탁자(공급사)를 밝힌다(개인정보 보호법 §26)", () => {
  assert.ok(renderDraft(draft(FULL)).html.includes("위탁판매 · 개인정보 처리 위탁 고지"));
  assert.ok(renderDraft(draft(null)).html.includes("위탁판매 · 개인정보 처리 위탁 고지"));
  // 등록 순간의 공급사 이름 > 초안에 남긴 이름 > 모르면 "공급사"
  assert.match(renderDraft(draft(FULL), { supplier: "주식회사 디에이치트레이딩" }).html, /공급사 주식회사 디에이치트레이딩에 제공/);
  const saved = { ...draft(FULL), evidence: { ...draft(FULL).evidence, supplier: "(주)한담컴퍼니" } };
  assert.match(renderDraft(saved).html, /공급사 \(주\)한담컴퍼니에 제공/);
  assert.match(renderDraft(draft(FULL)).html, /거쳐 공급사에 제공/);
  assert.match(renderDraft(draft(FULL)).html, /도매매\(운영사 \(주\)지앤지커머스\)/);
});

// ── 등록 화면에서 사람이 채운 사양 ──────────────────────────────────────────
// 실측 2026-09-15: 모델 칸이 빈 초안(supply:60121660)에 등록 화면에서 모델명을 넣어도
// create 가 400 "모델명이 없습니다"를 냈다 — 화면 입력을 통째로 버리고 있었다.

/** 모델 칸이 없는 초안 — 실제로 승인까지 간 초안의 모양이다 */
const NO_MODEL: DraftSection[] = FULL.map((s) =>
  s.kind === "spec"
    ? {
        ...s,
        body: "분류 · 생활용품 > 주방용품\n원산지 · 중국\n제조 · 데몬하우스",
        data: { 분류: "생활용품 > 주방용품", 원산지: "중국", 제조: "데몬하우스" },
      }
    : s,
);

test("🔴 등록 화면에서 채운 모델명이 사양과 상세페이지에 반영된다", () => {
  const r = renderDraft(draft(NO_MODEL), { spec: { modelNo: "KK901" } });
  assert.equal(r.spec.modelNo, "KK901", "화면 입력이 버려졌다 — create 의 modelNo 게이트가 400 을 낸다");
  assert.ok(r.html.includes("KK901"), "사양표 HTML 과 등록값이 갈라졌다");
  assert.deepEqual(r.overriddenSpec, ["모델"]);
});

test("🔴 빈 칸은 덮지 않는다 — 검수본이 깎이면 안 된다", () => {
  const r = renderDraft(draft(FULL), { spec: { modelNo: "", madeIn: "   ", brand: undefined } });
  assert.equal(r.spec.modelNo, "K-3");
  assert.equal(r.spec.madeIn, "중국");
  assert.deepEqual(r.overriddenSpec, []);
});

test("같은 값을 다시 보내는 것은 수정이 아니다 — 덮었다고 기록하지 않는다", () => {
  const r = renderDraft(draft(FULL), { spec: { modelNo: "K-3", madeIn: "중국", maker: "데몬하우스" } });
  assert.deepEqual(r.overriddenSpec, []);
});

test("오버라이드를 안 주면 초안 그대로다 — 기존 호출부의 동작이 바뀌지 않는다", () => {
  const before = renderDraft(draft(FULL));
  const after = renderDraft(draft(FULL), null);
  assert.equal(after.html, before.html);
  assert.deepEqual(after.spec, before.spec);
  assert.deepEqual(after.overriddenSpec, []);
});

// ── 미리보기 = 실전송 (초안 경로) ────────────────────────────────────────────
// 실측 2026-09-15: prepare 가 셀링포인트를 화면에 안 내려줘, 미리보기는 비어 보이는데
// 전송본에는 초안의 옵션·주의 문구가 실렸다. 화면이 고른 사진도 전송에 반영되지 않았다.

test("🔴 셀링포인트를 화면에 내려준다 — 미리보기가 전송본과 같아야 한다", () => {
  const r = renderDraft(draft(FULL));
  assert.deepEqual(r.highlights, [], "자동 원문 옵션 수는 판매 선택을 확인하지 않아 제외한다");
  for (const h of r.highlights) assert.ok(r.html.includes(h), "전송본에 실리는 문구가 highlights 에 없다");
});

test("🔴 화면에서 고른 사진이 상세페이지에 반영된다", () => {
  const picked = ["https://x.com/b.jpg", "https://x.com/c.jpg"];
  const r = renderDraft(draft(FULL), { detailImages: picked });
  assert.deepEqual(r.detailImages, picked);
  assert.ok(r.html.includes("x.com/c.jpg"), "고른 사진이 HTML 에 없다");
  assert.ok(!r.html.includes("x.com/a.jpg"), "고르지 않은 사진이 남았다");
});

test("사진을 안 고르면 초안 것을 쓴다 — 사진 없는 상세페이지를 만들지 않는다", () => {
  const r = renderDraft(draft(FULL), { detailImages: [] });
  assert.deepEqual(r.detailImages, ["https://x.com/a.jpg", "https://x.com/b.jpg"]);
  assert.deepEqual(r.missing, []);
});

test("http(s) 아닌 사진은 거른다 — HTML 과 전송 목록이 어긋나지 않게", () => {
  const r = renderDraft(draft(FULL), { detailImages: ["javascript:alert(1)", "https://x.com/b.jpg"] });
  assert.deepEqual(r.detailImages, ["https://x.com/b.jpg"]);
});

test("화면에서 고친 소개·셀링포인트가 전송본에 들어간다", () => {
  const r = renderDraft(draft(FULL), { summary: "손으로 고친 소개", highlights: ["직접 쓴 셀링포인트"] });
  assert.equal(r.summary, "손으로 고친 소개");
  assert.deepEqual(r.highlights, ["직접 쓴 셀링포인트"]);
  assert.ok(r.html.includes("손으로 고친 소개"));
  assert.ok(r.html.includes("직접 쓴 셀링포인트"));
  assert.ok(!r.html.includes("5가지 옵션 중에서"), "초안 셀링포인트가 남았다");
});
