import assert from "node:assert/strict";
import test from "node:test";
import { checkLogin, checkSignup, waitView } from "../src/lib/shell/authFlow.ts";
import { navItemsFor } from "../src/lib/shell/nav.ts";

const ok = { name: "민수", password: "password1", confirm: "password1", note: "" };

test("가입 요청 검사 — 서버와 같은 한도, 첫 문제 하나만", () => {
  assert.equal(checkSignup(ok), null);
  assert.equal(checkSignup({ ...ok, name: " 가 " })?.field, "name");
  assert.equal(checkSignup({ ...ok, name: "가".repeat(13) })?.reason, "이름은 2~12자로 적어 주십시오");
  assert.equal(checkSignup({ ...ok, name: "대표" })?.field, "name");
  assert.equal(checkSignup({ ...ok, name: "Admin" })?.field, "name", "예약 이름은 대소문자 무시");
  assert.equal(checkSignup({ ...ok, name: "민\u0007수" })?.field, "name");
  assert.equal(checkSignup({ ...ok, password: "short", confirm: "short" })?.field, "password");
  assert.equal(checkSignup({ ...ok, confirm: "password2" })?.reason, "두 비밀번호가 다릅니다");
  assert.equal(checkSignup({ ...ok, note: "가".repeat(41) })?.field, "note");
  assert.equal(checkSignup({ ...ok, note: "가".repeat(40) }), null);
  // 이름 칸이 비어 있으면 비밀번호 문제보다 먼저 이름을 알려 준다
  assert.equal(checkSignup({ name: "", password: "", confirm: "x", note: "" })?.field, "name");
});

test("로그인 검사 — 빈 칸만 막고 나머지는 서버 사유", () => {
  assert.equal(checkLogin(" ", "x"), "이름을 입력해 주십시오");
  assert.equal(checkLogin("민수", ""), "비밀번호를 입력해 주십시오");
  assert.equal(checkLogin("민수", "아무거나"), null);
});

test("대기 화면 — 대기는 진행(보라), 승인은 초록, 거절·차단은 빨강", () => {
  assert.equal(waitView("pending").tone, "progress");
  assert.equal(waitView("active").tone, "ok");
  assert.equal(waitView("rejected").tone, "danger");
  assert.equal(waitView("blocked").band, "차단됨");
});

test("동업자 메뉴에는 설정이 없다", () => {
  assert.ok(navItemsFor("owner").some((i) => i.id === "settings"));
  assert.ok(!navItemsFor("partner").some((i) => i.id === "settings"));
  assert.equal(navItemsFor("partner").length, navItemsFor("owner").length - 1);
});

import { isWarningAction, logKind, settingsTab, uaLabel } from "../src/lib/shell/people.ts";

test("설정 표시 규칙 — 기기 이름 · 탭 · 종류 · 경고 행동", () => {
  assert.equal(uaLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36"), "Chrome · macOS");
  assert.equal(uaLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"), "Safari · iOS");
  assert.equal(uaLabel("Mozilla/5.0 (Linux; Android 15) KAKAOTALK 10.8.0"), "카카오톡 · Android");
  assert.equal(uaLabel(null), "—");
  assert.equal(uaLabel("curl/8.5.0"), "curl/8.5.0");
  assert.equal(settingsTab("log"), "log");
  assert.equal(settingsTab("nope"), "people");
  assert.equal(logKind("account"), "account");
  assert.equal(logKind(null), "all");
  assert.equal(logKind("coupang"), "coupang");
  assert.equal(logKind("decision"), "decision");
  assert.equal(logKind("zzz"), "all");
  assert.ok(isWarningAction("로그인 실패 5회 → 10분 잠김"));
  assert.ok(isWarningAction("차단된 계정 로그인 시도"));
  assert.ok(!isWarningAction("가입 승인"));
});
