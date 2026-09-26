<script lang="ts">
  import type { CallFail } from "../api/client";
  import type { LookupRes } from "../api/contract/keywordDetail";
  import { lookupKeyword } from "../api/sourcing";
  import Button from "../ui/Button.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import Icon from "../ui/Icon.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import type { SearchPhase } from "./explorer.svelte";
  import { EXCLUDED_KIND_LABEL, count, percent, searchCategoryView, stepText, won } from "./format";
  import ReasonCard from "./ReasonCard.svelte";
  import TrendLine from "./TrendLine.svelte";

  /**
   * S2 검색 팝업 — 검색창 Enter(#11) 결과를 그 자리에서 보인다.
   * 대표님 2026-09-24: "검색 키워드는 팝업으로 그냥 띄우고 카테고리 매칭제대로 시키고, 키워드 정보를 보여준다.
   * -> 그다음에 사용자가 요청하면 도매,시장가 조회."
   * 판정이 제외(추천 창 밖 등)여도 여기서는 접히지 않고 배지·사유로 보인다. 카테고리 = 쿠팡 카테고리 추천(#11 category).
   * 🔴 검색만으로는 도매·시장가를 부르지 않는다 — [도매·시장가 조회](#15 quick, SkuPanel 빠른 조회와 같은 API)를 눌러야 한다.
   * 네이티브 <dialog>: 포커스 가두기·Esc 닫기를 브라우저가 맡는다. 바깥(배경) 누름·✕ 도 닫는다.
   */
  let {
    open = $bindable(false),
    search,
    detailHref,
    onretry,
  }: {
    open?: boolean;
    search: SearchPhase;
    /** 키워드 상세(S3) 주소 — 지금 범위·필터를 그대로 싣는다 */
    detailHref: (kw: string) => string;
    onretry: (q: string) => void;
  } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  /**
   * 배경 누름 — 대상이 dialog 자신이고 좌표가 dialog 테두리 상자 밖일 때만.
   * dialog 안 스크롤바를 눌러도 대상은 dialog 자신이라 좌표로 가른다(안쪽 내용은 .inner 가 대상이 된다).
   */
  let downOnBackdrop = false;
  function onBackdrop(event: MouseEvent): boolean {
    if (!dialog || event.target !== dialog) return false;
    const r = dialog.getBoundingClientRect();
    return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
  }
  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });

  const q = $derived(search.phase === "idle" ? "" : search.q);
  const done = $derived(search.phase === "done" ? search.res : null);
  const cand = $derived(done?.candidate ?? null);
  const row = $derived(done?.row ?? null);
  // 화면(ui/build)은 게이트웨이가 바로 서빙하고 Node API 는 다시 빌드해야 바뀐다 — 옛 API 응답엔 category·row 가 없다. 숨기지 않고 알린다
  const SKEW = "서버 응답에 이 칸이 없습니다 — Node API 가 이 화면보다 옛 버전입니다(앱 갱신 뒤 다시 검색하십시오)";
  const cat = $derived(done?.category ? searchCategoryView(done.category) : null);

  // ───── 도매·시장가 조회(#15 quick) — 누를 때만 ─────
  let lookup = $state<{ kw: string; busy: boolean; res: LookupRes | CallFail | null } | null>(null);
  const mine = $derived(lookup !== null && lookup.kw === cand?.keyword ? lookup : null);
  async function runLookup(kw: string) {
    lookup = { kw, busy: true, res: null };
    const res = await lookupKeyword(kw, "quick", false);
    if (lookup?.kw === kw) lookup = { kw, busy: false, res };
  }
</script>

<dialog
  bind:this={dialog}
  class="pop"
  aria-labelledby="kw-pop-title"
  onclose={() => (open = false)}
  onpointerdown={(event) => (downOnBackdrop = onBackdrop(event))}
  onclick={(event) => {
    // 바깥(배경)을 누르면 닫는다 — 누름과 놓음이 둘 다 배경일 때만(안에서 끌어 선택하다 배경에서 놓거나 스크롤바를 눌러도 닫히지 않게)
    if (downOnBackdrop && onBackdrop(event)) open = false;
    downOnBackdrop = false;
  }}
>
  <div class="inner">
    <header class="head">
      <div class="ht">
        <p class="kicker">키워드 검색</p>
        <h2 id="kw-pop-title">{q}</h2>
      </div>
      <button type="button" class="close" aria-label="검색 결과 닫기" title="닫기 (Esc)" onclick={() => (open = false)}>
        <Icon name="close" />
      </button>
    </header>

    {#if search.phase === "running"}
      <p class="progress" role="status">조회 중 — 검색량·입찰가·도매 매물 수·12개월 추이와 쿠팡 카테고리를 받아 저장합니다</p>
      <div class="sk" aria-hidden="true">
        <Skeleton width="60%" height="16px" />
        <Skeleton height="56px" />
        <Skeleton height="96px" />
      </div>
    {:else if search.phase === "failed"}
      <EmptyState kind="fetch-failed" title="‘{q}’ 을(를) 조회하지 못했습니다" reason={search.reason} onretry={() => onretry(q)} retryLabel="다시 조회" />
    {:else if done && cand}
      <section class="row" aria-label="카테고리">
        <span class="lbl">카테고리</span>
        <div class="val">
          {#if cat}
            <p class="cat" class:bad={!cat.ok}>{cat.text}</p>
            <p class="fine">{cat.note}</p>
          {:else}
            <p class="cat bad">{SKEW}</p>
          {/if}
        </div>
      </section>

      <section class="row" aria-label="판정">
        <span class="lbl">판정</span>
        <div class="val">
          {#if row}
            {@const pass = row.lane === "통과" || row.lane === "확인 대기"}
            <p class="verdict">
              {#if row.lane}<VerdictBadge verdict={row.lane} />{:else}<span class="wait">분류 대기</span>{/if}
              {#if row.excludedKind}<span class="kind">{EXCLUDED_KIND_LABEL[row.excludedKind]}</span>{/if}
            </p>
            <!-- 제외·분류 대기는 판정 사유가 결론이라 위에, 통과·확인 대기의 근거 비율 문장은 사유 카드 아래 작은 글씨로 -->
            {#if !pass}<p class="why">{row.reason ?? "사유가 기록되지 않았습니다"}</p>{/if}
            {#if row.reasons === undefined}
              <p class="why bad">{SKEW}</p>
            {:else}
              <ReasonCard reasons={row.reasons} note={pass ? (row.reason ?? "사유가 기록되지 않았습니다") : null} />
            {/if}
            <p class="fine">점수 {row.score === null ? "—" : Math.round(row.score)}{row.grade ? ` · ${row.grade}` : ""} · 근거 {percent(row.coverage)}</p>
          {:else if done.row === undefined}
            <p class="why bad">{SKEW}</p>
          {:else}
            <p class="why bad">판정 행을 저장하지 못해 판정을 보일 수 없습니다 — {done.storedReason ?? "사유가 기록되지 않았습니다"}</p>
          {/if}
        </div>
      </section>

      <dl class="facts">
        <div>
          <dt>월 검색량</dt>
          <dd><b class="num">{count(cand.evidence.monthlyQc)}</b><span class="sub num">PC {count(cand.evidence.pcQc)} · 모바일 {count(cand.evidence.mobileQc)}</span></dd>
        </div>
        <div>
          <dt title="광고 클릭 1회 예상 입찰가 — 수익성 증거(광고비 아님)">입찰가</dt>
          <dd><b class="num">{won(cand.evidence.bid3)}</b><span class="sub num">3위 · 1위 {won(cand.evidence.bid1)}</span></dd>
        </div>
        <div>
          <dt>도매 매물</dt>
          <dd><b class="num">{count(cand.evidence.supplyCount)}</b><span class="sub">건</span></dd>
        </div>
      </dl>

      <section class="trend" aria-label="12개월 추이">
        {#if cand.evidence.trendSeries && cand.evidence.trendSeries.length > 0}
          <TrendLine series={cand.evidence.trendSeries} history={[]} />
        {:else}
          <p class="fine">12개월 추이 없음 — {cand.missing.find((m) => m.field === "trendRatio")?.reason ?? "사유가 기록되지 않았습니다"}</p>
        {/if}
      </section>

      {#if cand.missing.length > 0}
        <ul class="missing" aria-label="못 채운 항목">
          {#each cand.missing as m, i (i)}<li>{m.field} — {m.reason}</li>{/each}
        </ul>
      {/if}
      {#if !done.stored}
        <p class="warnline" role="status"><Icon name="alert" size={16} />조회는 됐지만 저장하지 못했습니다 — {done.storedReason ?? "사유가 기록되지 않았습니다"}</p>
      {/if}
      {#if done.logReason}
        <p class="warnline" role="status"><Icon name="alert" size={16} />기록 실패: {done.logReason}</p>
      {/if}

      <div class="actions">
        <Button kind="primary" icon="sourcing" busy={mine?.busy === true} busyLabel="조회 중…" onclick={() => void runLookup(cand.keyword)}>도매·시장가 조회</Button>
        <Button kind="secondary" href={detailHref(cand.keyword)} onclick={() => (open = false)}>키워드 상세 열기</Button>
      </div>
      <p class="fine">도매·시장가 조회 = 다중 소스(네이버+도매꾹) · 시장가 · 공급 수 — 수 초, 외부 호출. 6시간 안 저장분이 있으면 그것을 씁니다.</p>
      {#if mine?.res}
        {#if !mine.res.ok}
          <p class="bad" role="alert">도매·시장가 조회 실패 — {mine.res.reason}</p>
        {:else}
          <ul class="steps" aria-label="도매·시장가 조회 결과" role="status">
            {#each mine.res.steps as s (s.step)}<li class:bad={s.ok === false}>{stepText(s)}</li>{/each}
          </ul>
          {#if mine.res.logReason}<p class="bad" role="status">기록 실패: {mine.res.logReason}</p>{/if}
          <p class="fine">SKU 후보(매입가·마진)는 [키워드 상세 열기]에서 봅니다.</p>
        {/if}
      {/if}
    {/if}
  </div>
</dialog>

<style>
  .pop {
    width: min(560px, calc(100vw - 32px));
    max-width: none;
    max-height: min(88dvh, 820px);
    padding: 0;
    border: 0;
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--shadow-layer);
    opacity: 1;
    transform: none;
    transition:
      opacity var(--dur) var(--ease-out-quart),
      transform var(--dur) var(--ease-out-quart),
      overlay var(--dur) allow-discrete,
      display var(--dur) allow-discrete;
  }
  .pop:not([open]) {
    opacity: 0;
    transform: translateY(8px);
  }
  @starting-style {
    .pop[open] {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  /* 배경 막 — NavSheet 와 같은 페이드(열 때 @starting-style, 닫을 때 allow-discrete) */
  .pop::backdrop {
    background: var(--scrim);
    opacity: 1;
    transition:
      opacity var(--dur) var(--ease-out-quart),
      overlay var(--dur) allow-discrete,
      display var(--dur) allow-discrete;
  }
  .pop:not([open])::backdrop {
    opacity: 0;
  }
  @starting-style {
    .pop[open]::backdrop {
      opacity: 0;
    }
  }
  /* ::backdrop 은 app.css 의 전역 움직임 줄이기 규칙(*)에 걸리지 않는다 */
  @media (prefers-reduced-motion: reduce) {
    .pop::backdrop {
      transition: none;
    }
  }
  :global(html:has(dialog.pop[open])) {
    overflow: hidden;
  }
  .inner {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3) var(--sp-3);
  }
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .kicker {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
    font-weight: 700;
    word-break: break-all;
  }
  .close {
    display: grid;
    flex: none;
    place-items: center;
    width: 40px;
    height: 40px;
    margin: -4px -8px 0 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-2);
    cursor: pointer;
  }
  .close:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .close:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .progress {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: 13px;
    font-weight: 600;
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .row {
    display: grid;
    grid-template-columns: 72px minmax(0, 1fr);
    gap: var(--sp-1);
    align-items: baseline;
  }
  .lbl {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .val p {
    margin: 0;
  }
  .cat {
    font-weight: 600;
  }
  .verdict {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .kind {
    color: var(--ink-2);
    font-size: 13px;
    font-weight: 600;
  }
  .wait {
    color: var(--ink-2);
    font-size: 13px;
    font-weight: 600;
  }
  .val .why {
    margin-top: 2px;
    font-size: 13px;
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-2);
    margin: 0;
    padding: var(--sp-2) 0;
    border-top: var(--line);
    border-bottom: var(--line);
  }
  .facts div {
    min-width: 0;
  }
  dt {
    color: var(--ink-2);
    font-size: var(--fs-aux);
  }
  dd {
    display: flex;
    flex-direction: column;
    margin: 2px 0 0;
  }
  dd b {
    font-size: 18px;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .trend {
    min-width: 0;
  }
  .missing,
  .steps {
    margin: 0;
    padding-left: 18px;
    color: var(--ink-2);
    font-size: 13px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    line-height: var(--lh-aux);
  }
  .bad,
  .steps li.bad {
    color: var(--danger);
  }
  p.bad {
    margin: 0;
    font-size: 13px;
  }
  .warnline {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-icon);
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  @media (max-width: 479.98px) {
    .facts {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--sp-1);
    }
  }
</style>
