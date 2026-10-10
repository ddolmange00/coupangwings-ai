<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { DraftListRow, DraftStatus, DraftsAutofillRes } from "$lib/api/contract/drafts";
  import type { CallFail } from "$lib/api/client";
  import { autofillDrafts, imgSrc } from "$lib/api/drafts";
  import Button from "$lib/ui/Button.svelte";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import {
    BASIS_LABEL,
    DRAFT_SORTS,
    ISSUE_LABEL,
    assumedMargin,
    effectiveRate,
    MARGIN_BANDS,
    STATUS_TABS,
    filterDrafts,
    keywordCounts,
    pct,
    runNote,
    sortDrafts,
    trademarkBadgeText,
    triageCounts,
    triageDraft,
    weakBasis,
    won,
    type DraftIssue,
    type DraftSort,
    type MarginBand,
  } from "$lib/review/labels";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { slashFocus } from "$lib/ui/keys";
  import type { PageProps } from "./$types";

  /**
   * S7 검수 큐 — 상태 탭(할 일 이름) · 검색 · 볼 순서 정렬과 분류 칩 · 초안 표 한 벌(A-5 S7). 행 → S8 /review/:id.
   * 대표님 2026-10-10 "승인이니 초안이니 뭘 알아볼 수가 없어" 개편:
   *   ① 탭 = 할 일(검수할 것 · 승인함 · 쿠팡 등록됨 · AI 확인 전 · 보류·접음 · 휴지통)
   *   ② 자동 실행 기록은 한 줄 + 펼침(빨간 글 벽 금지 — 실패만 경고색)
   *   ③ 기본 정렬 = 볼 순서: 걸린 것 없음 → 확인할 것 있음 → 막힘·계산 불가, 같은 묶음 안에서 1개당 남는 돈 큰 순(lib/review/labels.ts sortDrafts)
   *   ④ 행마다 사진 · 상품명·키워드 · 매입가 → 판매가 · 1개당 남는 돈·마진율 · 상태(무엇이 걸렸나 사람 말) · 판매가 근거 · 마지막 처리
   * 분류·정렬은 받은 행(최대 500) 안에서만 한다 — 잘렸으면 그 사실을 같이 보인다. 승인·반려·등록은 여기서 하지 않는다(S8).
   * 사진: /api/img 프록시(공급 CDN 핫링크 차단 회피)는 정상이다. 앞쪽 행은 바로 받고(eager) 나머지는 화면에 들어올 때(lazy),
   *   못 받으면 빈 네모 대신 "사진 못 받음"을 보인다.
   */
  let { data }: PageProps = $props();

  const ok = $derived(data.res.ok ? data.res : null);
  $effect(() => {
    setPage("검수·등록", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const href = (status: DraftStatus, q: string | null) => {
    const sp = new URLSearchParams();
    if (status !== "ai_reviewed") sp.set("status", status);
    if (q) sp.set("q", q);
    const s = sp.toString();
    return `${resolve("/review")}${s ? `?${s}` : ""}`;
  };
  const tabIndex = $derived(Math.max(0, STATUS_TABS.findIndex((t) => t.id === data.status)));
  const tab = $derived(STATUS_TABS[tabIndex] ?? STATUS_TABS[0]!);
  /** 탭 건수 — 서버가 그 상태를 세지 않았으면(옛 서버의 휴지통 등) "—"(0 이 아니라 모름) */
  const countOf = (id: DraftStatus): string => {
    const n = ok?.counts[id];
    return typeof n === "number" ? n.toLocaleString("ko-KR") : "—";
  };

  let searchText = $state("");
  $effect(() => {
    searchText = data.q ?? "";
  });
  function submit(event: SubmitEvent) {
    event.preventDefault();
    void goto(href(data.status, searchText.trim() || null), { keepFocus: true, noScroll: true });
  }

  function open(row: DraftListRow) {
    void goto(`${resolve("/review")}/${encodeURIComponent(row.id)}`);
  }

  // ───── 분류·정렬(화면 안 상태 — 탭을 바꾸면 처음으로) ─────
  let sortBy = $state<DraftSort>("triage");
  let issue = $state<DraftIssue | null>(null);
  let band = $state<MarginBand | null>(null);
  let keyword = $state<string | null>(null);
  let lastTab = "";
  $effect(() => {
    const key = `${data.status}|${data.q ?? ""}`;
    if (key !== lastTab) {
      lastTab = key;
      issue = null;
      band = null;
      keyword = null;
    }
  });
  const all = $derived(ok?.rows ?? []);
  const counts = $derived(triageCounts(all));
  const keywords = $derived(keywordCounts(all));
  const rows = $derived(sortDrafts(filterDrafts(all, { issue, band, keyword }), sortBy));
  const filtered = $derived(issue !== null || band !== null || keyword !== null);
  /** 앞쪽 행은 사진을 바로 받는다(첫 화면 안) — 나머지는 lazy */
  const eagerIds = $derived(new Set(rows.slice(0, 16).map((r) => r.id)));
  const run = $derived(ok?.lastRun?.note ? runNote(ok.lastRun.note) : null);
  const ISSUES: readonly DraftIssue[] = ["ready", "check", "blocked"];

  // ───── 빈 칸 자동 채우기(승인함 탭) — 승인된 초안을 하나씩 등록 재료로 불러 근거 있는 빈 칸만 채운다 ─────
  let fillScan = $state(false);
  let filling = $state(false);
  let fillRes = $state<DraftsAutofillRes | CallFail | null>(null);
  async function runAutofill() {
    filling = true;
    fillRes = null;
    fillRes = await autofillDrafts("approved", fillScan);
    filling = false;
    if (fillRes.ok) void invalidate("app:review");
  }

  /** 사진을 못 받은 행(빈 네모 대신 글로 알린다) */
  let brokenImg = $state<Set<string>>(new Set());

  const columns: Column<DraftListRow>[] = [
    { id: "img", header: "사진", value: () => null, cell: imgCell, sortable: false, width: "72px" },
    { id: "title", header: "상품", value: (r) => r.title, rowHeader: true, core: true, cell: titleCell, sortable: false, wrap: true },
    {
      id: "price",
      header: "매입가 → 판매가",
      value: (r) => r.price.mid,
      numeric: true,
      cell: priceCell,
      sortable: false,
      width: "176px",
      help: "매입가 = 도매 원가 + 내가 내는 배송비 · 판매가 = 이 초안의 무료배송 권장 판매가",
    },
    {
      id: "profit",
      header: "1개당 남는 돈",
      value: (r) => triageDraft(r).unit,
      numeric: true,
      core: true,
      cell: profitCell,
      sortable: false,
      width: "128px",
      wrap: true,
      help: "권장 판매가로 1개 팔면 수수료·배송비를 빼고 남는 돈. 아래 줄은 마진율(남는 돈 ÷ 판매가)",
      missing: () => "판매가를 몰라 계산하지 못했습니다",
    },
    { id: "state", header: "상태", value: (r) => ISSUE_LABEL[triageDraft(r).issue], cell: stateCell, sortable: false, width: "20%", wrap: true },
    {
      id: "basis",
      header: "판매가 근거",
      value: (r) => BASIS_LABEL[r.priceBasis],
      cell: basisCell,
      sortable: false,
      width: "144px",
      help: "판매가를 무엇과 비교해 정했나 — 같은 상품 가격이 가장 믿을 만하고, 키워드 표본·최소마진가뿐은 약합니다",
    },
    { id: "handled", header: "마지막 처리", value: (r) => r.handled?.at ?? null, cell: handledCell, sortable: false, width: "132px", wrap: true, missing: () => "아직 아무도 처리하지 않았습니다" },
  ];
</script>

{#snippet imgCell(r: DraftListRow)}
  {#if r.heroImage && !brokenImg.has(r.id)}
    <img
      class="thumb"
      src={imgSrc(r.heroImage)}
      alt=""
      width="56"
      height="56"
      loading={eagerIds.has(r.id) ? "eager" : "lazy"}
      decoding="async"
      onerror={() => (brokenImg = new Set([...brokenImg, r.id]))}
    />
  {:else}
    <span class="thumb none">{r.heroImage ? "사진 못 받음" : "사진 없음"}</span>
  {/if}
{/snippet}

{#snippet titleCell(r: DraftListRow)}
  {@const t = triageDraft(r)}
  <span class="tt">
    <span class="name" title={r.title}>{r.title}</span>
    <span class="kw"><b>{r.keyword}</b> · {r.supplySource} {r.supplyNo}</span>
    {#if r.trademark && r.trademark.level !== "IP"}<span class="tm-badge" class:block={r.trademark.level === "BLOCK"} title={trademarkBadgeText(r) ?? ""}>{r.trademark.level === "BLOCK" ? "상표 차단" : "상표 의심"} · {r.trademark.brands[0]}</span>{/if}
    <!-- 좁은 칸(상태 열이 접힘)에서만 — 상품명 아래 상태 한 줄 -->
    <span class="inline-st st {t.issue}" aria-hidden="true">{ISSUE_LABEL[t.issue]}{#if t.notes.length > 0}<span class="sub"> · {t.notes[0]}</span>{/if}</span>
  </span>
{/snippet}

{#snippet priceCell(r: DraftListRow)}
  <span class="num">{won(r.supplyCost)} → <b>{won(r.price.mid)}</b></span>
{/snippet}

{#snippet profitCell(r: DraftListRow)}
  {@const t = triageDraft(r)}
  {#if t.unit === null}
    <span class="stack"><span class="none-t">계산 불가</span><span class="sub">판매가 모름</span></span>
  {:else}
    <span class="stack">
      <span class="money" class:loss={t.unit < 0} class:assumed={assumedMargin(r)}>{t.unit >= 0 ? "+" : "−"}{won(Math.abs(t.unit))}</span>
      <span class="sub">마진 {pct(effectiveRate(r))}{#if assumedMargin(r)} · 이 가격이면{/if}</span>
    </span>
  {/if}
{/snippet}

{#snippet stateCell(r: DraftListRow)}
  {@const t = triageDraft(r)}
  <span class="state">
    <span class="st {t.issue}">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
        {#if t.issue === "ready"}<circle cx="5" cy="5" r="4" fill="currentColor" />{:else if t.issue === "check"}<circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" stroke-width="1.2" /><path d="M5 1.1a3.9 3.9 0 0 1 0 7.8Z" fill="currentColor" />{:else}<path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />{/if}
      </svg>
      {ISSUE_LABEL[t.issue]}
    </span>
    {#if t.notes.length > 0}<span class="notes" title={t.notes.join("\n")}>{t.notes.join(" · ")}</span>{/if}
  </span>
{/snippet}

{#snippet basisCell(r: DraftListRow)}
  <span class:weak={weakBasis(r.priceBasis)}>{BASIS_LABEL[r.priceBasis]}</span>
{/snippet}

{#snippet handledCell(r: DraftListRow)}
  {#if r.handled}
    <span class="hd" title={formatAsOf(r.handled.at).full}>{r.handled.action} · <b>{r.handled.name}</b><br /><span class="when">{formatAsOf(r.handled.at).text}</span></span>
  {:else}
    <span class="none-t">아직 없음</span>
  {/if}
{/snippet}

<div class="review">
  <nav class="tabs" aria-label="초안 상태">
    {#each STATUS_TABS as t (t.id)}
      <a class="tab" class:on={t.id === data.status} href={href(t.id, data.q)} aria-current={t.id === data.status ? "page" : undefined} title={t.hint} data-sveltekit-noscroll>
        {t.label}
        {#if ok}<span class="cnt num">{countOf(t.id)}</span>{/if}
      </a>
    {/each}
    <span class="ind" style:--i={tabIndex} aria-hidden="true"></span>
  </nav>

  <div class="bar">
    <form class="search" role="search" onsubmit={submit}>
      <Icon name="search" size={18} />
      <label class="visually-hidden" for="draft-search">초안 검색</label>
      <input id="draft-search" type="search" bind:value={searchText} {@attach slashFocus} placeholder="상품명 · 키워드 · 상품번호" maxlength="100" autocomplete="off" />
    </form>
    <p class="hint">{tab.hint}</p>
  </div>

  {#if ok?.lastRun}
    <details class="lastrun">
      <summary>
        <Icon name="chevron-right" size={16} />
        <span class="lr-head">
          마지막 자동 실행 <b>{formatAsOf(ok.lastRun.startedAt).text}</b>{#if !ok.lastRun.finishedAt}<span class="warn-t">&nbsp;· 끝난 기록 없음(진행 중이거나 중단)</span>{/if}{#if run}&nbsp;· <span class="lr-sum">{run.head}</span>{/if}
        </span>
      </summary>
      <div class="lr-body">
        {#if run && run.picks.length > 0}
          <p class="lr-title">고른 키워드와 이유 {run.picks.length}개</p>
          <ul>
            {#each run.picks as p, i (i)}<li>{p}</li>{/each}
          </ul>
        {/if}
        <a href="{resolve('/sourcing/setup')}#automation">자동 실행·폴더 동기화 설정으로</a>
      </div>
    </details>
  {/if}

  {#if data.status === "approved" && ok}
    <section class="autofill" aria-labelledby="autofill-title">
      <div class="af-head">
        <h2 id="autofill-title">등록 막는 빈 칸 자동 채우기</h2>
        <p class="af-hint">승인한 초안마다 쿠팡 등록 정보를 불러와, 근거가 있는 빈 칸만 채워 둡니다(모델명·원산지·고시·구매옵션). 사람이 넣은 값은 그대로 두고, 근거가 없는 칸은 비워 둔 채 이유를 남깁니다. 쿠팡에는 보내지 않습니다.</p>
      </div>
      <div class="af-row">
        <Button kind="primary" busy={filling} busyLabel="채우는 중… (초안마다 수 초{fillScan ? ' · 문구 검사는 수십 초' : ''})" disabled={(ok.counts.approved ?? 0) === 0} onclick={() => void runAutofill()}>빈 칸 자동 채우기 ({countOf("approved")}건)</Button>
        <label class="af-check"><input type="checkbox" bind:checked={fillScan} disabled={filling} /> 사진 글자 읽기도(초안 사진 문구 검사 · 공급사 상세 사진 전부 — 하나씩 · 초안마다 수 분 · 다른 작업이 돌면 건너뜀). '공급사 미제공'은 이걸 다 읽은 초안에만 씁니다</label>
      </div>
      {#if fillRes && !fillRes.ok}
        <p class="warnline" role="alert"><Icon name="alert" size={16} />자동 채우기를 하지 못했습니다 — {fillRes.reason}</p>
      {:else if fillRes?.ok}
        {@const s = fillRes.summary}
        <p class="af-sum" role="status">
          {s.total}건 중 <b class="ok-t">바로 등록 가능 {s.registerable}건</b> · 사람 확인만 남음 {s.humanOnly}건 · 이번에 채운 초안 {s.changed}건
        </p>
        <p class="af-line">
          <span class="af-k">공급사 미제공으로 채움</span> {s.notProvided}건 <span class="muted">(공급사 상세·사진 글자를 다 읽었는데 없던 칸)</span>
          · <span class="af-k" class:warn-t={s.retry > 0}>다시 시도 필요(자료 못 읽음)</span> {s.retry}건 <span class="muted">(공급사 상세·이미지 문구 검사를 못 읽어 비운 칸 — 미제공으로 적지 않았습니다)</span>
        </p>
        {#if fillRes.truncated}<p class="af-line warn-t">한 번에 50건까지 — {fillRes.truncated}건은 다음에 다시 누르십시오</p>{/if}
        {#if fillRes.stopped}<p class="af-line warn-t">화면이 끊겨 중간에 멈췄습니다 — 다시 누르면 남은 것부터 합니다</p>{/if}
        {#if s.blockers.length}
          <p class="af-line"><span class="af-k">남은 막힘</span> {#each s.blockers as b, i (b.label)}{i ? " · " : ""}{b.label} {b.count}건{b.human ? "(사람 확인)" : ""}{/each}</p>
        {/if}
        {#if s.left.length}
          <p class="af-line"><span class="af-k">직접 넣을 칸</span> {#each s.left as l, i (l.label)}{i ? " · " : ""}{l.label} {l.count}건{/each}</p>
        {/if}
        <details class="af-detail">
          <summary><Icon name="chevron-right" size={16} />초안별 결과 {fillRes.results.length}건</summary>
          <ul>
            {#each fillRes.results as r (r.id)}
              <li>
                <a href="{resolve('/review')}/{encodeURIComponent(r.id)}">{r.title || r.id}</a>
                {#if !r.ok}
                  — <span class="warn-t">못 함: {r.reason}</span>
                {:else}
                  — {r.gate?.registerable ? "등록 가능" : r.gate?.humanOnly ? "사람 확인만 남음" : `막힘 ${r.gate?.blockers.length ?? 0}개`}
                  · 채움 {r.filled.length}칸{#if r.filled.length} ({r.filled.map((x) => x.label).join(", ")}){/if}
                  {#if r.left.some((x) => !x.retry)}· 직접 넣을 것 {r.left.filter((x) => !x.retry).map((x) => x.label).join(", ")}{/if}
                  {#if r.left.some((x) => x.retry)}<br /><span class="warn-t">다시 시도: {r.left.filter((x) => x.retry).map((x) => x.label).join(", ")} — {r.left.find((x) => x.retry)?.reason}</span>{/if}
                  {#if r.warnings.length}<br /><span class="warn-t">{r.warnings.join(" · ")}</span>{/if}
                {/if}
                {#if r.scan}<br /><span class="muted">문구 검사: {r.scan.ran ? `함 · 확인할 것 ${r.scan.findings ?? 0}건${r.scan.reason ? ` · 못 한 부분 있음` : ""}` : r.scan.reason}</span>{/if}
                {#if r.supplierRead}<br /><span class="muted">공급사 상세 사진 {r.supplierRead.total}장 중 {r.supplierRead.covered}장 읽음{r.supplierRead.reason ? ` · ${r.supplierRead.reason}` : ""}</span>{/if}
              </li>
            {/each}
          </ul>
        </details>
      {/if}
    </section>
  {/if}

  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="초안 목록을 읽지 못했습니다" reason={data.res.reason} onretry={() => void invalidate("app:review")} />
  {:else if ok}
    {#if all.length > 0}
      <div class="triage">
        <div class="chips" role="group" aria-label="상태로 거르기">
          {#each ISSUES as i (i)}
            <FilterChip label={ISSUE_LABEL[i]} count={counts[i]} on={issue === i} onchange={(on) => (issue = on ? i : null)} />
          {/each}
          <span class="gap" aria-hidden="true"></span>
          {#each MARGIN_BANDS as b (b.id)}
            <FilterChip label={b.label} count={counts[b.id]} on={band === b.id} onchange={(on) => (band = on ? b.id : null)} />
          {/each}
          <label class="kwsel">
            <span class="visually-hidden">키워드로 거르기</span>
            <select bind:value={keyword}>
              <option value={null}>키워드 전체 ({keywords.length})</option>
              {#each keywords as k (k.keyword)}<option value={k.keyword}>{k.keyword} ({k.n})</option>{/each}
            </select>
          </label>
          {#if filtered}
            <button type="button" class="clear" onclick={() => ((issue = null), (band = null), (keyword = null))}>조건 지우기</button>
          {/if}
        </div>
        <label class="sortsel">
          <span>정렬</span>
          <select bind:value={sortBy}>
            {#each DRAFT_SORTS as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
          </select>
        </label>
      </div>
      <p class="summary">
        <b>{tab.label}</b> {all.length.toLocaleString("ko-KR")}건 —
        <span class="ok-t">걸린 것 없음 {counts.ready.toLocaleString("ko-KR")}</span> · 확인할 것 있음 {counts.check.toLocaleString("ko-KR")} · 막힘·계산 불가 {counts.blocked.toLocaleString("ko-KR")}
        {#if filtered}<span class="muted">&nbsp;· 조건에 맞는 {rows.length.toLocaleString("ko-KR")}건</span>{/if}
        {#if sortBy === "triage"}<span class="muted">&nbsp;· 걸린 것 없는 것부터, 같은 묶음 안에서는 남는 돈 큰 순</span>{/if}
      </p>
    {/if}
    {#if ok.truncated}
      <p class="warnline" role="status"><Icon name="alert" size={16} />{ok.total.toLocaleString("ko-KR")}건 중 최근 {ok.rows.length}건만 받아 나눴습니다 — 나머지는 검색으로 좁혀 보십시오</p>
    {/if}
    <DataTable {rows} {columns} key={(r) => r.id} label="{tab.label} 초안" onopen={open} minWidth="1000px" rowHeight={72} foldBelow={760}>
      {#snippet empty()}
        {#if filtered}
          <EmptyState kind="filter-zero" title="조건에 맞는 초안이 없습니다" onclear={() => ((issue = null), (band = null), (keyword = null))} clearLabel="조건 지우기" />
        {:else if data.q}
          <EmptyState kind="filter-zero" title="‘{data.q}’ 에 맞는 초안이 없습니다" onclear={() => void goto(href(data.status, null))} clearLabel="검색 지우기" />
        {:else if data.status === "ai_reviewed"}
          <EmptyState
            kind="first-use"
            title="검수할 초안이 없습니다"
            body="마지막 자동 실행 {ok.lastRun ? formatAsOf(ok.lastRun.startedAt).text : '기록 없음'} · 전체 초안 {Object.values(ok.counts).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0).toLocaleString('ko-KR')}건"
          />
        {:else}
          <EmptyState kind="first-use" title="{tab.label} 초안이 없습니다" body={tab.hint} />
        {/if}
      {/snippet}
    </DataTable>
  {/if}
</div>

<style>
  .review {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .tabs {
    position: relative;
    display: flex;
    border-bottom: var(--line);
    --w: 132px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tab {
    display: inline-flex;
    flex: none;
    width: var(--w);
    min-height: 48px;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
    transition: background-color var(--dur-fast) var(--ease-out-quart);
  }
  .tab:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .tab.on {
    color: var(--ink);
    font-weight: 700;
  }
  .tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
  .cnt {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .on .cnt {
    color: var(--accent-strong);
    font-weight: 700;
  }
  .ind {
    position: absolute;
    bottom: 0;
    left: 0;
    width: var(--w);
    height: 3px;
    background: var(--accent);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  .search {
    display: flex;
    flex: 1 1 280px;
    max-width: 420px;
    align-items: center;
    gap: var(--sp-1);
    height: var(--control-h);
    padding: 0 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
    border-color: transparent;
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    outline: none;
  }
  .autofill {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding: var(--sp-2);
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .af-head h2 {
    margin: 0;
    font-size: var(--fs-table);
    font-weight: 700;
  }
  .af-hint,
  .af-sum,
  .af-line {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .af-sum {
    color: var(--ink);
  }
  .af-k {
    margin-right: 4px;
    color: var(--ink);
    font-weight: 700;
  }
  .af-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  .af-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--ink-2);
    font-size: 13px;
  }
  .af-detail summary {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    font-size: 13px;
  }
  .af-detail[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .af-detail ul {
    margin: var(--sp-1) 0 0;
    padding-left: 20px;
    font-size: 13px;
    line-height: 1.6;
  }
  .hint {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }

  /* 자동 실행 기록 — 한 줄 + 펼침. 경고색은 끝난 기록이 없을 때만 */
  .lastrun {
    border-block: var(--line);
    font-size: 13px;
  }
  .lastrun summary {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-icon);
    min-height: 40px;
    padding: 10px 8px;
    line-height: 20px;
    color: var(--ink-2);
    list-style: none;
    cursor: pointer;
  }
  .lastrun summary::-webkit-details-marker {
    display: none;
  }
  .lastrun summary:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .lastrun summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .lastrun summary :global(svg) {
    flex: none;
    margin-top: 2px;
    transition: transform var(--dur-fast) var(--ease-out-quart);
  }
  .lastrun[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .lr-head {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lastrun[open] .lr-head {
    white-space: normal;
  }
  .lr-head b {
    color: var(--ink);
  }
  .warn-t {
    color: var(--warn);
    font-weight: 600;
  }
  .lr-body {
    padding: 4px 8px 12px 28px;
    color: var(--ink);
  }
  .lr-title {
    margin: 0 0 4px;
    font-weight: 700;
  }
  .lr-body ul {
    max-width: 96ch;
    margin: 0 0 8px;
    padding-left: 18px;
    line-height: 1.6;
  }

  .triage {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .gap {
    width: var(--sp-1);
  }
  select {
    height: 32px;
    padding: 0 8px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .kwsel select {
    max-width: 220px;
  }
  .sortsel {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .clear {
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .clear:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .clear:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .summary {
    margin: 0;
    font-size: var(--fs-table);
  }
  .ok-t {
    color: var(--ok);
    font-weight: 700;
  }
  .muted {
    color: var(--ink-2);
    font-size: 13px;
  }
  .warnline {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }

  .thumb {
    display: block;
    width: 56px;
    height: 56px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    object-fit: cover;
  }
  .thumb.none {
    display: flex;
    align-items: center;
    justify-content: center;
    border: var(--line);
    background: var(--surface);
    color: var(--ink-2);
    font-size: 11px;
    line-height: 1.2;
    text-align: center;
    white-space: normal;
  }
  .tt,
  .stack,
  .state {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    line-height: 1.4;
  }
  .stack {
    align-items: flex-end;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kw,
  .when,
  .sub {
    overflow: hidden;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 400;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kw b {
    color: var(--ink);
    font-weight: 600;
  }
  /* 상표 의심(사람 확인) · 상표 차단(브랜드 + 모조품 표기) — lib/trademark.ts 판정 */
  .tm-badge {
    align-self: flex-start;
    max-width: 100%;
    overflow: hidden;
    padding: 0 6px;
    border: 1px solid var(--warn);
    border-radius: var(--radius-sm);
    color: var(--warn);
    font-size: var(--fs-aux);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tm-badge.block {
    border-color: var(--danger);
    color: var(--danger);
  }
  .money {
    font-size: 16px;
    font-weight: 700;
    white-space: nowrap;
  }
  .money.loss {
    color: var(--danger);
  }
  /* 판정 보류 — 근거 있는 판매가가 아니라 "이 가격이면" 마진. 굵기를 낮춰 확정 숫자와 구분한다 */
  .money.assumed {
    font-weight: 500;
    color: var(--ink-2, inherit);
  }
  .st {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    white-space: nowrap;
  }
  .st.ready {
    color: var(--ok);
  }
  .st.check {
    color: var(--warn);
  }
  .st.blocked {
    color: var(--danger);
  }
  .notes {
    display: -webkit-box;
    overflow: hidden;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .weak {
    color: var(--warn);
  }
  .inline-st {
    display: none;
    overflow: hidden;
    font-size: var(--fs-aux);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global(.folded) .inline-st {
    display: block;
  }
  .none-t {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .hd {
    font-size: 13px;
    line-height: 1.3;
  }
  @media (max-width: 767.98px) {
    .tabs {
      --w: 108px;
    }
    .hint {
      display: none;
    }
    .gap {
      display: none;
    }
  }
</style>
