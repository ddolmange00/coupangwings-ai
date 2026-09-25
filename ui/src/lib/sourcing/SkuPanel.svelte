<script lang="ts">
  import type { CallFail } from "../api/client";
  import type { LookupDepth, SkuRow, SkusRes } from "../api/contract/keywordDetail";
  import { lookupKeyword, matchKeyword } from "../api/sourcing";
  import { getStatusStream } from "../shell/statusStream.svelte";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import DataTable from "../ui/DataTable.svelte";
  import type { Column } from "../ui/dataTable";
  import EmptyState from "../ui/EmptyState.svelte";
  import Icon from "../ui/Icon.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import { slide } from "svelte/transition";
  import { DUR, easeOut, ms } from "../ui/motion";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { BUY_VIA_HINT, DRAFT_STATUS_LABEL, SALE_BASIS_LABEL, draftSpaPath, marginText, percent, skuSpaPath, stepText, vsMinText, won } from "./format";
  import { getExplorer } from "./explorer.svelte";
  import { keywordJobs, runningKinds, settleJobs } from "./jobs";

  /**
   * S3 SKU 후보 — 조회 깊이 3단(빠른 · 전체 소스 · 상세 확인) + 상품단위 대조 + 소스별 상태 + 후보 표(A-3 5~8단계).
   * 🔴 화면을 여는 것만으로는 조회하지 않는다(C-4). 긴 작업(전체·상세·대조)은 jobId 를 받고 진행은 셸의 SSE 한 줄기로 본다(폴링 0).
   * 돈 숫자(매입가·판매 근거·마진)는 이 표에만 있다(S3 완료 조건 ②).
   */
  let {
    keyword,
    skus,
    loading,
    onreload,
  }: {
    keyword: string;
    skus: SkusRes | CallFail | null;
    loading: boolean;
    onreload: () => void;
  } = $props();

  const stream = getStatusStream();
  const jobs = $derived(keywordJobs(stream.status, keyword));
  const running = $derived(runningKinds(jobs));
  const ok = $derived(skus?.ok ? skus : null);
  const lookedUp = $derived(ok?.state === "looked-up");

  // 진행 상태는 키워드별로 레이아웃 수명에 둔다(explorer.svelte.ts SkuPanelState) — 다른 키워드에 다녀와도 기다리던 작업·알림이 남는다
  const explorer = getExplorer();
  const st = $derived(explorer.skuPanel(keyword));

  // 기다리던 작업이 끝나면 저장분을 다시 읽는다. 실패는 사유를 남긴다.
  $effect(() => {
    const s = st;
    if (s.waiting.length === 0) return;
    const settled = settleJobs(jobs, s.waiting);
    if (settled.finished.length === 0) {
      if (settled.waiting.some((w, i) => w.seen !== s.waiting[i]?.seen)) s.waiting = settled.waiting;
      return;
    }
    s.waiting = settled.waiting;
    s.finishedNotes = settled.finished.map(({ job }) =>
      job === null ? "작업이 끝났습니다 — 결과를 다시 읽었습니다" : job.lastError ? `${job.label} 실패 — ${job.lastError}` : `${job.label} 끝 — 결과를 다시 읽었습니다`,
    );
    onreload();
  });

  async function lookup(depth: LookupDepth) {
    // 누른 때의 키워드 상태에 결과를 적는다(기다리는 사이 다른 키워드로 가도 그 키워드 것으로 남는다)
    const s = st;
    s.finishedNotes = [];
    if (depth === "quick") {
      s.quickBusy = true;
      s.quick = await lookupKeyword(keyword, "quick", lookedUp);
      s.quickBusy = false;
      onreload();
      return;
    }
    const res = await lookupKeyword(keyword, depth, lookedUp);
    s.started = { depth, res };
    if (res.ok && res.jobId) s.waiting = [...s.waiting, { id: res.jobId, seen: false }];
  }

  async function match() {
    const s = st;
    s.finishedNotes = [];
    const res = await matchKeyword(keyword);
    s.started = { depth: "match", res };
    if (res.ok) s.waiting = [...s.waiting, { id: res.jobId, seen: false }];
  }

  const DEPTH_LABEL: Record<LookupDepth | "match", string> = { quick: "빠른 조회", full: "전체 소스 조회", detail: "상세 확인", match: "상품단위 대조" };

  const columns: Column<SkuRow>[] = [
    { id: "route", header: "경로", value: (r) => r.route, width: "72px", missing: () => "같은 상품·시세 밴드 모두 없음 — 관찰" },
    { id: "title", header: "상품 · 매입처", value: (r) => r.title, rowHeader: true, core: true, cell: titleCell },
    { id: "cost", header: "매입가", value: (r) => r.cost.amount, numeric: true, unit: "원", width: "88px", missing: (r) => r.cost.costNote ?? "매입가 환산 실패" },
    { id: "sale", header: "판매 근거", value: (r) => r.sale.price, numeric: true, cell: saleCell, width: "112px", missing: (r) => r.sale.label },
    { id: "margin", header: "개당 마진", value: (r) => r.margin.rate, numeric: true, core: true, cell: marginCell, width: "104px", missing: () => "판매 근거가 없어 계산하지 않았습니다" },
    { id: "vsmin", header: "최소마진 대비", value: (r) => r.vsMin, numeric: true, cell: vsMinCell, width: "104px", missing: () => "마진율 모름" },
    { id: "verdict", header: "판정", value: (r) => r.verdict, core: true, cell: verdictCell, width: "84px" },
    { id: "draft", header: "초안", value: (r) => (r.draft ? DRAFT_STATUS_LABEL[r.draft.status] : null), cell: draftCell, width: "96px", missing: () => "초안 없음" },
  ];

  function openSku(row: SkuRow) {
    void goto(`${resolve("/")}${skuSpaPath(row, keyword).slice(1)}`);
  }
</script>

{#snippet titleCell(r: SkuRow)}
  <span class="prod">
    {#if r.image}
      <img src={r.image} alt="" width="36" height="36" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
    {:else}
      <span class="noimg" aria-hidden="true"></span>
    {/if}
    <span class="pt">
      <span class="name" title={r.title}>{r.title}</span>
      <span class="via" title={BUY_VIA_HINT[r.buyVia]}>{r.buyVia} · {r.origin}{r.cost.moq ? ` · MOQ ${r.cost.moq}` : ""}</span>
    </span>
  </span>
{/snippet}

{#snippet saleCell(r: SkuRow)}
  <span class="two" title={r.sale.label}>
    <span class="num">{won(r.sale.price)}</span>
    <span class="sub">{SALE_BASIS_LABEL[r.sale.basis]}</span>
  </span>
{/snippet}

{#snippet marginCell(r: SkuRow)}
  {@const v = vsMinText(r.vsMin)}
  {#if r.margin.unit === null && r.margin.rate === null}
    <span class="none" title="판매 근거가 없어 계산하지 않았습니다">—</span>
  {:else}
    <span class="two" class:below={v?.below} title="{marginText(r.margin)} · {r.margin.basis === 'suggested' ? '신규등록 추천가 기준(참고)' : r.margin.basis === 'detail' ? '상세 확인 결과 기준' : '같은 상품 실가 기준'}">
      <span class="num">{won(r.margin.unit)}</span>
      <span class="sub num">{percent(r.margin.rate, 1)}</span>
    </span>
  {/if}
{/snippet}

{#snippet vsMinCell(r: SkuRow)}
  {@const v = vsMinText(r.vsMin)}
  {#if v}<span class="num" class:below={v.below} title="최소마진 {Math.round(r.minMarginRate * 100)}%({r.buyVia}) 대비">{v.text}</span>{:else}<span class="none">—</span>{/if}
{/snippet}

{#snippet verdictCell(r: SkuRow)}
  <span title={r.verdictReason}><VerdictBadge verdict={r.verdict} /></span>
{/snippet}

{#snippet draftCell(r: SkuRow)}
  {#if r.draft}
    <a href={`${resolve("/")}${draftSpaPath(r.draft.id).slice(1)}`} onclick={(e) => e.stopPropagation()}>{DRAFT_STATUS_LABEL[r.draft.status]}</a>
  {:else}
    <span class="none">—</span>
  {/if}
{/snippet}

<section class="sku" aria-labelledby="sku-title">
  <div class="h">
    <h3 id="sku-title">SKU 후보</h3>
    {#if ok && lookedUp}<span class="sub">{ok.rows.length}개 · 판정 → 마진율 순</span>{/if}
  </div>

  <div class="actions">
    <div class="seg" role="group" aria-label="조회 깊이">
      <button type="button" disabled={st.quickBusy || running.lookup} onclick={() => void lookup("quick")} title="네이버 + 도매꾹 · 수 초">
        {st.quickBusy ? "조회 중…" : "빠른 조회"}<span class="hint">수 초</span>
      </button>
      <button type="button" disabled={running.lookup} onclick={() => void lookup("full")} title="네이버·쿠팡·1688·Temu·AliExpress·도매꾹">
        전체 소스<span class="hint">1~3분</span>
      </button>
      <button type="button" disabled={running.lookup} onclick={() => void lookup("detail")} title="저장된 자동 조건으로 상품 상세를 확인합니다">
        상세 확인<span class="hint">건당 약 50초</span>
      </button>
    </div>
    <Button kind="secondary" disabled={running.match} busy={running.match} busyLabel="대조 중" onclick={() => void match()}>상품단위 대조 · 30~90초</Button>
  </div>
  {#if lookedUp}<p class="fine">저장분이 있어 버튼을 누르면 새로 조회합니다(외부 호출)</p>{/if}

  {#each jobs.filter((j) => j.running) as j (j.jobId)}
    <div class="progress" role="status" transition:slide={{ duration: ms(DUR), easing: easeOut }}>
      <span>{j.label} 진행 중{j.phase ? ` · ${j.phase}` : ""}{j.done !== null && j.total !== null ? ` · ${j.done}/${j.total}` : ""}{j.current ? ` · ${j.current}` : ""}</span>
      {#if j.done !== null && j.total}
        <span class="meter" aria-hidden="true"><span style:transform="scaleX({Math.min(1, Math.max(0, j.done / j.total))})"></span></span>
      {/if}
    </div>
  {/each}
  {#if st.quick}
    {#if !st.quick.ok}
      <p class="bad" role="alert">빠른 조회 실패 — {st.quick.reason}</p>
    {:else}
      <ul class="steps" aria-label="빠른 조회 결과">
        {#each st.quick.steps as s (s.step)}<li class:bad={s.ok === false}>{stepText(s)}</li>{/each}
      </ul>
    {/if}
  {/if}
  {#if st.started && !st.started.res.ok}
    <p class="bad" role="alert">{DEPTH_LABEL[st.started.depth]}을(를) 시작하지 못했습니다 — {st.started.res.reason}</p>
  {:else if st.started && st.started.res.ok && !st.started.res.started}
    <p class="fine">같은 키워드로 이미 돌고 있는 {DEPTH_LABEL[st.started.depth]}에 합류했습니다</p>
  {/if}
  {#each st.finishedNotes as n (n)}<p class="fine" role="status">{n}</p>{/each}

  {#if skus === null}
    <div class="skel" aria-hidden="true">{#each [0, 1, 2] as i (i)}<Skeleton height="40px" />{/each}</div>
  {:else if !skus.ok}
    <EmptyState kind="fetch-failed" title="SKU 후보를 읽지 못했습니다" reason={skus.reason} onretry={onreload} />
  {:else if skus.state === "not-looked-up"}
    <EmptyState kind="first-use" title="아직 상품을 조회하지 않았습니다" body="화면을 여는 것만으로는 외부 조회를 하지 않습니다. 필요할 때 [빠른 조회]를 누르십시오." />
  {:else}
    {#if skus.sources.length > 0}
      <ul class="sources" aria-label="소스별 조회 상태">
        {#each skus.sources as s (s.source)}
          <li class:bad={!s.ok}>
            <b>{s.label}</b>
            {#if s.ok}<span class="num">성공 {s.count.toLocaleString("ko-KR")}건</span>{:else}<span>실패 — {s.reason ?? "사유 없음"}</span>{/if}
            {#if s.checkedAt}<span class="at">{formatAsOf(s.checkedAt).text}</span>{/if}
            {#if s.stale}<span class="stale">저장분 오래됨 · 다시 조회 권함</span>{/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if skus.rows.length === 0}
      <EmptyState kind="first-use" title="조회했지만 후보 0건" body="위 소스별 사유를 보십시오. 한쪽이 실패했으면 전체 소스로 다시 시도합니다." />
    {:else}
      <DataTable rows={skus.rows} {columns} key={(r) => r.id} label="{keyword} SKU 후보" onopen={openSku} {loading} maxHeight="560px" foldBelow={760} minWidth="820px" />
      <p class="fine">행을 누르면 SKU 상세로 갑니다(해외 1688·Temu·AliExpress 포함) · 최소마진 위탁 10% · 사입 15% · 해외 15%</p>
    {/if}
    {#if skus.otherProducts.length > 0}
      <details class="fold disclosure">
        <summary><Icon name="chevron-right" size={16} />다른 상품으로 판정&nbsp;<span class="num">{skus.otherProducts.length}건</span></summary>
        <ul class="others">
          {#each skus.otherProducts as o, i (i)}
            <li>
              <span class="pf">{o.platform}</span>
              {#if o.url}<a href={o.url} target="_blank" rel="noopener noreferrer">{o.title}</a>{:else}<span>{o.title}</span>{/if}
              <span class="why">{o.reason}</span>
            </li>
          {/each}
        </ul>
      </details>
    {/if}
    {#if skus.missing.length > 0}
      <ul class="missing" aria-label="못 채운 항목">
        {#each skus.missing as m (m.field)}<li>{m.field} — {m.reason}</li>{/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  .sku {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .h {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
    font-weight: 600;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    align-items: center;
  }
  .seg {
    display: inline-flex;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }
  .seg button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    border: 0;
    border-left: var(--line);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease-out-quart);
  }
  .seg button:first-child {
    border-left: 0;
  }
  .seg button:hover:not(:disabled) {
    background: var(--hover);
    font-weight: 700;
  }
  .seg button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .seg button:disabled {
    cursor: default;
    color: var(--ink-3);
  }
  .hint {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .bad {
    color: var(--danger);
  }
  p.bad {
    margin: 0;
    font-size: 13px;
  }
  .progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: 13px;
    font-weight: 600;
  }
  .meter {
    display: block;
    height: 4px;
    border-radius: var(--radius-pill);
    background: var(--accent-line);
    overflow: hidden;
  }
  /* 막대 길이는 transform 으로(오늘 화면 .meter 와 같은 방식) — 레이아웃을 다시 계산하지 않는다 */
  .meter span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left center;
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .steps,
  .sources,
  .missing,
  .others {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .steps li,
  .sources li {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: baseline;
    padding: 4px 0;
    border-top: var(--line);
  }
  .sources li:first-child,
  .steps li:first-child {
    border-top: 0;
  }
  .at,
  .stale {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .stale {
    color: var(--warn);
  }
  .missing {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .skel {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .prod {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .prod img,
  .noimg {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-sm);
    object-fit: cover;
  }
  .noimg {
    border: var(--line);
  }
  .pt {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .via,
  .two .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .two {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-end;
  }
  .below,
  .below .sub {
    color: var(--danger);
    font-weight: 600;
  }
  .none {
    color: var(--ink-3);
  }
  .fold summary {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    min-height: 36px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-table);
    font-weight: 600;
    list-style: none;
    cursor: pointer;
  }
  .fold summary::-webkit-details-marker {
    display: none;
  }
  .fold summary:hover {
    background: var(--hover);
    font-weight: 700;
  }
  .fold[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  @media (max-width: 767.98px) {
    .seg {
      display: flex;
      width: 100%;
    }
    .seg button {
      flex: 1;
      justify-content: center;
      white-space: nowrap;
    }
    .hint {
      display: none;
    }
  }
  .others li {
    display: grid;
    grid-template-columns: 72px minmax(0, 1fr);
    gap: 2px var(--sp-1);
    padding: 6px 8px;
    border-top: var(--line);
  }
  .pf {
    color: var(--ink-2);
    font-weight: 600;
  }
  .why {
    grid-column: 2;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
</style>
