<script lang="ts">
  import { resolve } from "$app/paths";
  import type { TreeRes } from "../api/contract/keywords";
  import type { CallFail } from "../api/client";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import { enabledMarkets, marketEntries, marketOf, partQuery, ratioText } from "./filters";
  import { withScope, type ExploreQuery } from "./query";

  /**
   * S2 좌측 범위 목록 — 오늘 추천 · ★ 확정 · 켜진 시장(한 줄씩).
   * 켜진 범위 = E-1 "위치"(accent-tint 면 + 700). 항목은 링크라 뒤로가기로 돌아온다(S2 완료 조건 ②).
   * 트리를 못 읽어도 여기에만 사유를 쓰고, 추천·★·검색은 그대로 동작한다(S2 빈 상태).
   * 🔴 시장은 늘 한 줄 — 같은 상위 이름을 다시 그리거나 목록 안에서 중위를 펼치지 않는다(대표님 2026-10-10 "중복·부자연스러운 펼침").
   *    시장 안 세부 분류는 표 위 칩(ExploreList)으로 고른다 — filters.ts marketEntries.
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
  const current = $derived(marketOf(entries, query));
</script>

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
        {@const first = m.parts[0]}
        {@const on = current?.label === m.label}
        <li>
          {#if first}
            <a
              class="item"
              class:on
              aria-current={on ? "page" : undefined}
              href={hrefFor(partQuery(query, m, first))}
              title={m.note ? `${m.note}` : m.label}
            >
              <span class="name">{m.label}</span>
              <span class="n num" title="통과 / 전체 키워드">{ratioText(m.passed, m.keywords)}</span>
            </a>
          {:else}
            <p class="item off" title={m.note}>
              <span class="name">{m.label}</span>
              <span class="n">요약 전</span>
            </p>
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
  .item.off {
    margin: 0;
    color: var(--ink-3);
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
