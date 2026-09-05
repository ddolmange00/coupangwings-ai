// 키워드·소싱 수집 트리거 — 실행 중인 카이브라 AI 서버의 POST /api/refresh 를 부른다.
//
// 수집 자체(전 카테고리 시드 → 데이터랩 인기검색어 → 후속 수집·분류)는 앱 프로세스 안에서
// 돈다(lib/sourcingCollector.runSourcingCollection). 여기서는 시작만 시키고 바로 끝나므로
// 오케스트레이터 타임아웃과 무관하다. 앱이 꺼져 있으면 실패다 — 커맨드 센터 job 은
// requires_health 로 그 경우를 먼저 걸러 "skipped" 로 남긴다(매일 실패 기록이 쌓이지 않게).
//
//   node scripts/collect-keywords.mjs        (관제 job: 매일 18:00)
const PORT = Number(process.env.PORT || 3000);
const url = `http://127.0.0.1:${PORT}/api/refresh`;
try {
  const res = await fetch(url, { method: "POST", signal: AbortSignal.timeout(15_000) });
  const body = await res.json();
  console.log(JSON.stringify(body));
  if (!body.ok) { console.error(`수집 시작 거부 — ${body.reason ?? "사유 없음"}`); process.exit(1); }
  console.log(body.started ? `수집 시작 — ${body.reason}` : `이미 진행 중 — ${body.reason}`);
} catch (error) {
  console.error(`카이브라 AI 서버(${url}) 호출 실패 — ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
