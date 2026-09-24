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
