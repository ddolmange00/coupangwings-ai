// 매일 소싱(키워드 → 상품 → 초안 → AI 재검증 → 승인 대기함) 트리거 — 실행 중인 카이브라 AI 서버의
// POST /api/sourcing-run 을 부른다. 수집 완료(/api/refresh)가 자동으로 같은 것을 부르므로 이 스크립트는
// 관제 크론의 **보험**이다(수집이 죽었거나 서버가 늦게 켜진 날). 오늘 이미 돌았으면 서버가 스스로 건너뛴다.
//
//   node scripts/run-daily-sourcing.mjs        (관제 job: 매일 19:30·21:30, 대시보드가 켜져 있을 때만)
const PORT = Number(process.env.PORT || 3000);
const url = `http://127.0.0.1:${PORT}/api/sourcing-run`;
try {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trigger: "cron" }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json();
  console.log(JSON.stringify({ ok: body.ok, started: body.started, reason: body.reason }));
  if (!body.ok) {
    console.error(`소싱 시작 거부 — ${body.reason ?? "사유 없음"}`);
    process.exit(1);
  }
} catch (error) {
  console.error(`카이브라 AI 서버(${url}) 호출 실패 — ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
