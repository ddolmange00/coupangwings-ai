<script lang="ts">
  import { invalidate } from "$app/navigation";
  import type { CriteriaProfile, SourcingCriteria } from "$lib/api/contract/setup";
  import CriteriaPanel from "$lib/setup/CriteriaPanel.svelte";
  import { SECTIONS, sameCriteria, type SetupSection } from "$lib/setup/labels";
  import MarketsPanel from "$lib/setup/MarketsPanel.svelte";
  import RunsPanel from "$lib/setup/RunsPanel.svelte";
  import { SPECIAL } from "$lib/setup/special";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Skeleton from "$lib/ui/Skeleton.svelte";
  import type { PageProps } from "./$types";

  /**
   * S6 소싱 기준 — 자동 소싱이 어느 시장에서, 어떤 잣대로, 언제 돌았고, 어떻게 됐나(A-5 S6).
   * 한 화면 5구역(#markets·criteria·automation·history·special). 지금 구역 = E-1 "위치"(보라 밑줄).
   */
  let { data }: PageProps = $props();
  const crit = $derived(data.criteria.ok ? data.criteria : null);
  const runs = $derived(data.runs.ok ? data.runs : null);
  $effect(() => {
    setPage("소싱 기준", crit?.asOf ?? null, data.criteria.ok ? "" : data.criteria.reason);
  });

  // 조건 — 저장분과 화면 값(자동 실행 버튼이 "저장 전"을 알아야 해서 여기 둔다)
  let saved = $state<Record<CriteriaProfile, SourcingCriteria> | null>(null);
  let edit = $state<Record<CriteriaProfile, SourcingCriteria> | null>(null);
  $effect(() => {
    if (crit && saved === null) {
      saved = { auto: crit.auto, search: crit.search };
      edit = { auto: crit.auto, search: crit.search };
    }
  });
  const autoDirty = $derived(saved !== null && edit !== null && !sameCriteria(edit.auto, saved.auto));

  // 지금 구역 — 화면 위쪽에 걸린 구역
  let here = $state<SetupSection>("markets");
  $effect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((e): e is HTMLElement => e !== null);
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) here = top.target.id as SetupSection;
      },
      { rootMargin: "-120px 0px -60% 0px" },
    );
    for (const el of els) io.observe(el);
    return () => io.disconnect();
  });
  const index = $derived(SECTIONS.findIndex((s) => s.id === here));
  const reload = () => invalidate("app:setup");
</script>

<div class="setup">
  <nav class="secs" aria-label="소싱 기준 구역">
    {#each SECTIONS as s (s.id)}
      <a class="sec" class:on={s.id === here} href="#{s.id}" onclick={() => setTimeout(() => (here = s.id), 400)} aria-current={s.id === here ? "location" : undefined}>{s.label}</a>
    {/each}
    <span class="ind" style:--i={index} aria-hidden="true"></span>
  </nav>

  <section id="markets" class="block">
    <h3>수집 시장 <span class="q">어느 시장에서 모으나</span></h3>
    {#await data.markets}
      <div class="skel" aria-busy="true" aria-label="수집 시장을 읽는 중"><Skeleton height="40px" /><Skeleton height="32px" width="80%" /><Skeleton height="32px" width="60%" /></div>
    {:then m}
      {#if m.ok}
        <MarketsPanel initial={m} />
      {:else}
        <EmptyState kind="fetch-failed" title="수집 시장을 읽지 못했습니다" reason={m.reason} onretry={() => void reload()} />
      {/if}
    {/await}
  </section>

  <section id="criteria" class="block">
    <h3>소싱 조건 <span class="q">어떤 잣대로 거르나 — 자동 추출과 검색이 같은 계약</span></h3>
    {#if !crit}
      <EmptyState kind="fetch-failed" title="조건을 읽지 못했습니다" reason={data.criteria.ok ? "" : data.criteria.reason} onretry={() => void reload()} />
    {:else if edit && saved}
      <CriteriaPanel bind:edit bind:saved defaults={crit.defaults} samples={crit.samples} />
    {/if}
  </section>

  <section id="automation" class="block">
    <h3>자동 실행 <span class="q">언제 돌았고 어떻게 됐나</span></h3>
    {#if runs}
      <RunsPanel {runs} {autoDirty} part="automation" onreload={reload} />
    {:else}
      <EmptyState kind="fetch-failed" title="실행 기록을 읽지 못했습니다" reason={data.runs.ok ? "" : data.runs.reason} onretry={() => void reload()} />
    {/if}
  </section>

  <section id="history" class="block">
    <h3>수집 이력 <span class="q">수집 단계별 성공·실패 — 이력은 이 화면 한 곳</span></h3>
    {#if runs}<RunsPanel {runs} {autoDirty} part="history" onreload={reload} />{/if}
  </section>

  <section id="special" class="block">
    <details class="special disclosure">
      <summary><h3>특수상품 안내 <span class="q">인증·자격·신고가 필요한 카테고리 지도 (2026-08-18 조사 · 법령은 개정되므로 진입 전 재확인)</span></h3></summary>
      {#each SPECIAL as g (g.title)}
        <div class="sgroup {g.tone}">
          <h4>{g.title}</h4>
          <p class="sub">{g.note}</p>
          <dl>
            {#each g.items as it (it.name)}<div><dt>{it.name}</dt><dd>{it.need}</dd></div>{/each}
          </dl>
        </div>
      {/each}
    </details>
  </section>
</div>

<style>
  .setup {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    max-width: 1180px;
  }
  .secs {
    position: sticky;
    top: var(--head-h, 56px);
    z-index: var(--z-sticky);
    display: flex;
    border-bottom: var(--line);
    background: var(--canvas);
    --w: 104px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sec {
    display: inline-flex;
    flex: none;
    width: var(--w);
    min-height: 44px;
    align-items: center;
    justify-content: center;
    color: var(--ink-2);
    font-size: 14px;
    text-decoration: none;
  }
  .sec:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .sec.on {
    color: var(--ink);
    font-weight: 700;
  }
  .sec:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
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
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    scroll-margin-top: calc(var(--head-h, 56px) + 56px);
  }
  h3 {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 10px;
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
  }
  .q {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .skel {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .special summary {
    cursor: pointer;
    list-style: revert;
  }
  .special summary h3 {
    display: inline-flex;
  }
  .sgroup {
    margin-top: var(--sp-1);
    padding: 10px 14px;
    border-left: 3px solid var(--rule-strong);
  }
  .sgroup.danger {
    border-left-color: var(--danger);
  }
  .sgroup.warn {
    border-left-color: var(--warn);
  }
  .sgroup.info {
    border-left-color: var(--accent-line);
  }
  h4 {
    margin: 0;
    font-size: 14px;
  }
  .sub {
    margin: 2px 0 6px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  dl {
    margin: 0;
  }
  dl div {
    display: grid;
    grid-template-columns: 16rem 1fr;
    gap: 2px 12px;
    padding: 6px 0;
    border-top: var(--line);
    font-size: 13px;
  }
  dt {
    font-weight: 600;
  }
  dd {
    margin: 0;
    color: var(--ink-2);
  }
  @media (max-width: 767.98px) {
    .secs {
      --w: 88px;
    }
    dl div {
      grid-template-columns: 1fr;
    }
  }
</style>
