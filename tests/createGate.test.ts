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

import { normalizeAttributeValue, unitsPerSale } from "../lib/coupangAttributes.ts";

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
