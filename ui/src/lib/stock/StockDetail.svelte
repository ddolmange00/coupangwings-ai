<script lang="ts">
  import { STOCK_LOT_LABEL, type StockLot, type StockRow } from "../api/contract/operations";
  import { addStockLot, setReorderAt } from "../api/operations";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import { checkLot, checkReorder, kstDay, lotsOf, openOrders, signedQty, won, type LotDraft, type LotKindInput } from "./stock";

  /**
   * 사입 상품 한 줄을 펼친 칸 — 장면: "물건이 들어왔다/시켰다/모자란다를 적고, 지난 기록으로 확인한다".
   * 왼쪽 = 적기(해외 발주 · 입고 · 조정) + 다시 주문 기준 · 오른쪽 = 이 상품의 재고 기록.
   * 🔴 출고는 손으로 적지 않는다 — 이 앱에서 송장을 올리면 서버가 적는다. 앱 밖에서 보냈으면 조정으로 뺀다.
   */
  let { row, lots, ondone }: { row: StockRow; lots: readonly StockLot[]; ondone: (text: string) => Promise<void> } = $props();

  const KINDS: readonly { id: LotKindInput; label: string; help: string }[] = [
    { id: "ordered", label: "해외 발주", help: "해외 판매처에 주문했고 아직 안 왔습니다 — '오는 중'으로 잡힙니다(재고는 안 바뀝니다)" },
    { id: "received", label: "입고", help: "물건이 국내 창고에 들어왔습니다 — 재고가 늘어납니다. 시킨 발주를 받았으면 고르십시오" },
    { id: "adjust", label: "조정", help: "분실·불량·실사·앱 밖 출고 — 늘리면 +, 빼면 -. 사유를 적어야 합니다" },
  ];

  const open = $derived(openOrders(lots, row.vendorSku));
  const history = $derived(lotsOf(lots, row.vendorSku));
  let draft = $state<LotDraft>({ kind: "received", qty: "", unitCost: "", note: "", fromLotId: null });
  let busy = $state(false);
  let failure = $state<string | null>(null);
  const check = $derived(checkLot(row.vendorSku, draft));
  const help = $derived(KINDS.find((k) => k.id === draft.kind)?.help ?? "");

  function receive(l: StockLot) {
    draft = { kind: "received", qty: String(l.qty), unitCost: l.unitCost === null ? "" : String(l.unitCost), note: "", fromLotId: l.id };
  }
  function pick(kind: LotKindInput) {
    draft = { ...draft, kind, fromLotId: kind === "received" ? draft.fromLotId : null, unitCost: kind === "adjust" ? "" : draft.unitCost };
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!check.ok) {
      failure = check.reason;
      return;
    }
    busy = true;
    failure = null;
    const r = await addStockLot(check.req);
    busy = false;
    if (!r.ok) {
      failure = r.reason;
      return;
    }
    draft = { kind: draft.kind, qty: "", unitCost: "", note: "", fromLotId: null };
    await ondone(`${row.name} — ${r.done}`);
  }

  // svelte-ignore state_referenced_locally
  let reorder = $state(row.reorderAtSet ? String(row.reorderAt) : "");
  let reorderBusy = $state(false);
  let reorderFail = $state<string | null>(null);
  const reorderCheck = $derived(checkReorder(reorder));
  async function saveReorder(event: SubmitEvent) {
    event.preventDefault();
    if (!reorderCheck.ok) {
      reorderFail = reorderCheck.reason;
      return;
    }
    reorderBusy = true;
    reorderFail = null;
    const r = await setReorderAt({ vendorSku: row.vendorSku, reorderAt: reorderCheck.value });
    reorderBusy = false;
    if (!r.ok) {
      reorderFail = r.reason;
      return;
    }
    await ondone(`${row.name} — ${r.done}`);
  }
  const uid = $props.id();
</script>

<div class="detail">
  <div class="write">
    {#if row.reason}<p class="reason">{row.reason}</p>{/if}

    {#if open.length}
      <div class="incoming">
        <p class="k">오는 중인 발주</p>
        <ul>
          {#each open as l (l.id)}
            <li>
              <span><b class="num">{l.qty}개</b> · {formatAsOf(l.at).text} 발주{l.unitCost !== null ? ` · 개당 ${won(l.unitCost)}` : ""}{l.note ? ` · ${l.note}` : ""}</span>
              <Button kind="secondary" onclick={() => receive(l)}>입고로 받기</Button>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <form class="lot" onsubmit={submit} aria-labelledby="{uid}-t">
      <p class="k" id="{uid}-t">재고 기록 적기</p>
      <div class="seg" role="group" aria-label="기록 종류">
        {#each KINDS as k (k.id)}
          <button type="button" aria-pressed={draft.kind === k.id} class:on={draft.kind === k.id} onclick={() => pick(k.id)}>{k.label}</button>
        {/each}
      </div>
      <p class="help">{help}</p>
      {#if draft.kind === "received" && open.length}
        <label class="wide">
          <span>받은 발주</span>
          <select bind:value={draft.fromLotId}>
            <option value={null}>발주 기록 없이 입고</option>
            {#each open as l (l.id)}<option value={l.id}>{formatAsOf(l.at).text} 발주 {l.qty}개</option>{/each}
          </select>
        </label>
      {/if}
      <label>
        <span>{draft.kind === "adjust" ? "조정 수량(빼면 -)" : "수량(개)"}</span>
        <input bind:value={draft.qty} inputmode={draft.kind === "adjust" ? "text" : "numeric"} autocomplete="off" placeholder={draft.kind === "adjust" ? "예: -2" : "예: 50"} />
      </label>
      {#if draft.kind !== "adjust"}
        <label>
          <span>개당 원가(원) <span class="aux">관부가세·운송 포함</span></span>
          <input bind:value={draft.unitCost} inputmode="numeric" autocomplete="off" placeholder={draft.fromLotId !== null ? "비우면 발주 원가" : "모르면 비워 두기"} />
        </label>
      {/if}
      <label class="wide">
        <span>{draft.kind === "adjust" ? "사유(필수)" : "메모"}</span>
        <input bind:value={draft.note} maxlength="200" autocomplete="off" placeholder={draft.kind === "adjust" ? "예: 포장 중 파손 2개" : "예: 1688 주문 2026-10-08, 배대지 묶음 3"} />
      </label>
      <div class="acts">
        <Button kind="primary" type="submit" busy={busy} busyLabel="적는 중…" disabled={busy}>{KINDS.find((k) => k.id === draft.kind)?.label} 적기</Button>
        {#if draft.qty && !check.ok}<span class="bad">{check.reason}</span>{/if}
      </div>
      {#if failure}<p class="bad" role="alert">{failure}</p>{/if}
    </form>

    <form class="reorder" onsubmit={saveReorder}>
      <label>
        <span>다시 주문할 기준 — 이 수량 이하면 "부족"</span>
        <span class="inline">
          <input bind:value={reorder} inputmode="numeric" autocomplete="off" placeholder="예: 20" aria-invalid={reorder !== "" && !reorderCheck.ok} />
          <span class="aux">개</span>
          <Button kind="secondary" type="submit" busy={reorderBusy} busyLabel="저장 중…" disabled={reorderBusy || reorder === ""}>저장</Button>
        </span>
      </label>
      {#if !row.reorderAtSet}<p class="aux">아직 정하지 않아 "부족" 알림이 없습니다 — 해외에서 다시 받는 데 걸리는 날 × 하루 판매 정도로 잡으십시오.</p>{/if}
      {#if reorderFail}<p class="bad" role="alert">{reorderFail}</p>{/if}
    </form>
  </div>

  <div class="history">
    <p class="k">재고 기록 <span class="aux">{history.length}건</span></p>
    {#if history.length === 0}
      <p class="aux">아직 기록이 없습니다. 받은 물건을 '입고'로 적으면 재고가 잡힙니다.</p>
    {:else}
      <table>
        <thead><tr><th>날짜</th><th>종류</th><th class="r">수량</th><th class="r">개당 원가</th><th>메모 · 누가</th></tr></thead>
        <tbody>
          {#each history as l (l.id)}
            {@const s = signedQty(l)}
            <tr class:muted={l.kind === "ordered" && l.closedAt}>
              <td class="num">{kstDay(l.at)}</td>
              <td><span class="kind {l.kind}">{STOCK_LOT_LABEL[l.kind]}{l.kind === "ordered" ? (l.closedAt ? " · 받음" : " · 오는 중") : ""}</span></td>
              <td class="r num">{s === null ? `(${l.qty})` : s > 0 ? `+${s}` : s}</td>
              <td class="r num">{l.unitCost === null ? "—" : l.unitCost.toLocaleString("ko-KR")}</td>
              <td class="note">{[l.note, l.kind === "shipped" && l.ref ? `주문 ${l.ref}` : null, l.by ?? "이름 없음"].filter(Boolean).join(" · ")}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
</div>

<style>
  .detail {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--sp-3);
    padding: var(--sp-2);
    border-radius: var(--radius-md);
    background: var(--surface-2);
  }
  .write {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .k {
    margin: 0 0 6px;
    font-size: var(--fs-table);
    font-weight: 600;
  }
  .aux {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .reason {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .incoming ul {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .incoming li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px var(--sp-1);
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-size: var(--fs-table);
  }
  .lot {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px var(--sp-1);
  }
  .lot > .k,
  .lot > .seg,
  .lot > .help,
  .lot > .wide,
  .lot > .acts,
  .lot > .bad {
    grid-column: 1 / -1;
  }
  .seg {
    display: inline-flex;
    justify-self: start;
    padding: 3px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .seg button {
    min-height: 34px;
    padding: 0 14px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    cursor: pointer;
  }
  .seg button:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .seg button.on {
    background: var(--ink);
    color: var(--surface);
    font-weight: 700;
  }
  .help {
    margin: -4px 0 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  input,
  select {
    width: 100%;
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--fs-table);
    font-variant-numeric: tabular-nums;
  }
  input::placeholder {
    color: var(--ink-3);
  }
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  input[aria-invalid="true"] {
    border-color: var(--danger);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .reorder {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: var(--sp-2);
    border-top: var(--line);
  }
  .reorder p {
    margin: 0;
  }
  .inline {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
  }
  .inline input {
    width: 120px;
  }
  .history {
    min-width: 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th {
    padding: 6px 8px;
    border-bottom: 1px solid var(--ink);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
    text-align: left;
    white-space: nowrap;
  }
  td {
    padding: 7px 8px;
    border-bottom: var(--line);
    vertical-align: top;
  }
  .r {
    text-align: right;
  }
  tr.muted td {
    color: var(--ink-3);
  }
  .note {
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .kind {
    white-space: nowrap;
    font-weight: 500;
  }
  .kind.shipped {
    color: var(--ink-2);
  }
  .kind.adjust {
    color: var(--warn);
  }
  @media (max-width: 1023.98px) {
    .detail {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 767.98px) {
    .detail {
      padding: 12px;
    }
    .lot {
      grid-template-columns: minmax(0, 1fr);
    }
    .seg {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      justify-self: stretch;
    }
    .seg button {
      min-height: 44px;
      padding: 0 4px;
    }
    input,
    select {
      min-height: 44px;
      font-size: 16px;
    }
    .acts :global(.btn) {
      width: 100%;
      min-height: 48px;
    }
    .acts > :global(*) {
      flex: 1 1 100%;
    }
    .incoming li :global(.btn) {
      min-height: 44px;
    }
    th:nth-child(4),
    td:nth-child(4) {
      display: none;
    }
  }
</style>
