<script lang="ts">
  import type { OpsGroupRow, SalesRes } from "$lib/api/contract/results";
  import { snapshotSales } from "$lib/api/results";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import { barPct, GROUPS, pct, ratioWithBase, SORTS, sortGroups, won, type ResultsQuery } from "./labels";

  /**
   * S12 판매 기록 — 합계 줄(값마다 분모) · 기간 막대(누르면 표가 그 기간으로) · 묶음 표(순매출 막대 + 마진율·반품률) · 빈칸 집계 · 지금 적재.
   * 🔴 원가 미등록은 실마진에 섞지 않고 따로 센다. 주문과 못 이은 접수는 비율에 넣지 않는다(ops/page.tsx 계승).
   */
  type SalesOk = Extract<SalesRes, { ok: true }>;
  let { res, q, href, onreload }: { res: SalesOk; q: ResultsQuery; href: (patch: Partial<ResultsQuery>) => string; onreload: () => Promise<void> } = $props();

  const CHART_POINTS = 12;
  const TRIGGER: Record<string, string> = { manual: "화면 버튼", collection: "키워드 수집 뒤" };
  const trigger = (t: string) => TRIGGER[t] ?? t;
  const stamp = (iso: string | null) => (iso ? formatAsOf(iso).text : "성공 기록 없음");
  const n = (v: number) => v.toLocaleString("ko-KR");

  const runs = $derived(res.runs);
  const last = $derived(runs?.lastFinished ?? null);
  const t = $derived(res.report.totals);
  const unit = $derived(q.period === "week" ? "주" : "월");
  const windowLabel = $derived(q.at ? `${q.at} ${unit}` : "전체 적재 기간");
  const empty = $derived(res.ledgerRows.orders + res.ledgerRows.returns + res.ledgerRows.revenue === 0);
  const everOk = $derived(runs ? Object.values(runs.lastOk).some(Boolean) : false);
  const points = $derived(res.report.series.slice(-CHART_POINTS));
  const maxPoint = $derived(Math.max(0, ...points.map((p) => p.sales)));
  const rows = $derived(sortGroups(res.report.groups, q.sort));
  const maxGroup = $derived(Math.max(0, ...rows.map((g) => g.sales)));
  const groupLabel = $derived(GROUPS.find((g) => g.id === q.group)?.label ?? q.group);
  const gaps = $derived(
    [
      t.incomplete.orders > 0 ? `주문 ${t.incomplete.orders}줄` : null,
      t.incomplete.receipts > 0 ? `반품·취소 ${t.incomplete.receipts}줄` : null,
      t.incomplete.revenue > 0 ? `매출 ${t.incomplete.revenue}행` : null,
    ].filter((x): x is string => x !== null),
  );

  // 표 위 3줄 — 지금 표에서 읽히는 사실만(표본 수와 함께)
  const linked = $derived(res.report.groups.filter((g) => !g.unlinked));
  const topSales = $derived(sortGroups(linked, "sales")[0] ?? null);
  const topMargin = $derived(sortGroups(linked, "margin").find((g) => g.marginRate !== null) ?? null);
  const lowReturn = $derived(
    [...linked].filter((g) => g.returnRate !== null).sort((a, b) => (a.returnRate ?? 0) - (b.returnRate ?? 0) || b.quantity - a.quantity)[0] ?? null,
  );

  let busy = $state(false);
  let result = $state<{ tone: "ok" | "warn" | "danger"; text: string } | null>(null);
  async function snapshot() {
    busy = true;
    result = null;
    const r = await snapshotSales();
    busy = false;
    if (!r.ok) {
      result = { tone: "danger", text: `적재하지 못했습니다 — ${r.reason}` };
      return;
    }
    const counts = `주문 ${r.ordersUpserted} · 반품·취소 ${r.returnsUpserted} · 매출 ${r.revenueUpserted}행`;
    result = r.failures.length
      ? { tone: "warn", text: `${r.joined ? "이미 돌던 적재에 합류 — " : ""}${counts} 적재 · 실패·잘림 ${r.failures.length}건(아래 목록)` }
      : { tone: "ok", text: `${r.joined ? "이미 돌던 적재에 합류 — " : ""}${counts} 적재했습니다` };
    await onreload();
  }
  const reasonsOf = (g: OpsGroupRow) => g.reasons.map((r) => `${r.reason} ${r.products}개`).join(" · ");
</script>

<section class="run" aria-label="적재 상태">
  <div class="runline">
    <p>
      {#if last?.finishedAt}
        마지막 적재 <b>{stamp(last.finishedAt)}</b> · {trigger(last.trigger)} — 원장 누적 주문 {n(res.ledgerRows.orders)} · 반품·취소 {n(res.ledgerRows.returns)} · 매출 {n(res.ledgerRows.revenue)}행
      {:else}
        아직 끝난 적재가 없습니다 — [지금 적재]를 누르면 최근 30일(조회 상한)을 가져와 쌓습니다.
      {/if}
    </p>
    <Button kind="primary" icon="inbox" {busy} busyLabel="적재하는 중…" onclick={() => void snapshot()}>지금 적재</Button>
  </div>
  {#if runs}
    <p class="sub">빠짐없이 받은 마지막 적재 — 주문 {stamp(runs.lastOk.orders)} · 반품·취소 {stamp(runs.lastOk.returns)} · 매출 {stamp(runs.lastOk.revenue)}. 다음 적재는 종류별로 이 시각 이후(최대 30일)를 조회합니다.</p>
  {/if}
  {#if result}<p class="msg {result.tone}" role="status">{result.text}</p>{/if}
  {#if runs?.unfinished}
    <p class="msg warn">{stamp(runs.unfinished.startedAt)}에 시작한 적재({trigger(runs.unfinished.trigger)})가 끝난 기록이 없습니다 — 진행 중이거나 앱 종료로 중단됐습니다.</p>
  {/if}
  {#each [{ title: "못 메운 구간 — 조회 상한(30일)을 넘어 원장에 비어 있는 기간", items: runs?.gaps ?? [] }, { title: `마지막 적재에서 실패·잘림·제외 ${last?.failures.length ?? 0}건 — 나머지는 적재됐습니다`, items: last?.failures ?? [] }, { title: "상품 연결 재료를 읽다가 생긴 문제 — \"연결 안 됨\"·\"원가 미등록\"이 늘 수 있습니다", items: res.issues }] as w (w.title)}
    {#if w.items.length > 0}
      <details class="warnlist disclosure">
        <summary>{w.title} ({w.items.length})</summary>
        <ul>{#each w.items as it, i (i)}<li>{it}</li>{/each}</ul>
      </details>
    {/if}
  {/each}
</section>

{#if empty}
  {#if !runs}
    <EmptyState kind="first-use" title="아직 적재한 적이 없습니다" body="[지금 적재]를 누르면 쿠팡에서 주문·반품·매출을 가져와 쌓습니다. 적재할 때마다 기본키로 덮어써 중복 없이 누적합니다." />
  {:else if !everOk}
    <EmptyState kind="fetch-failed" title="조회가 한 번도 끝까지 성공하지 못했습니다" reason={last?.failures[0] ?? "적재는 돌았지만 기록이 비어 있습니다 — 위 실패 목록을 확인하십시오"} />
  {:else}
    <EmptyState kind="first-use" title="아직 판매 기록이 없습니다" body="첫 주문이 들어오면 여기에 쌓입니다. 쿠팡 조회 기간을 지난 기록도 여기에는 남습니다." />
  {/if}
{:else}
  <section class="totals" aria-label="합계 — {windowLabel}">
    <div class="stat key">
      <span class="lab">순매출</span>
      <b class="val num">{won(t.sales)}</b>
      <span class="sub">판매가 × 순판매 · {windowLabel}</span>
    </div>
    <div class="stat"><span class="lab">주문</span><b class="num">{n(t.orders)}건</b><span class="sub">주문 수량 {n(t.orderedQuantity)}</span></div>
    <div class="stat"><span class="lab">순판매</span><b class="num">{n(t.quantity)}개</b><span class="sub">주문 {n(t.orderedQuantity)} − 취소 {n(t.cancelQuantity)}</span></div>
    <div class="stat">
      <span class="lab">실마진(원가 등록분)</span>
      <b class="num" class:neg={t.margin !== null && t.margin < 0}>{won(t.margin)}</b>
      <span class="sub">
        {#if t.margin !== null}마진율 {ratioWithBase(t.marginRate, Math.round(t.margin), Math.round(t.marginSales))}{:else}매출 인식 전이거나 원가 미등록{/if}
        {#if t.costMissing.rows > 0} · 원가 미등록 {n(t.costMissing.rows)}행(정산 {won(t.costMissing.settlement)}) 별도{/if}
      </span>
    </div>
    <div class="stat"><span class="lab">반품률</span><b class="num">{pct(t.returnRate)}</b><span class="sub">반품 {n(t.returnQuantity)} ÷ 순판매 {n(t.quantity)}</span></div>
    <div class="stat"><span class="lab">취소율</span><b class="num">{pct(t.cancelRate)}</b><span class="sub">취소 {n(t.cancelQuantity)} ÷ 주문 {n(t.orderedQuantity)}</span></div>
  </section>
  {#if gaps.length > 0}<p class="sub">값(수량·판매가·정산액)이 비어 합계에서 뺀 것 — {gaps.join(" · ")}</p>{/if}

  <div class="controls">
    <div class="ctl" role="group" aria-label="기간">
      <span class="clab">기간</span>
      {#each [{ id: "week", label: "주" }, { id: "month", label: "월" }] as const as p (p.id)}
        <a class="chip" class:on={q.period === p.id} aria-current={q.period === p.id ? "true" : undefined} href={href({ period: p.id, at: null })} data-sveltekit-noscroll>{p.label}</a>
      {/each}
    </div>
    <div class="ctl" role="group" aria-label="묶음">
      <span class="clab">묶음</span>
      {#each GROUPS as g (g.id)}
        <a class="chip" class:on={q.group === g.id} aria-current={q.group === g.id ? "true" : undefined} href={href({ group: g.id })} data-sveltekit-noscroll>{g.label}</a>
      {/each}
    </div>
    <div class="ctl" role="group" aria-label="정렬">
      <span class="clab">정렬</span>
      {#each SORTS as s (s.id)}
        <a class="chip" class:on={q.sort === s.id} aria-current={q.sort === s.id ? "true" : undefined} href={href({ sort: s.id })} data-sveltekit-noscroll>{s.label}</a>
      {/each}
    </div>
  </div>

  <section class="card">
    <header class="chead">
      <h3>최근 {points.length}{unit} 순매출·실마진</h3>
      {#if q.at}
        <a class="clear" href={href({ at: null })} data-sveltekit-noscroll>{q.at} {unit} 선택 해제</a>
      {:else}
        <span class="sub">막대를 누르면 아래 표가 그 기간으로 좁혀집니다</span>
      {/if}
    </header>
    {#if points.length === 0}
      <p class="sub pad">날짜가 적힌 행이 없어 추이를 그릴 수 없습니다.</p>
    {:else}
      <nav class="bars" aria-label="기간 선택">
        {#each points as p (p.period)}
          {@const on = q.at === p.period}
          <a
            class="barcol"
            class:on
            href={href({ at: on ? null : p.period })}
            data-sveltekit-noscroll
            aria-current={on ? "true" : undefined}
            title="{p.period} — 순매출 {won(p.sales)} · 실마진 {p.margin === null ? '원가 등록분 없음' : won(p.margin)} · 주문 {p.orders} · 반품 {p.returnQuantity}"
          >
            <span class="track">
              <span class="bar" style:height="{barPct(p.sales, maxPoint)}%">
                <span class="mbar" style:height="{p.margin === null || p.sales <= 0 ? 0 : barPct(p.margin, p.sales)}%"></span>
              </span>
            </span>
            <span class="plab">{q.period === "week" ? p.period.slice(5) : p.period.slice(2)}</span>
          </a>
        {/each}
      </nav>
      <p class="legend sub"><i class="sw s"></i>순매출 <i class="sw m"></i>실마진(원가 등록분) · 막대 높이는 이 {points.length}{unit} 중 최대 {won(maxPoint)} 기준</p>
      <details class="numtable disclosure">
        <summary>기간별 수치 표</summary>
        <div class="scroll">
          <table>
            <thead><tr><th>기간</th><th>주문</th><th>순판매</th><th>취소</th><th>순매출</th><th>반품</th><th>실마진</th></tr></thead>
            <tbody>
              {#each points as p (p.period)}
                <tr><td>{p.period}</td><td>{p.orders}</td><td>{p.quantity}</td><td>{p.cancelQuantity}</td><td>{won(p.sales)}</td><td>{p.returnQuantity}</td><td>{p.margin === null ? "원가 등록분 없음" : won(p.margin)}</td></tr>
              {/each}
            </tbody>
          </table>
        </div>
      </details>
    {/if}
  </section>

  <ul class="facts">
    {#if !topSales}
      <li>카테고리로 이은 상품이 아직 없어 묶음끼리 비교할 수 없습니다 — 아래 표의 "연결 안 됨" 사유를 확인하십시오.</li>
    {:else}
      <li>순매출 1위 <b>{topSales.label}</b> — {won(topSales.sales)}(순판매 {n(topSales.quantity)}개)</li>
      <li>
        {#if topMargin}마진율 1위 <b>{topMargin.label}</b> — {pct(topMargin.marginRate)}(원가 등록 매출 {won(topMargin.marginSales)} 기준){:else}실마진을 낼 수 있는 묶음이 아직 없습니다 — 매출 인식 전이거나 원가가 등록되지 않았습니다{/if}
      </li>
      <li>
        {#if lowReturn}반품률 최저 <b>{lowReturn.label}</b> — {pct(lowReturn.returnRate)}(순판매 {n(lowReturn.quantity)}개 중 반품 {n(lowReturn.returnQuantity)}개){:else}순판매가 있는 묶음이 없어 반품률을 비교할 수 없습니다{/if}
      </li>
    {/if}
    {#if res.report.orphanReceipts.returns.lines > 0}
      <li class="sub">주문 기록과 못 이은 반품 {res.report.orphanReceipts.returns.lines}줄({res.report.orphanReceipts.returns.quantity}개)은 어느 묶음인지 몰라 빠져 있습니다</li>
    {/if}
  </ul>

  <section class="card">
    <header class="chead">
      <h3>{groupLabel}별 — {windowLabel}</h3>
      <span class="sub">{SORTS.find((s) => s.id === q.sort)?.label} 순 · 연결 안 됨은 맨 뒤</span>
    </header>
    {#if rows.length === 0}
      <p class="sub pad">이 기간에는 기록이 없습니다.</p>
    {:else}
      <div class="scroll">
        <table class="groups">
          <thead>
            <tr>
              <th class="l">{groupLabel}</th>
              <th class="l wide">순매출</th>
              <th>순판매</th>
              <th>마진율 <span class="sub">(마진/원가 등록 매출)</span></th>
              <th>반품률 <span class="sub">(반품/순판매)</span></th>
              <th>취소율 <span class="sub">(취소/주문)</span></th>
              <th>원가 미등록</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as g (g.key)}
              <tr class:unlinked={g.unlinked}>
                <td class="l name">
                  <span title={g.label}>{g.label}</span>
                  <span class="sub">상품 {g.products}개{#if g.unlinked && g.reasons.length} · {reasonsOf(g)}{/if}</span>
                </td>
                <td class="l wide">
                  <span class="gbar"><span style:width="{barPct(g.sales, maxGroup)}%"></span></span>
                  <span class="num">{won(g.sales)}</span>
                </td>
                <td class="num">{n(g.quantity)}</td>
                <td class="num" class:neg={g.marginRate !== null && g.marginRate < 0}>{g.margin === null ? "—" : ratioWithBase(g.marginRate, Math.round(g.margin), Math.round(g.marginSales))}</td>
                <td class="num">{ratioWithBase(g.returnRate, g.returnQuantity, g.quantity)}</td>
                <td class="num">{ratioWithBase(g.cancelRate, g.cancelQuantity, g.orderedQuantity)}</td>
                <td class="num">{g.costMissing.rows > 0 ? `${g.costMissing.rows}행 · ${won(g.costMissing.settlement)}` : "—"}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  {@const r = res.report}
  <section class="coverage" aria-label="연결·원가·접수 빈칸">
    <h3>빈칸 집계 — 0 으로 섞지 않은 것</h3>
    <p>상품 {r.products.total}개 중 카테고리까지 이은 것 {r.products.linked}개 · 연결 안 됨 {r.products.unlinked}개{#if r.products.reasons.length}&nbsp;({r.products.reasons.map((x) => `${x.reason} ${x.products}개`).join(" · ")}){/if}</p>
    <p>카테고리 근거 — 등록 카테고리 코드 {r.categorySources.coupang}개 · 키워드 쿠팡 추천 {r.categorySources.predict}개 · 발굴 시드 계보 {r.categorySources.seed}개</p>
    {#if r.costIssues.length}<p>원가를 못 찾은 상품 — {r.costIssues.map((c) => `${c.reason} ${c.products}개`).join(" · ")}</p>{/if}
    {#if r.orphanReceipts.returns.lines > 0 || r.orphanReceipts.cancels.lines > 0}
      <p>주문 기록과 못 이은 접수 — 반품 {r.orphanReceipts.returns.lines}줄({r.orphanReceipts.returns.quantity}개) · 취소 {r.orphanReceipts.cancels.lines}줄({r.orphanReceipts.cancels.quantity}개). 판매 분모가 없어 비율에 넣지 않았습니다.</p>
    {/if}
    {#if r.receiptsCountedByPurchase > 0}<p>접수 수량이 없어 주문 수량으로 센 반품·취소 {r.receiptsCountedByPurchase}줄 — 부분 반품이면 크게 잡힙니다.</p>{/if}
    <p class="sub">기준일 — 주문·순매출은 주문일, 반품은 접수일, 실마진은 쿠팡 매출 인식일. 실마진 = 정산 예정액 − (매입가 + 셀러부담 배송비) × 수량. 원가 장부에 없는 상품은 추정하지 않습니다.</p>
  </section>
{/if}

<style>
  .run {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .runline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .runline p {
    margin: 0;
    font-size: 13px;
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
  .warnlist {
    padding: 6px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .warnlist summary {
    cursor: pointer;
    font-weight: 600;
  }
  .warnlist ul {
    margin: 6px 0 0;
    padding-left: 18px;
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    border-top: var(--line);
    border-bottom: var(--line);
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px 12px 12px 0;
    min-width: 0;
  }
  .stat + .stat {
    padding-left: 12px;
    border-left: var(--line);
  }
  .lab {
    color: var(--ink-2);
    font-size: var(--fs-aux);
  }
  .stat b {
    font-size: 15px;
  }
  .stat.key .val {
    font-size: 22px;
    font-weight: 700;
  }
  .neg {
    color: var(--danger);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1) var(--sp-3);
  }
  .ctl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .clab {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    min-height: 32px;
    padding: 0 12px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-pill);
    color: var(--ink-2);
    font-size: 13px;
    text-decoration: none;
  }
  .chip:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  /* E-1 켜진 조건 = 검은 채움 칩 */
  .chip.on {
    border-color: var(--ink);
    background: var(--ink);
    color: var(--surface);
    font-weight: 700;
  }
  .card {
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .chead {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px var(--sp-1);
    padding: 12px 16px 0;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
  }
  .clear {
    color: var(--accent-strong);
    font-size: 13px;
  }
  .pad {
    padding: 16px;
  }
  .bars {
    display: flex;
    gap: 4px;
    height: 180px;
    padding: 12px 16px 0;
  }
  .barcol {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    min-width: 0;
    border-radius: var(--radius-sm);
    color: var(--ink-3);
    text-decoration: none;
  }
  .track {
    display: flex;
    flex: 1;
    align-items: flex-end;
    padding: 0 3px;
  }
  .bar {
    position: relative;
    display: flex;
    align-items: flex-end;
    width: 100%;
    min-height: 1px;
    border-radius: 3px 3px 0 0;
    background: var(--accent-tint-hover);
    transition: height var(--dur) var(--ease-out-quart);
  }
  .mbar {
    width: 100%;
    border-radius: 3px 3px 0 0;
    background: var(--accent);
  }
  .plab {
    font-size: 11px;
    text-align: center;
    white-space: nowrap;
  }
  .barcol:hover {
    background: var(--hover);
  }
  .barcol:hover .plab {
    color: var(--ink);
    font-weight: 700;
  }
  /* E-1 선택 = 흰 바탕 + 검은 2px 테두리 */
  .barcol.on {
    outline: 2px solid var(--select-line);
    outline-offset: -2px;
  }
  .barcol.on .plab {
    color: var(--ink);
    font-weight: 700;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 16px 0;
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .sw.s {
    background: var(--accent-tint-hover);
  }
  .sw.m {
    margin-left: 8px;
    background: var(--accent);
  }
  .numtable {
    margin-top: 8px;
    padding: 8px 16px 12px;
    border-top: var(--line);
    font-size: var(--fs-aux);
  }
  .numtable summary {
    color: var(--ink-3);
    cursor: pointer;
  }
  .scroll {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    padding: 8px 12px 8px 0;
    text-align: right;
    white-space: nowrap;
  }
  th {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .l {
    text-align: left;
  }
  .groups {
    min-width: 860px;
    font-size: 13px;
  }
  .groups th:first-child,
  .groups td:first-child {
    padding-left: 16px;
  }
  .groups tbody tr {
    border-top: var(--line);
  }
  .groups tbody tr:hover {
    background: var(--hover);
  }
  .groups tr.unlinked {
    background: var(--surface-2);
  }
  .name {
    display: flex;
    flex-direction: column;
    max-width: 260px;
    white-space: normal;
  }
  .name > span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wide {
    width: 30%;
  }
  .wide .num {
    display: inline-block;
    min-width: 96px;
    text-align: right;
  }
  .gbar {
    display: inline-block;
    width: calc(100% - 110px);
    height: 8px;
    margin-right: 8px;
    border-radius: 4px;
    background: var(--surface-2);
    vertical-align: middle;
  }
  .gbar > span {
    display: block;
    height: 100%;
    border-radius: 4px;
    background: var(--accent);
    opacity: 0.55;
  }
  .facts {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding-left: 18px;
    font-size: 14px;
  }
  .coverage {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    color: var(--ink-2);
  }
  .coverage p {
    margin: 0;
  }
  @media (max-width: 1023.98px) {
    .totals {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .stat:nth-child(4) {
      padding-left: 0;
      border-left: 0;
    }
    .stat:nth-child(n + 4) {
      border-top: var(--line);
    }
  }
  @media (max-width: 767.98px) {
    .totals {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .stat:nth-child(n) {
      padding-left: 12px;
      border-left: var(--line);
    }
    .stat:nth-child(odd) {
      padding-left: 0;
      border-left: 0;
    }
    .stat:nth-child(n + 3) {
      border-top: var(--line);
    }
    .bars {
      height: 140px;
      padding: 12px 8px 0;
      gap: 2px;
    }
    .plab {
      font-size: 10px;
    }
    /* 좁은 화면: 라벨은 하나 걸러(선택한 막대는 늘 보인다) */
    .barcol:nth-child(even):not(.on) .plab {
      visibility: hidden;
    }
  }
</style>
