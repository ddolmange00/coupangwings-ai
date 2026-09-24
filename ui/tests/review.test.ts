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
  source: {
    costPrice: 5000, shippingFee: 3000, shippingBearer: "P", inventory: 5, apiModel: "", imageReusable: true, heroImage: "h", categoryPath: [],
    tiers: [], optionCount: 1, options: [], optionsRaw: "", fetchedAt: "2026-09-24T00:00:00Z", draftCost: 8000, draftCreatedAt: "2026-09-20T00:00:00Z",
  },
  spec: { modelNo: "K-1", madeIn: "중국", color: "검정" },
  meta: {
    mandatoryAttributes: [
      { name: "모델명/품번", hint: null, dataType: "STRING", inputType: "INPUT", inputValues: [], basicUnit: null, usableUnits: [], exposed: "NONE" },
      { name: "색상", hint: null, dataType: "STRING", inputType: "INPUT", inputValues: [], basicUnit: null, usableUnits: [], exposed: "EXPOSED" },
      { name: "수량", hint: null, dataType: "NUMBER", inputType: "INPUT", inputValues: [], basicUnit: "개", usableUnits: ["개", "세트"], exposed: "EXPOSED" },
    ],
    noticeGroups: ["기타"],
    certifications: [{ value: "KC", label: "KC" }],
  },
  margin: null, sellPrice: 12000, blockers: [],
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
});

import { checkOptions, normalizeAttr } from "../src/lib/review/attrs.ts";

test("🔴 구매옵션 값 — 단위 없는 숫자는 기본 단위, 없는 단위·선택지 밖·한 칸 여러 값은 사유와 함께 거절(쿠팡 '유효하지 않은 구매 옵션 값')", () => {
  const qty = { name: "수량", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "세트"] };
  assert.deepEqual(normalizeAttr(qty, "1"), { ok: true, value: "1개" });
  assert.deepEqual(normalizeAttr(qty, "2 세트"), { ok: true, value: "2세트" });
  assert.match((normalizeAttr(qty, "1팩") as { reason: string }).reason, /개 · 세트/);
  assert.equal(normalizeAttr(qty, "한개").ok, false);
  const color = { name: "색상", dataType: "STRING", exposed: "EXPOSED" };
  assert.deepEqual(normalizeAttr(color, " 블랙 "), { ok: true, value: "블랙" });
  assert.match((normalizeAttr(color, "블랙, 화이트") as { reason: string }).reason, /줄을 나누십시오/);
  const sel = { name: "사용연령", inputValues: ["성인", "어린이"] };
  assert.deepEqual(normalizeAttr(sel, "성인"), { ok: true, value: "성인" });
  assert.equal(normalizeAttr(sel, "어른").ok, false);
  assert.deepEqual(normalizeAttr({ name: "호환기종" }, "A, B"), { ok: true, value: "A, B" }, "고르는 옵션이 아니면 쉼표 허용");
});

test("판매 옵션 줄 — 이름 중복·빈 값·축 값 규칙", () => {
  const color = { name: "색상", exposed: "EXPOSED" };
  assert.deepEqual(checkOptions(color, [{ name: "블랙", axisValue: "", priceDelta: 0 }, { name: "화이트", axisValue: "", priceDelta: 500 }]), []);
  assert.equal(checkOptions(color, [{ name: "블랙", axisValue: "", priceDelta: 0 }, { name: "블랙", axisValue: "", priceDelta: 0 }]).length, 1);
  assert.equal(checkOptions(color, [{ name: "", axisValue: "", priceDelta: 0 }, { name: "a", axisValue: "블랙/화이트", priceDelta: 0 }]).length, 2);
});

test("등록 게이트 — 여러 색상은 줄로 나누면 색상 칸이 비어도 통과, 한 칸 몰아쓰기는 막힘, 못 읽은 도매꾹 옵션은 확인 표시", () => {
  const base = { ...formFromPrepare(prep), attrs: { 수량: "1" } };
  const rows = [{ name: "블랙", axisValue: "", priceDelta: 0 }, { name: "화이트", axisValue: "", priceDelta: 0 }];
  assert.equal(canRegister(registerGate(prep, { ...base, options: rows, axis: "색상" })), true);
  const crammed = registerGate(prep, { ...base, attrs: { 수량: "1", 색상: "블랙, 화이트" } });
  assert.match(crammed.find((i) => i.id === "attributes")?.why ?? "", /줄을 나누십시오/);
  const unread = registerGate({ ...prep, source: { ...prep.source, optionCount: 4, options: null } }, { ...base, attrs: { 수량: "1", 색상: "블랙" } });
  assert.equal(unread.find((i) => i.id === "options")?.warn, true);
  assert.equal(formFromPrepare({ ...prep, source: { ...prep.source, options: [{ name: "블랙", delta: 0, qty: 3, hidden: false }, { name: "화이트", delta: 500, qty: 0, hidden: false }, { name: "레드", delta: 0, qty: 0, hidden: true }] } }).options.length, 2, "숨긴 옵션은 뺀다");
});
