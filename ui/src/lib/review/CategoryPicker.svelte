<script lang="ts">
  import type { CallFail } from "../api/client";
  import type { CategorySearchRes, RegisterPrepare } from "../api/contract/drafts";
  import { searchCategories } from "../api/drafts";
  import Button from "../ui/Button.svelte";

  /**
   * 카테고리 — 쿠팡 추천(상품명 기준)과 그 경로를 보여 주고, 이름으로 찾아 바꾼다.
   * 🔴 추천은 상품명 낱말로 한다 — "클리커"는 쿠팡에서 강아지 훈련 클리커(반려동물용품)다. 계수기라면 "계수기"로 찾아 바꾸십시오.
   * 바꾸면 고시·필수옵션·인증이 달라져 다시 불러와야 한다(onpick).
   */
  let { p, code, busy, onpick }: { p: RegisterPrepare; code: string; busy: boolean; onpick: (code: string) => void } = $props();

  let path = $state<string[] | null>(null);
  $effect(() => {
    const c = p.categoryCode;
    path = null;
    if (!c) return;
    const ctl = new AbortController();
    void searchCategories({ code: c }, ctl.signal).then((r) => {
      if (r.ok) path = r.rows[0]?.path ?? null;
    });
    return () => ctl.abort();
  });

  let q = $state("");
  let found = $state<CategorySearchRes | CallFail | null>(null);
  let searching = $state(false);
  async function find() {
    if (!q.trim()) return;
    searching = true;
    found = await searchCategories({ q: q.trim() });
    searching = false;
  }
</script>

<div class="cat">
  <p class="now">
    <span class="lab">카테고리</span>
    {#if p.categoryCode}
      <b>{path ? path.join(" › ") : (p.predictedCategory?.id === p.categoryCode ? p.predictedCategory.name : "경로 확인 중")}</b>
      <span class="sub">{p.categoryCode}{p.predictedCategory?.id === p.categoryCode ? " · 쿠팡이 상품명으로 추천" : " · 직접 고름"}</span>
    {:else}
      <b class="bad">미확정</b> <span class="sub">{p.categoryPredictionError ?? "아래에서 찾아 고르십시오"}</span>
    {/if}
  </p>
  <p class="sub">추천이 상품과 다르면(예: 계수기인데 반려동물용품) 이름으로 찾아 바꾸십시오 — 고시·필수옵션·인증이 새 카테고리 것으로 바뀝니다.</p>
  <form class="find" onsubmit={(e) => { e.preventDefault(); void find(); }}>
    <input bind:value={q} placeholder="카테고리 이름 — 예: 계수기, 카운터" maxlength="50" aria-label="카테고리 찾기" />
    <Button kind="secondary" type="submit" busy={searching} busyLabel="찾는 중…" disabled={!q.trim()}>찾기</Button>
  </form>
  {#if found && !found.ok}
    <p class="bad" role="alert">찾지 못했습니다 — {found.reason}</p>
  {:else if found?.ok}
    {#if found.rows.length === 0}
      <p class="sub">"{q}"가 들어간 카테고리가 없습니다 — 다른 낱말로 찾아 보십시오</p>
    {:else}
      <ul class="list">
        {#each found.rows as r (r.code)}
          <li>
            <button type="button" class="pick" class:on={r.code === code} disabled={busy} onclick={() => onpick(r.code)}>
              <span>{r.path.join(" › ")}</span><span class="sub">{r.code}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<style>
  .cat {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .now {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    margin: 0;
    font-size: 14px;
  }
  .lab {
    color: var(--ink-2);
    font-size: 13px;
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .bad {
    margin: 0;
    color: var(--danger);
  }
  .find {
    display: flex;
    gap: 6px;
  }
  .find input {
    flex: 1;
    min-width: 0;
    max-width: 320px;
    padding: 6px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  .list {
    display: flex;
    flex-direction: column;
    max-height: 240px;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .pick {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-top: var(--line);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }
  li:first-child .pick {
    border-top: 0;
  }
  .pick:hover:not(:disabled) {
    background: var(--hover);
    font-weight: 700;
  }
  .pick.on {
    outline: 2px solid var(--select-line);
    outline-offset: -2px;
    font-weight: 700;
  }
</style>
