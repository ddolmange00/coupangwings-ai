<script lang="ts">
  import type { RunsRes } from "$lib/api/contract/setup";
  import { startDailyRun, syncDrafts } from "$lib/api/setup";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";

  /**
   * S6 자동 실행 · 수집 이력 — 매일 소싱 지금 실행 · 승인대기 폴더와 맞추기 · 마지막 실행 결과(상품별 한 줄) ·
   * 수집 이력(단계·날짜·성공/전체·실패·적재) · 선별 제외 사유 · 수집 규모 · 시장가 엑셀.
   * 🔴 자동 조건을 저장하지 않았으면 실행을 막는다(자동은 저장된 조건으로만 돈다 — 완료 조건 ①).
   */
  type RunsOk = Extract<RunsRes, { ok: true }>;
  let { runs, autoDirty, part, onreload }: { runs: RunsOk; autoDirty: boolean; part: "automation" | "history"; onreload: () => Promise<void> } = $props();

  const TRIGGER: Record<string, string> = { manual: "화면 버튼", collection: "수집 뒤 자동", cron: "예약 실행" };
  const trig = (t: string | null) => (t ? (TRIGGER[t] ?? t) : "");
  const stamp = (iso: string | null) => (iso ? formatAsOf(iso).text : "—");
  const n = (v: number) => v.toLocaleString("ko-KR");
  const d = $derived(runs.daily);
  const DRAFT_LABEL: Record<string, string> = { draft: "초안", ai_reviewed: "검수 대기", approved: "승인", listed: "등록됨", dropped: "접음" };
  const GATE_LABEL: Record<string, string> = { candidate: "확인 대기", confirmed: "확인됨", starred: "관심", rejected: "제외" };

  let busy = $state<"run" | "sync" | null>(null);
  let msg = $state<{ tone: "ok" | "warn" | "danger"; text: string } | null>(null);
  async function run() {
    busy = "run";
    msg = null;
    const r = await startDailyRun();
    busy = null;
    msg = !r.ok ? { tone: "danger", text: `시작하지 못했습니다 — ${r.reason}` } : { tone: r.started ? "ok" : "warn", text: r.message };
    await onreload();
  }
  async function sync() {
    busy = "sync";
    msg = null;
    const r = await syncDrafts();
    busy = null;
    msg = !r.ok
      ? { tone: "danger", text: `맞추지 못했습니다 — ${r.reason}` }
      : { tone: r.errors.length ? "warn" : "ok", text: `폴더 판정 들여옴 — 승인 ${r.approved} · 반려 ${r.rejected} · 새로 낸 초안 ${r.written}${r.skipped ? ` · 건너뜀 ${r.skipped}` : ""}${r.errors.length ? ` · 문제 ${r.errors.length}건: ${r.errors.slice(0, 2).join(" | ")}` : ""}` };
    await onreload();
  }

  // 실행 중이면 5초마다 다시 읽는다(셸과 같은 진행 값) — 끝나면 멈춘다
  $effect(() => {
    if (!d.running) return;
    const t = setInterval(() => void onreload(), 5_000);
    return () => clearInterval(t);
  });
</script>

{#if part === "automation"}
  <div class="panel">
    <div class="status" class:running={d.running}>
      {#if d.running}
        <p><b>매일 소싱 실행 중</b> · {stamp(d.startedAt)} 시작 · {trig(d.trigger)}</p>
        <p class="sub" role="status">지금: {d.current ?? "준비 중"}</p>
      {:else if runs.lastRun}
        <p>마지막 매일 소싱 <b>{runs.lastRun.snapshotDate}</b> · {runs.lastRun.finishedAt ? `${stamp(runs.lastRun.finishedAt)} 끝남` : "끝난 기록 없음 — 진행 중이거나 앱 종료로 중단"}</p>
        {#if runs.lastRun.note}<p class="sub">{runs.lastRun.note}</p>{/if}
      {:else}
        <p>아직 자동 실행 기록이 없습니다.</p>
      {/if}
      {#if d.error}<p class="msg danger">마지막 실행이 중단됐습니다 — {d.error}</p>{/if}
    </div>
    <div class="acts">
      <Button kind="primary" disabled={autoDirty || d.running} busy={busy === "run"} busyLabel="시작하는 중…" onclick={() => void run()}>매일 소싱 지금 실행</Button>
      <Button busy={busy === "sync"} busyLabel="맞추는 중…" onclick={() => void sync()}>승인대기 폴더와 맞추기</Button>
      <Button kind="quiet" href="/api/v2/sourcing/export.xls" reload icon="outbound">시장가 엑셀 내려받기</Button>
    </div>
    {#if autoDirty}<p class="msg warn">자동 조건에 저장하지 않은 변경이 있습니다 — 자동 실행은 저장된 조건만 씁니다. 위에서 먼저 저장하십시오.</p>{/if}
    {#if msg}<p class="msg {msg.tone}" role="status">{msg.text}</p>{/if}
    <p class="sub">저장된 자동 조건으로 백그라운드에서 돕니다(수십 분). 오늘 이미 끝났으면 다시 돌지 않습니다. 결과 초안은 검수 화면으로 갑니다.</p>
    {#if Object.keys(runs.drafts).length}
      <p class="counts">초안 상태 — {Object.entries(runs.drafts).map(([k, v]) => `${DRAFT_LABEL[k] ?? k} ${n(v)}`).join(" · ")}</p>
    {/if}
    {#if d.details.length}
      <details class="fold disclosure" open>
        <summary>마지막 실행 결과 — 키워드마다 한 줄 · 고른 사유 · 상품별 한 줄 ({d.details.length}줄)</summary>
        <!-- "  사유 ✓·!·?" 줄 = 키워드를 고른 사유(lib/dailySourcing.ts runDetails) — 좋은 점·주의는 왼쪽 선 톤 색, 손상은 실패처럼 빨강 -->
        <ul class="lines plain">{#each d.details as line, i (i)}<li class:bad={line.trimStart().startsWith("!") || line.startsWith("  사유 기록 손상")} class:sub1={line.startsWith("  ")} class:good={line.startsWith("  사유 ✓")} class:caution={line.startsWith("  사유 !")}>{line.trim().replace(/^[·!] /, "")}</li>{/each}</ul>
      </details>
    {:else if runs.lastRun}
      <p class="sub">상품별 한 줄은 이 앱이 켜져 있는 동안 돌린 실행만 보입니다(재시작 뒤에는 요약 한 줄).</p>
    {/if}
  </div>
{:else}
  <div class="panel">
    {#if runs.scale}
      <p class="counts">수집 규모 — 키워드 <b class="num">{n(runs.scale.distinctKeywords)}</b>개 · {runs.scale.days}일({runs.scale.firstDay ?? "—"} ~ {runs.scale.lastDay ?? "—"}) · 최근 시드 {runs.scale.seeds}개 <span class="sub">· {stamp(runs.scale.computedAt)} 계산</span></p>
    {:else}
      <p class="sub">수집 규모를 모릅니다 — {runs.scaleReason}</p>
    {/if}
    {#if runs.history.length === 0}
      <p class="sub">수집 이력이 없습니다 — 탐색에서 [최신 수집]을 한 번 돌리면 여기에 쌓입니다.</p>
    {:else}
      <div class="scroll">
        <table>
          <thead><tr><th class="l">단계</th><th class="l">날짜</th><th>성공/전체</th><th>실패</th><th>적재</th><th class="l">끝남</th></tr></thead>
          <tbody>
            {#each runs.history as r (r.runId)}
              <tr>
                <td class="l">{r.tierLabel}{#if !r.finishedAt}<span class="live"> 진행 중</span>{/if}</td>
                <td class="l">{r.snapshotDate}</td>
                <td class="num">{n(r.seedsOk)}/{n(r.seedsTotal)}</td>
                <td class="num" class:bad={r.seedsFailed > 0}>{n(r.seedsFailed)}</td>
                <td class="num">{n(r.rowsWritten)}</td>
                <td class="l sub">{stamp(r.finishedAt)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="sub">실패를 숨기지 않습니다 — 실패 수가 있으면 그 단계 재료가 일부 빠졌습니다.</p>
    {/if}
    {#if runs.gate}
      <p class="counts">후보 선별 — {Object.entries(runs.gate.counts).map(([k, v]) => `${GATE_LABEL[k] ?? k} ${n(v)}`).join(" · ") || "아직 선별 전"} · 공급 수집 {runs.gate.supplyDays}일</p>
      {#if runs.gate.rejected.length}
        <details class="fold disclosure">
          <summary>선별 제외 사유 (수요 높은 순 {runs.gate.rejected.length}개)</summary>
          <ul class="lines">{#each runs.gate.rejected as x (x.keyword)}<li><b>{x.keyword}</b> <span class="sub">수요 {n(x.baseQc)} — {x.note}</span></li>{/each}</ul>
        </details>
      {/if}
    {:else}
      <p class="sub">후보 선별을 읽지 못했습니다 — {runs.gateReason}</p>
    {/if}
  </div>
{/if}

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    font-size: 14px;
  }
  .status {
    padding: 10px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  /* E-1 진행 = 보라 */
  .status.running {
    border-color: var(--accent-line);
    background: var(--accent-tint);
  }
  .status p {
    margin: 0;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .msg {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .msg.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .msg.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .msg.danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .counts {
    margin: 0;
    font-size: 13px;
  }
  .fold summary {
    color: var(--ink-2);
    font-size: 13px;
    cursor: pointer;
  }
  .lines {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 6px 0 0;
    padding-left: 20px;
    font-size: 13px;
  }
  .lines.plain {
    padding-left: 0;
    list-style: none;
  }
  .lines li.sub1 {
    padding-left: 16px;
    color: var(--ink-2);
  }
  .bad {
    color: var(--danger);
  }
  .lines li.good {
    border-left: 2px solid var(--ok);
  }
  .lines li.caution {
    border-left: 2px solid var(--warn);
  }
  .live {
    color: var(--accent-strong);
    font-weight: 600;
  }
  .scroll {
    overflow-x: auto;
  }
  table {
    width: 100%;
    min-width: 520px;
    border-collapse: collapse;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    padding: 7px 12px 7px 0;
    text-align: right;
    white-space: nowrap;
  }
  th {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  tbody tr {
    border-top: var(--line);
  }
  tbody tr:hover {
    background: var(--hover);
  }
  .l {
    text-align: left;
  }
</style>
