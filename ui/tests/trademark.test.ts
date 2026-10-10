import assert from "node:assert/strict";
import test from "node:test";
import type { RegisterPrepare } from "../src/lib/api/contract/drafts.ts";
import type { TrademarkHit, TrademarkVerdict } from "../src/lib/api/contract/trademark.ts";
import { trademarkGate, type RegisterForm } from "../src/lib/review/register.ts";
import { trademarkBadgeText, triageDraft } from "../src/lib/review/labels.ts";

/** 상표 게이트(prepare.trademark → 등록 점검 한 줄) — create 가 같은 판정·같은 확인 규칙으로 다시 막는다 */

const hit = (level: TrademarkHit["level"], id = "tm-trader-joes", brand = "트레이더조(Trader Joe's)"): TrademarkHit => ({
  id,
  brand,
  brandId: "trader-joes",
  category: "retail",
  level,
  why: level === "BLOCK" ? "상표 + 모조품 표기(정품 공장) — 위조품 판매는 상표법 위반(형사)이라 등록하지 않습니다" : "브랜드가 보입니다",
  evidence: [{ where: "photo", alias: "trader joes", snippet: "TRADER / JOE'S", url: "u", confidence: "high", compat: false }],
});
const verdict = (hits: TrademarkHit[], extra: Partial<TrademarkVerdict> = {}): TrademarkVerdict => ({
  level: hits.find((h) => h.level === "BLOCK") ? "BLOCK" : hits.find((h) => h.level === "GATE") ? "GATE" : hits.find((h) => h.level === "IP") ? "IP" : null,
  hits,
  signals: [],
  logo: { status: "read", checkedAt: "t", model: "m", asked: 2, unreadable: [], note: "사진 2장 로고 판독함" },
  kipris: { status: "no-key", note: "KIPRIS 키 없음 — 사전·사진 판독만", terms: [] },
  checked: { titles: 1, descLines: 0, photoImages: 2, logoImages: 2 },
  notes: [],
  reason: null,
  ...extra,
});
const gate = (v: TrademarkVerdict | null | undefined, ack: Record<string, string> = {}) =>
  trademarkGate({ trademark: v } as unknown as RegisterPrepare, { trademarkAck: ack } as RegisterForm);

test("상표 게이트 — 차단은 확인으로 못 풀고(id trademarkBlock), 판정 불가도 막는다", () => {
  const g = gate(verdict([hit("BLOCK")]), { "tm-trader-joes": "정품 매입 증빙 있음(거래명세서)" });
  assert.deepEqual([g.id, g.ok], ["trademarkBlock", false]);
  assert.match(g.why, /상표 차단 — 트레이더조/);
  const unread = gate(verdict([], { reason: "상표 사전(brands.json)을 읽지 못했습니다" }));
  assert.deepEqual([unread.id, unread.ok], ["trademarkBlock", false]);
});

test("상표 게이트 — 확인 대상은 항목마다 10자 이상 이유가 있어야 통과(id trademark — 사람 확인)", () => {
  const v = verdict([hit("GATE")]);
  assert.deepEqual([gate(v).id, gate(v).ok], ["trademark", false]);
  assert.equal(gate(v, { "tm-trader-joes": "괜찮음" }).ok, false, "짧은 이유");
  const ok = gate(v, { "tm-trader-joes": "권리자에게 판매 허락을 받았음" });
  assert.deepEqual([ok.ok, ok.warn], [true, true]);
});

test("상표 게이트 — 호환 표기·로고 판독 못 함은 경고, 옛 서버 응답(없음)은 경고로 넘긴다(서버가 다시 판정)", () => {
  const compat = gate(verdict([hit("IP", "tm-iphone", "아이폰(iPhone)")]));
  assert.deepEqual([compat.ok, compat.warn], [true, true]);
  assert.match(compat.why, /호환 표기 아이폰/);
  const unread = gate(verdict([], { logo: { status: "failed", checkedAt: "t", model: null, asked: 1, unreadable: [{ url: "u", error: "시간 초과" }], note: "로고 판독 못 함 — 사진을 직접 보십시오('없음' 아님)" } }));
  assert.deepEqual([unread.ok, unread.warn], [true, true]);
  assert.match(unread.why, /없음' 아님/);
  assert.deepEqual([gate(undefined).ok, gate(undefined).warn], [true, true]);
  // 이미지 문구 검사는 있는데 로고는 안 물은 옛 검사 — '없음'이 아니라 경고
  const notRun = { status: "not-run" as const, checkedAt: null, model: null, asked: 0, unreadable: [], note: "사진 로고 판독을 아직 안 했습니다" };
  const old = trademarkGate({ trademark: verdict([], { logo: notRun }), imageScan: { scannedAt: "t", model: "m", urls: [], hero: null, findings: [], error: null } } as unknown as RegisterPrepare, { trademarkAck: {} } as RegisterForm);
  assert.deepEqual([old.ok, old.warn], [true, true]);
  assert.match(old.why, /아직 안 했습니다/);
  const clean = gate(verdict([]));
  assert.equal(clean.ok, true);
  assert.match(clean.why, /안전하다는 뜻은 아닙니다/);
});

test("검수 목록 — 상표 차단은 막힘, 상표 의심은 확인할 것, 호환 표기는 배지만", () => {
  const base = { price: { low: 9000, mid: 12000, high: 15000, floor: 8000 }, marginRate: 0.3, marginRateAtPrice: 0.3, supplyCost: 5000, priceBasis: "confirmed" as const, blockers: 0, warnings: 0 };
  assert.equal(triageDraft(base).issue, "ready");
  const block = triageDraft({ ...base, trademark: { level: "BLOCK", brands: ["트레이더조(Trader Joe's)"] } });
  assert.equal(block.issue, "blocked");
  assert.equal(block.notes[0], "상표 차단 — 트레이더조(Trader Joe's)");
  const gated = triageDraft({ ...base, trademark: { level: "GATE", brands: ["스탠리(Stanley)"] } });
  assert.deepEqual([gated.issue, gated.notes[0]], ["check", "상표 의심 — 스탠리(Stanley)"]);
  assert.equal(triageDraft({ ...base, trademark: { level: "IP", brands: ["아이폰(iPhone)"] } }).issue, "ready");
  assert.equal(trademarkBadgeText({ trademark: { level: "IP", brands: ["아이폰(iPhone)"] } }), "호환 표기 — 아이폰(iPhone)");
  assert.equal(trademarkBadgeText({}), null);
});

test("[검수 2·3] 로고 판독 안 됨은 이유를 적어야 통과 · 등록 거절이 돌려준 새 항목을 화면 판정에 얹으면 이유 칸이 생긴다", async () => {
  const { mergeTrademarkHits } = await import("../src/lib/api/contract/trademark.ts");
  const unread = hit("GATE", "tm-logo-unread", "로고 판독 안 됨");
  const v = verdict([unread]);
  assert.equal(gate(v).ok, false);
  assert.equal(gate(v, { "tm-logo-unread": "사진 12장을 직접 봤고 로고 없음" }).ok, true);
  // 등록 준비 때는 없던 항목(제출한 상품명으로 새로 걸림) — 얹으면 게이트가 그 이유를 요구한다
  const before = verdict([]);
  const merged = mergeTrademarkHits(before, [hit("GATE", "tm-snoopy", "스누피(Snoopy)")]);
  assert.equal(merged.level, "GATE");
  assert.deepEqual(merged.hits.map((h) => h.id), ["tm-snoopy"]);
  assert.equal(gate(merged).ok, false);
  assert.equal(gate(merged, { "tm-snoopy": "권리자에게 판매 허락을 받았음" }).ok, true);
  // 같은 id 는 서버 것으로 바뀌고, 판정이 없던 옛 응답에도 얹힌다
  assert.equal(mergeTrademarkHits(verdict([hit("IP")]), [hit("BLOCK")]).level, "BLOCK");
  assert.equal(mergeTrademarkHits(null, [hit("GATE")]).hits.length, 1);
});
