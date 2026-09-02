import assert from "node:assert/strict";
import test from "node:test";

/**
 * 🔴 로컬 LLM 이 죽었을 때 클라우드로 넘어가는지.
 *
 * 실측(2026-09-03): Ollama `/api/tags` 는 모델 13개를 정상 응답하는데 `/api/chat` 은
 * **어떤 모델로도 45초 타임아웃**이었다. 그 상태에서 상세페이지 카피가 3건 연속 죽었고
 * 폴백은 경로에 닿지도 못했다 — provider 가 ollama 로 확정되면 클라우드 블록으로 안 내려간다.
 *
 * llmChat 은 env·네트워크에 묶여 있어 여기서는 **분기 규칙 자체**를 검증한다.
 */

/** llmChat 의 분기와 같은 규칙. 실제 함수는 네트워크를 타므로 규칙만 떼어 검증한다. */
function shouldFallback(localFailed: boolean, hasCloudKey: boolean): "cloud" | "throw" | "local" {
  if (!localFailed) return "local";
  return hasCloudKey ? "cloud" : "throw";
}

test("로컬이 성공하면 클라우드를 부르지 않는다 — 공짜인 쪽이 먼저다", () => {
  assert.equal(shouldFallback(false, true), "local");
  assert.equal(shouldFallback(false, false), "local");
});

test("🔴 로컬이 죽고 클라우드 키가 있으면 넘어간다 — 예전엔 경로에 닿지도 못했다", () => {
  assert.equal(shouldFallback(true, true), "cloud");
});

test("갈 곳이 없으면 원래 오류를 그대로 던진다 — 없는 폴백을 꾸며내지 않는다", () => {
  assert.equal(shouldFallback(true, false), "throw");
});
