<script lang="ts">
  import { COST_UNKNOWN_PREFIX, type ItemChangeReq, type ProductItem } from "../api/contract/products";
  import { changeItem } from "../api/products";
  import Button from "../ui/Button.svelte";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { onEscape } from "../ui/keys";
  import { checkPrice, checkQuantity } from "./labels";

  /**
   * 옵션 한 줄 — 판매가·재고 칸 안 수정 + 판매중지/재개(A-5 S10). 🔴 전부 쿠팡 쓰기.
   * 칸을 바꾸면 행 아래 확인 줄(변경 전 → 후). 50% 넘는 가격 변경은 강제 체크를 해야 확정된다.
   * 실패하면 쿠팡 사유 원문을 두고 입력값은 지키지 않고 그대로 둔다(다시 누를 수 있게). window.prompt/confirm 0.
   */
  let { productId, item, onchanged }: { productId: string; item: ProductItem; onchanged: (done: string) => Promise<void> } = $props();

  let priceText = $state("");
  let qtyText = $state("");
  $effect(() => {
    priceText = item.salePrice === null ? "" : String(item.salePrice);
    qtyText = item.quantity === null ? "" : String(item.quantity);
  });

  const priceChanged = $derived(priceText.trim() !== (item.salePrice === null ? "" : String(item.salePrice)));
  const qtyChanged = $derived(qtyText.trim() !== (item.quantity === null ? "" : String(item.quantity)));
  const price = $derived(checkPrice(priceText, item.salePrice));
  const qty = $derived(checkQuantity(qtyText));
  let force = $state(false);
  /** 서버가 "원가 모름"으로 거절했다(409) — 사람이 확인 칸을 체크해야 다시 보낸다 */
  let costUnknown = $state(false);
  let costAck = $state(false);
  let busy = $state(false);
  let failure = $state<string | null>(null);

  const won = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ko-KR")}원`);

  async function send(req: ItemChangeReq): Promise<string | null> {
    if (!item.vendorItemId) return "옵션ID 가 없습니다(임시저장)";
    const r = await changeItem(productId, item.vendorItemId, req);
    if (!r.ok) {
      if (req.action === "price" && "status" in r && r.status === 409 && r.reason.startsWith(COST_UNKNOWN_PREFIX)) costUnknown = true;
      return r.reason;
    }
    await onchanged(`${item.itemName || "옵션"} — ${r.done}`);
    return null;
  }

  async function apply() {
    busy = true;
    failure = null;
    if (priceChanged && price.ok) {
      const reason = await send({ action: "price", price: price.price, force: price.needsForce && force, ...(costUnknown && costAck ? { costUnknownAck: true } : {}) });
      if (reason) {
        failure = `판매가 — ${reason}`;
        busy = false;
        return;
      }
    }
    if (qtyChanged && qty.ok) {
      const reason = await send({ action: "quantity", quantity: qty.quantity });
      if (reason) failure = `재고 — ${reason}`;
    }
    busy = false;
    force = false;
    if (!failure) {
      costUnknown = false;
      costAck = false;
    }
  }

  function cancel() {
    priceText = item.salePrice === null ? "" : String(item.salePrice);
    qtyText = item.quantity === null ? "" : String(item.quantity);
    force = false;
    failure = null;
    costUnknown = false;
    costAck = false;
  }
</script>

<li class="item" {@attach onEscape(cancel)}>
  <div class="head">
    <span class="nm">{item.itemName || "(옵션명 없음)"}</span>
    <span class="sub">{item.modelNo ? `모델 ${item.modelNo}` : "모델명 없음"}{item.vendorItemId ? ` · 옵션ID ${item.vendorItemId}` : ""}</span>
  </div>
  {#if !item.vendorItemId}
    <p class="sub">옵션ID 없음(임시저장) — 위 등록 상태에서 승인요청을 보내 승인된 뒤에 수정할 수 있습니다 · 판매가 {won(item.salePrice)} · 재고 {item.quantity ?? "—"}</p>
  {:else}
    <div class="cells">
      <label class="cell">
        <span>판매가(원)</span>
        <input inputmode="numeric" bind:value={priceText} class:changed={priceChanged} aria-invalid={priceChanged && !price.ok} />
      </label>
      <label class="cell">
        <span>재고</span>
        <input inputmode="numeric" bind:value={qtyText} class:changed={qtyChanged} aria-invalid={qtyChanged && !qty.ok} />
      </label>
      <div class="sale">
        <InlineConfirm label="판매중지" confirmLabel="중지 확정" busyLabel="중지하는 중…" message="이 옵션 판매를 중지합니다 — 구매자가 더 이상 살 수 없습니다." onconfirm={() => send({ action: "stop" })} />
        <InlineConfirm label="판매재개" confirmLabel="재개 확정" busyLabel="재개하는 중…" message="이 옵션 판매를 다시 엽니다." onconfirm={() => send({ action: "resume" })} />
      </div>
    </div>
    {#if priceChanged || qtyChanged}
      <div class="confirm" role="group" aria-label="변경 확인">
        {#if priceChanged}
          {#if price.ok}
            <p>판매가 <b class="num">{won(item.salePrice)}</b> → <b class="num">{won(price.price)}</b> <span class="sub">({price.ratio >= 0 ? "+" : ""}{(price.ratio * 100).toFixed(1)}%)</span></p>
            {#if price.needsForce}
              <label class="force"><input type="checkbox" bind:checked={force} /> 50% 넘는 변경입니다 — 비율 제한 없이 강제로 바꿉니다</label>
            {/if}
            {#if costUnknown}
              <label class="force"><input type="checkbox" bind:checked={costAck} /> 원가 모름 — 마진을 확인하지 못한 채로 이 판매가로 바꿉니다</label>
            {/if}
          {:else}
            <p class="bad">{price.reason}</p>
          {/if}
        {/if}
        {#if qtyChanged}
          {#if qty.ok}<p>재고 <b class="num">{item.quantity ?? "—"}</b> → <b class="num">{qty.quantity}</b>개</p>{:else}<p class="bad">{qty.reason}</p>{/if}
        {/if}
        <div class="acts">
          <Button
            kind="primary"
            busy={busy}
            busyLabel="쿠팡에 보내는 중…"
            disabled={(priceChanged && (!price.ok || (price.needsForce && !force) || (costUnknown && !costAck))) || (qtyChanged && !qty.ok)}
            onclick={() => void apply()}>변경 확정</Button>
          <Button kind="quiet" onclick={cancel}>취소</Button>
        </div>
      </div>
    {/if}
    {#if failure}<p class="bad" role="alert">{failure}</p>{/if}
  {/if}
</li>

<style>
  .item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 0;
    border-top: var(--line);
  }
  .item:first-child {
    border-top: 0;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-1);
  }
  .nm {
    font-weight: 600;
    font-size: var(--fs-table);
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .cells {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1) var(--sp-2);
  }
  .cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-aux);
    color: var(--ink-2);
  }
  .cell input {
    width: 132px;
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* 역할 "선택": 바꾼 칸 = 검정 2px 테두리 */
  .cell input.changed {
    border-color: transparent;
    box-shadow: inset 0 0 0 2px var(--select-line);
    font-weight: 700;
  }
  .cell input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .sale {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin-left: auto;
  }
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    box-shadow: inset 0 0 0 1px var(--rule-strong);
    font-size: 13px;
  }
  .confirm p {
    margin: 0;
  }
  .force {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--warn);
    font-weight: 600;
  }
  .acts {
    display: flex;
    gap: var(--sp-1);
    margin-top: 4px;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
</style>
