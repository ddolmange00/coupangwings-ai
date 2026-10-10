<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "../ui/Icon.svelte";

  /**
   * 쿠팡 Wing 상품 등록 화면의 한 칸 묶음(기본정보 · 카테고리 · 옵션 · 이미지 · 상세설명 · 고시 · 검색어 · 배송·반품 · 구비서류).
   * 번호는 Wing 화면의 순서 그대로다 — 사람이 Wing 에서 채우던 순서로 채운다.
   * 머리에 이 묶음의 상태를 글자로 보인다(색만으로 알리지 않는다): 채울 것 N개 · 확인 N개 · 다 채움.
   */
  let { n, id, title, hint = "", todo = [], check = [], children }: {
    n: number;
    id: string;
    title: string;
    hint?: string;
    /** 등록을 막는 빈 칸·문제 */
    todo?: readonly string[];
    /** 막지 않지만 사람이 봐야 하는 것 */
    check?: readonly string[];
    children: Snippet;
  } = $props();
  const state = $derived(todo.length ? "todo" : check.length ? "check" : "done");
</script>

<section class="ws" {id} aria-labelledby="{id}-h">
  <header>
    <span class="n num" aria-hidden="true">{n}</span>
    <h4 id="{id}-h">{title}</h4>
    <span class="state {state}">
      {#if state === "todo"}<Icon name="alert" size={14} />채울 것 {todo.length}{:else if state === "check"}확인 {check.length}{:else}<Icon name="check" size={14} />다 채움{/if}
    </span>
  </header>
  {#if hint}<p class="hint">{hint}</p>{/if}
  {#if todo.length || check.length}
    <ul class="list">
      {#each todo as t (t)}<li class="todo">{t}</li>{/each}
      {#each check as t (t)}<li class="check">{t}</li>{/each}
    </ul>
  {/if}
  <div class="body">{@render children()}</div>
</section>

<style>
  .ws {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-2);
    border-top: var(--line);
    scroll-margin-top: calc(var(--head-h, var(--topbar-h, 56px)) + 12px);
    min-width: 0;
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .n {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--ink);
    color: var(--canvas, #fff);
    font-size: 12px;
    font-weight: 700;
  }
  h4 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    line-height: 1.3;
    min-width: 0;
  }
  .state {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    flex: none;
    padding: 1px 8px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
    white-space: nowrap;
  }
  .state.todo {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .state.check {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .state.done {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .hint {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .list li {
    padding: 4px 8px;
    border-radius: var(--radius-sm);
  }
  .list li + li {
    margin-top: 2px;
  }
  .list .todo {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .list .check {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
</style>
