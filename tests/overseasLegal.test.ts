import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { GateHit, GateLevel } from "../lib/legalGateView.ts";
import { overseasLegalPath, type OverseasLegalBook } from "../lib/overseasLegal.ts";

// 규칙표 원본(defaults) — 순수 함수에 그대로 넘긴다
const book = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "defaults", "legal_gates.json"), "utf-8")) as { overseas: OverseasLegalBook }).overseas;

function hit(id: string, level: GateLevel): GateHit {
  return { id, level, label: id, detail: "", action: "확인하십시오", matchedOn: "" };
}
const ELEC = hit("cert-electric", "CERT");
const LIVING = hit("cert-living", "CERT");

test("규칙표 overseas 부 — 별표13 원문 조회 출처·시행일을 적는다", () => {
  assert.match(book.source, /273575\(시행규칙\)/);
  assert.match(book.source, /시행 2026-08-27/);
  assert.ok(book.proxyExempt.length >= 50);
  assert.equal(new Set(book.proxyExempt.map((r) => r.id)).size, book.proxyExempt.length, "행 id 중복 없음");
});

test("구매대행 + 별표13 품목(가습기) → 고지 후 가능 · 고지 문구 2줄 · 사람이 품목 행 확인", () => {
  const r = overseasLegalPath("overseas_proxy", [ELEC], { name: "초음파 가습기 3L", book });
  assert.equal(r.status, "notice");
  assert.deepEqual(r.exemptRows.map((x) => x.id), ["b13-1-humidifier"]);
  assert.equal(r.classificationNeeded, true);
  assert.deepEqual(r.notice, book.proxyNotice.always);
  // 제품에 KC 표시가 있으면 도안+번호 고지(§57①) — 번호가 없으면 사람 확인
  const marked = overseasLegalPath("overseas_proxy", [ELEC], { name: "초음파 가습기", book, kcMarked: true });
  assert.equal(marked.status, "gate");
  assert.match(marked.notice!.at(-1)!, /번호 확인 필요/);
  const numbered = overseasLegalPath("overseas_proxy", [ELEC], { name: "초음파 가습기", book, kcMarked: true, certNumbers: ["HU07001-20001"] });
  assert.equal(numbered.status, "notice");
  assert.match(numbered.notice!.at(-1)!, /HU07001-20001/);
});

test("구매대행 + 별표13 에 없는 전기용품 → 차단 · 휴대폰 충전기는 직류전원장치 특례에서 빠진다", () => {
  const charger = overseasLegalPath("overseas_proxy", [ELEC], { name: "고속 휴대폰충전기 어댑터 25W", book });
  assert.equal(charger.status, "blocked");
  assert.deepEqual(charger.exemptRows, []);
  const adapter = overseasLegalPath("overseas_proxy", [ELEC], { name: "노트북 어댑터 19V", book });
  assert.equal(adapter.status, "notice", "직류전원장치(휴대전화 충전기 아님) — 별표13 1. 차.");
  // 사람이 공급자적합성 대상으로 확인하면 차단 대신 사람 확인(사유 보존)
  const confirmed = overseasLegalPath("overseas_proxy", [ELEC], {
    name: "고속 휴대폰충전기 어댑터 25W",
    book,
    kcClassConfirmed: { kind: "supplier_conformity", reason: "safetykorea 품목 분류 확인" },
  });
  assert.equal(confirmed.status, "gate");
  assert.match(confirmed.steps[0]!.text, /safetykorea 품목 분류 확인/);
});

test("구매대행 + 어린이제품 → 차단(어린이제품법 §30)", () => {
  const r = overseasLegalPath("overseas_proxy", [hit("cert-kids", "CERT")], { name: "아기 원목 장난감", book });
  assert.equal(r.status, "blocked");
  assert.match(r.steps[0]!.text, /§30/);
});

test("🔴 구매대행 + 생활용품 — 안전확인대상은 전부 가능(§35 3호) · 안전인증 가스라이터는 차단 · 압력솥은 특례", () => {
  const tent = overseasLegalPath("overseas_proxy", [LIVING], { name: "원터치 캠핑 텐트", book });
  assert.equal(tent.status, "notice");
  assert.match(tent.steps[0]!.text, /§35 3호/);
  assert.notEqual(tent.notice, null);
  assert.equal(overseasLegalPath("overseas_proxy", [LIVING], { name: "터보 가스라이터", book }).status, "blocked");
  assert.equal(overseasLegalPath("overseas_proxy", [LIVING], { name: "USB라이터 충전식", book }).status, "notice", "전기 라이터는 가스라이터 행이 아니다");
  const cooker = overseasLegalPath("overseas_proxy", [LIVING], { name: "스테인리스 압력솥 6L", book });
  assert.deepEqual([cooker.status, cooker.exemptRows[0]?.id], ["notice", "b13-2-pressure-cooker"]);
});

test("구매대행 + 전파 → 사람 확인 · BLOCK 은 방식과 무관 · 목록통관 배제 표시", () => {
  assert.equal(overseasLegalPath("overseas_proxy", [hit("cert-radio", "CERT")], { name: "블루투스 스피커", book }).status, "gate");
  assert.equal(overseasLegalPath("overseas_proxy", [hit("block-drug", "BLOCK")], { name: "x", book }).status, "blocked");
  const food = overseasLegalPath("overseas_proxy", [hit("gate-health-food", "GATE")], { name: "비타민", book });
  assert.deepEqual([food.status, food.listClearanceExcluded, food.notice], ["gate", true, null], "건기식 — 일반 수입신고, 전안법 고지 대상 아님");
  assert.deepEqual([overseasLegalPath("overseas_proxy", [], { name: "플라스틱 화분", book }).status], ["allowed"]);
});

test("🔴 사입 + KC 대상 → 인증번호 필수('인증대상 아님 사유' 통과 없음)", () => {
  const none = overseasLegalPath("overseas_stock", [ELEC], { name: "초음파 가습기", book });
  assert.deepEqual([none.status, none.requiresCertNumber, none.notice], ["blocked", true, null]);
  assert.match(none.steps[0]!.text, /수입업자/);
  assert.equal(overseasLegalPath("overseas_stock", [ELEC], { name: "초음파 가습기", book, certNumbers: ["  "] }).status, "blocked", "빈 번호는 없음");
  const ok = overseasLegalPath("overseas_stock", [ELEC], { name: "초음파 가습기", book, certNumbers: ["HU07001-20001"] });
  assert.equal(ok.status, "gate");
  // 사입 어린이제품 — 구매대행처럼 법이 통째로 막지는 않지만 수입자로서 인증번호가 없으면 차단
  assert.equal(overseasLegalPath("overseas_stock", [hit("cert-kids", "CERT")], { name: "아기 장난감", book }).status, "blocked");
  assert.equal(overseasLegalPath("overseas_stock", [hit("ip-brand", "IP")], { name: "x", book }).status, "allowed");
});
