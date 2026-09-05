// resolveProducts 의 실제 의존 묶음 — 실체는 lib/sourcingDeps.ts 한 벌이다(화면·자동화·스크립트 공용).
// 이 파일은 기존 스크립트 호출부(probe-*.mjs)의 import 경로를 지키기 위한 얇은 위임이다.
export async function realProductDeps() {
  const { realProductDeps: real } = await import("../lib/sourcingDeps.ts");
  return real();
}

export async function realRunDeps() {
  const { realRunDeps: real } = await import("../lib/sourcingDeps.ts");
  return real();
}
