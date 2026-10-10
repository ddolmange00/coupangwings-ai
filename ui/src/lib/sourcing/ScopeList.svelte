<script lang="ts">
  import { resolve } from "$app/paths";
  import type { TreeRes } from "../api/contract/keywords";
  import type { CallFail } from "../api/client";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import { enabledMarkets, foldAfter, marketEntries, ratioText, topExpanded, topToggle, type TopFold } from "./filters";
  import type { TreeTop } from "../api/contract/keywords";
  import { withScope, type ExploreQuery } from "./query";
  import { slide } from "svelte/transition";
  import { DUR, easeOut, ms } from "../ui/motion";

  /**
   * S2 좌측 범위 목록 — 오늘 추천 · ★ 확정 · 켜진 큐레이션 시장의 상위 › 중위(A-3 1단계).
   * 켜진 범위 = E-1 "위치"(accent-tint 면 + 700). 항목은 링크라 뒤로가기로 돌아온다(S2 완료 조건 ②).
   * 트리를 못 읽어도 여기에만 사유를 쓰고, 추천·★·검색은 그대로 동작한다(S2 빈 상태).
   * 펼쳐진 상위를 다시 누르면 접힌다(filters.ts topToggle) — 접힘은 화면 안 상태라 다른 상위로 가면 풀린다.
   * 시장 한 줄(filters.ts marketEntries): 시장이 중위 하나면 그 중위로, 상위 하나 전체면 그 상위로 가는 한 줄. 통과 수 많은 순.
   */
  let {
    tree,
    query,
    hrefFor,
    onretry,
  }: {
    tree: TreeRes | CallFail | null;
    query: ExploreQuery;
    hrefFor: (q: ExploreQuery) => string;
    onretry: () => void;
  } = $props();

  const markets = $derived(tree?.ok ? enabledMarkets(tree.markets) : null);
  const entries = $derived(tree?.ok ? marketEntries(tree.markets) : []);
  const isTop = (top: string) => query.scope === "cat" && query.top === top && query.mid === null;
  const isMid = (top: string, mid: string) => query.scope === "cat" && query.top === top && query.mid === mid;

  /** 사람이 접은 지금 상위. 주소가 다른 상위로 바뀌거나, 접은 뒤 주소에 다시 중위가 오면(뒤로가기) 푼다(filters.ts foldAfter) */
  let fold = $state<TopFold | null>(null);
  $effect(() => {
    const next = foldAfter(query, fold);
    if (next !== fold) fold = next;
  });

  function clickTop(event: MouseEvent, top: string) {
    // 새 탭·새 창으로 여는 누름은 링크에 맡긴다
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const next = topToggle(query, top, fold);
    fold = next.fold;
    if (next.go === null) event.preventDefault();
  }
</script>

{#snippet topRow(t: TreeTop, label: string, note: string)}
  {@const open = topExpanded(query, t.name, fold)}
  <a
    class="item"
    class:on={isTop(t.name)}
    class:within={query.scope === "cat" && query.top === t.name && !isTop(t.name)}
    aria-current={isTop(t.name) ? "page" : undefined}
    aria-expanded={t.mids.length > 0 ? open : undefined}
    href={hrefFor(withScope(query, "cat", { top: t.name }))}
    title={note ? `${note} · ${t.name}` : t.name}
    onclick={(event) => clickTop(event, t.name)}
  >
    <span class="name">{label}</span>
    <span class="n num" title="통과 / 전체 키워드">{ratioText(t.passed, t.keywords)}</span>
  </a>
  {#if open && t.mids.length > 0}
    <ul class="mids" transition:slide={{ duration: ms(DUR), easing: easeOut }}>
      {#each t.mids as mid (mid.name)}
        <li>
          <a
            class="item mid"
            class:on={isMid(t.name, mid.name)}
            aria-current={isMid(t.name, mid.name) ? "page" : undefined}
            href={hrefFor(withScope(query, "cat", { top: t.name, mid: mid.name }))}
            title={mid.partial ? "이 중위의 일부만 이 시장입니다(시장 기준이 중위보다 깊음)" : undefined}
          >
            <span class="name">{mid.name}{mid.partial ? " ·일부" : ""}</span>
            <span class="n num">{ratioText(mid.passed, mid.keywords)}</span>
          </a>
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

<nav class="scope" aria-label="범위">
  <a class="item" class:on={query.scope === "recommend"} aria-current={query.scope === "recommend" ? "page" : undefined} href={hrefFor(withScope(query, "recommend"))}>
    오늘 추천
  </a>
  <a class="item" class:on={query.scope === "starred"} aria-current={query.scope === "starred" ? "page" : undefined} href={hrefFor(withScope(query, "starred"))}>
    ★ 확정
  </a>

  <p class="group">켜진 시장 · 통과/전체 키워드</p>
  {#if tree === null}
    <div class="sk">
      {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton height="28px" />{/each}
    </div>
  {:else if !tree.ok}
    <div class="fail" role="alert">
      <p>범위 목록을 읽지 못했습니다</p>
      <p class="reason">{tree.reason}</p>
      <Button kind="quiet" onclick={onretry}>다시 읽기</Button>
    </div>
  {:else if markets}
    <ul class="markets">
      {#each entries as m (m.label)}
        <li>
          {#if m.target && m.target.mid !== null}
            {@const t = m.target}
            <a
              class="item"
              class:on={isMid(t.top, t.mid ?? "")}
              aria-current={isMid(t.top, t.mid ?? "") ? "page" : undefined}
              href={hrefFor(withScope(query, "cat", { top: t.top, mid: t.mid }))}
              title="{m.note ? `${m.note} · ` : ''}{t.top} › {t.mid}{t.partial ? ' (이 중위의 일부만 이 시장)' : ''}"
            >
              <span class="name">{m.label}</span>
              <span class="n num" title="통과 / 전체 키워드">{ratioText(m.passed, m.keywords)}</span>
            </a>
          {:else if m.target}
            {@const top = m.tops[0]}
            {#if top}{@render topRow(top, m.label, m.note)}{/if}
          {:else}
            <p class="market" title={m.note}>{m.label}</p>
            {#if m.tops.length === 0}
              <p class="note">{tree.countsReason ?? "이 시장의 상위 분류가 아직 요약되지 않았습니다"}</p>
            {/if}
            <ul>
              {#each m.tops as t (t.name)}<li>{@render topRow(t, t.name, "")}</li>{/each}
            </ul>
          {/if}
        </li>
      {:else}
        <li><p class="note">켜진 시장이 없습니다 — 기준에서 수집 시장을 켜십시오</p></li>
      {/each}
    </ul>
    {#if tree.countsReason}<p class="legend">{tree.countsReason}</p>{/if}
    {#if markets.off > 0}
      <p class="legend">꺼진 시장 {markets.off}개 — <a href="{resolve('/sourcing/setup')}#markets">기준에서 켜기</a></p>
    {/if}
    {#if tree.unknownFocus.length > 0}
      <p class="legend warn">설정에 있지만 시장 목록에 없는 이름: {tree.unknownFocus.join(", ")}</p>
    {/if}
    {#if tree.settingsReason}
      <p class="legend warn">{tree.settingsReason}</p>
    {/if}
    {#if tree.summaryComputedAt}
      <p class="legend">요약 {formatAsOf(tree.summaryComputedAt).text}</p>
    {/if}
  {/if}
</nav>

<style>
  .scope {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .mids {
    margin: 2px 0 4px 12px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--control-h);
    padding: 0 10px;
    border-radius: var(--radius-sm);
    color: var(--ink);
    font-size: var(--fs-table);
    text-decoration: none;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .item.mid {
    min-height: 32px;
    font-size: 13px;
  }
  .item:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .item.on {
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-weight: 700;
  }
  .item.on:hover {
    background: var(--accent-tint-hover);
  }
  .item.within {
    font-weight: 600;
  }
  .item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .n {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .on .n {
    color: var(--accent-strong);
  }
  .group {
    margin: var(--sp-2) 0 4px;
    padding: 0 10px;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .market {
    margin: var(--sp-1) 0 2px;
    padding: 0 10px;
    color: var(--ink);
    font-size: 13px;
    font-weight: 600;
  }
  .note,
  .legend {
    margin: 4px 0 0;
    padding: 0 10px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    line-height: var(--lh-aux);
  }
  .legend.warn {
    color: var(--warn);
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 10px;
  }
  .fail {
    padding: 0 10px;
    font-size: 13px;
  }
  .fail p {
    margin: 0 0 4px;
  }
  .reason {
    color: var(--danger);
    word-break: break-all;
  }
</style>
