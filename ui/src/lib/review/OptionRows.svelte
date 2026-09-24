<script lang="ts">
  import type { RegisterPrepare } from "../api/contract/drafts";
  import Button from "../ui/Button.svelte";
  import type { OptionRow } from "./attrs";
  import { won } from "./labels";

  /**
   * 판매 옵션 — 색상이 여러 개면 **줄을 나눈다**. 줄마다 쿠팡 옵션(구매자가 고르는 단위) 하나가 생기고,
   * 그 줄의 "색상" 값이 쿠팡 필수 구매옵션 색상에 들어간다. 한 칸에 "블랙, 화이트"처럼 몰아 쓰면 쿠팡이 거절한다.
   * 도매꾹 옵션을 읽었으면 줄을 미리 채운다(숨긴·품절 옵션은 뺀다). 추가금은 기본 판매가에 더한다.
   */
  let {
    p,
    rows = $bindable(),
    axis = $bindable(),
    axes,
    sellPrice,
  }: { p: RegisterPrepare; rows: OptionRow[]; axis: string | null; axes: string[]; sellPrice: number } = $props();

  const hiddenOpts = $derived((p.source.options ?? []).filter((o) => o.hidden));
  const add = () => (rows = [...rows, { name: "", axisValue: "", priceDelta: 0 }]);
  const remove = (i: number) => (rows = rows.filter((_, j) => j !== i));
  const qtyOf = (name: string) => p.source.options?.find((o) => o.name === name)?.qty ?? null;
</script>

<div class="opts">
  <div class="head">
    <b>판매 옵션</b>
    <span class="sub">{rows.length > 1 ? `${rows.length}개 — 줄마다 쿠팡 옵션 하나` : "단품 — 옵션 하나"}</span>
  </div>
  <p class="guide">
    색상(또는 사이즈)이 <b>여러 개면 줄을 나누십시오</b> — "블랙, 화이트"처럼 한 칸에 쓰면 쿠팡이 "유효하지 않은 구매 옵션 값"으로 거절합니다.
    한 가지만 팔면 줄 없이 위 칸에 값 하나만 넣으면 됩니다.
  </p>
  {#if p.source.options === null && p.source.optionCount > 1}
    <p class="warn">
      도매꾹에 옵션이 {p.source.optionCount}개 있는데 형식을 읽지 못해 자동으로 채우지 못했습니다 — 도매꾹 상품 페이지의 옵션을 보고 줄을 추가하십시오.
      <details><summary>도매꾹 옵션 원문</summary><code>{p.source.optionsRaw || "(비어 있음)"}</code></details>
    </p>
  {:else if (p.source.options?.length ?? 0) > 1}
    <p class="sub">도매꾹 옵션 {p.source.options?.length}개에서 채웠습니다{hiddenOpts.length ? ` · 숨김·판매중지 ${hiddenOpts.length}개(${hiddenOpts.map((o) => o.name).join(", ")})는 뺐습니다` : ""}.</p>
  {/if}

  {#if rows.length > 0}
    <label class="axis">
      <span>줄마다 달라지는 항목</span>
      <select bind:value={axis}>
        {#each axes as a (a)}<option value={a}>{a}</option>{/each}
      </select>
      {#if axes.length === 0}<span class="warn">이 카테고리에는 구매자가 고르는 필수 항목이 없습니다 — 단품으로 올리십시오</span>{/if}
    </label>
    <table>
      <thead><tr><th>옵션 이름(쿠팡에 보임)</th><th>{axis ?? "값"}</th><th>추가금</th><th>판매가</th><th>도매 재고</th><th></th></tr></thead>
      <tbody>
        {#each rows as r, i (i)}
          <tr>
            <td><input bind:value={r.name} maxlength="150" placeholder="예: 블랙" aria-label="{i + 1}번째 옵션 이름" /></td>
            <td><input bind:value={r.axisValue} maxlength="100" placeholder={r.name || "이름과 같게"} aria-label="{i + 1}번째 {axis ?? '값'}" /></td>
            <td><input class="num" type="number" step="100" bind:value={r.priceDelta} aria-label="{i + 1}번째 추가금" /></td>
            <td class="num">{won(sellPrice + (Number(r.priceDelta) || 0))}</td>
            <td class="num">{qtyOf(r.name) ?? "—"}</td>
            <td><Button kind="quiet" onclick={() => remove(i)}>빼기</Button></td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
  <div class="row">
    <Button kind="secondary" onclick={add}>{rows.length ? "줄 추가" : "색상 여러 개로 나누기"}</Button>
    {#if rows.length}<Button kind="quiet" onclick={() => (rows = [])}>단품으로 되돌리기</Button>{/if}
  </div>
</div>

<style>
  .opts {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .head {
    display: flex;
    gap: 8px;
    align-items: baseline;
    font-size: 14px;
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .guide {
    margin: 0;
    font-size: 13px;
  }
  .warn {
    margin: 0;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .warn code {
    display: block;
    margin-top: 4px;
    white-space: pre-wrap;
    word-break: break-all;
    font-size: 11px;
  }
  .axis {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th {
    padding: 4px 6px 4px 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
    text-align: left;
  }
  td {
    padding: 4px 6px 4px 0;
  }
  input,
  select {
    width: 100%;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  .axis select {
    width: auto;
  }
  input.num {
    width: 96px;
  }
  .row {
    display: flex;
    gap: 6px;
  }
</style>
