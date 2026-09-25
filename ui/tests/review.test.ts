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

import type { RegisterPrepare } from "../src/lib/api/contract/drafts.ts";
import { canRegister, formFromPrepare, registerGate } from "../src/lib/review/register.ts";

const prep: RegisterPrepare = {
  draftId: "d", no: "1", market: "supply", title: "t", categoryCode: "100", predictedCategory: { id: "100", name: "의자" }, categoryPredictionError: null,
  source: { costPrice: 5000, costNote: null, shippingFee: 3000, shippingBearer: "P", inventory: 5, apiModel: "", imageReusable: true, heroImage: "h", categoryPath: [] },
  spec: { modelNo: "K-1", madeIn: "중국", color: "검정" },
  meta: { mandatoryAttributes: [{ name: "모델명/품번", hint: null }, { name: "색상", hint: null }, { name: "수량", hint: null }], noticeGroups: ["기타"], certifications: [{ value: "KC", label: "KC" }] },
  margin: null, sellPrice: 12000,
  sale: { basis: "same", basisLabel: "동일상품", minMarginPrice: 9000, resaleMinimum: null, judgement: "추천", reason: "동일상품가 12,000원 ≥ 최소마진가 9,000원" },
  blockers: [],
};

test("등록 게이트 — 필수옵션은 라벨이 같은 사양만 미리 채우고, 빈 것은 막는다", () => {
  const f = formFromPrepare(prep);
  assert.deepEqual(f.attrs, { "모델명/품번": "K-1", 색상: "검정" });
  const g = registerGate(prep, f);
  assert.equal(canRegister(g), false);
  assert.match(g.find((i) => i.id === "attributes")?.why ?? "", /수량/);
  assert.equal(canRegister(registerGate(prep, { ...f, attrs: { ...f.attrs, 수량: "1" } })), true);
});

test("등록 게이트 — 인증·원산지·카테고리 변경·재고", () => {
  const f = { ...formFromPrepare(prep), attrs: { 색상: "검정", 수량: "1" } };
  const failed = (form: typeof f, p = prep) => registerGate(p, form).filter((i) => !i.ok).map((i) => i.id);
  assert.deepEqual(failed({ ...f, spec: { ...f.spec, kcCert: "상세페이지 참조" } }), ["cert"]);
  assert.deepEqual(failed({ ...f, spec: { ...f.spec, kcCert: "R-R-123" } }), ["cert"], "번호만 있고 유형이 없으면 허위 '인증대상 아님'");
  assert.deepEqual(failed({ ...f, certType: "KC", spec: { ...f.spec, kcCert: "R-R-123" } }), []);
  assert.deepEqual(failed({ ...f, spec: { ...f.spec, madeIn: "" } }), ["madeIn"]);
  assert.deepEqual(failed({ ...f, category: "200" }), ["category"], "카테고리를 바꾸면 다시 불러와야 한다");
  assert.deepEqual(failed(f, { ...prep, source: { ...prep.source, inventory: 0 } }), ["inventory"]);
  assert.equal(registerGate(prep, f).find((i) => i.id === "cert")?.warn, true, "인증 항목이 있는 카테고리는 확인 표시");
  // 공급사 최소 재판매가 미만은 create 가 400 으로 거절한다 — 화면에서 먼저 막는다
  const resale = { ...prep, sale: { ...prep.sale, resaleMinimum: 11000 } };
  assert.deepEqual(failed({ ...f, sellPrice: 10900 }, resale), ["sellPrice"]);
  assert.deepEqual(failed({ ...f, sellPrice: 11000 }, resale), []);
});
