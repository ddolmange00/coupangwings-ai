import { test } from "node:test";
import assert from "node:assert/strict";
import type { DraftEvidence } from "../src/lib/api/contract/drafts.ts";
import { afterDecision, editDiff, evidenceLines, formFrom, highlightLines, statusFrom, toggleImage } from "../src/lib/review/labels.ts";

const base = formFrom({ summary: "요약", highlights: ["하나", "둘"], spec: { modelNo: "K-3", madeIn: "중국" }, hero: "h.jpg", images: ["a.jpg", "b.jpg"], pool: ["a.jpg", "b.jpg", "c.jpg", "h.jpg"] });

test("편집 — 바뀐 칸만 보낸다, 안 바뀌면 null", () => {
  assert.equal(editDiff(base, { ...base, summary: " 요약 " }), null);
  assert.deepEqual(editDiff(base, { ...base, spec: { ...base.spec, modelNo: "K-4", madeIn: "" } }), { spec: { modelNo: "K-4", madeIn: "" } });
  assert.deepEqual(editDiff(base, { ...base, highlights: "하나\n\n 셋 " }), { highlights: ["하나", "셋"] });
  assert.deepEqual(editDiff(base, { ...base, images: toggleImage(base.images, "c.jpg"), hero: "c.jpg" }), { images: ["a.jpg", "b.jpg", "c.jpg"], hero: "c.jpg" });
  assert.deepEqual(toggleImage(["a", "b"], "a"), ["b"]);
  assert.deepEqual(highlightLines(" a \n\nb"), ["a", "b"]);
});

test("판정 뒤 다음 초안 — 다음, 없으면 앞, 없으면 목록", () => {
  assert.equal(afterDecision({ prev: "p", next: "n" }), "n");
  assert.equal(afterDecision({ prev: "p", next: null }), "p");
  assert.equal(afterDecision({ prev: null, next: null }), null);
});

test("상태 주소 — 모르는 값은 사람이 볼 차례", () => {
  assert.equal(statusFrom("approved"), "approved");
  assert.equal(statusFrom("x"), "ai_reviewed");
  assert.equal(statusFrom(null), "ai_reviewed");
});

test("근거 줄 — 같은 상품·밴드가 없으면 그렇다고 말한다", () => {
  const e: DraftEvidence = { matched: null, band: null, competition: { sellerCount: 3, coupangLowest: null }, alternatives: [], quality: null, marketQuality: null, collectedAt: "" };
  const lines = evidenceLines(e);
  assert.match(lines[0] ?? "", /못 찾음/);
  assert.equal(lines[1], "판매처 3곳");
});
