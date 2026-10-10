<script lang="ts">
  import type { StockRow } from "../api/contract/operations";
  import type { InvoiceRow } from "../api/contract/orders";
  import { uploadInvoice } from "../api/orders";
  import { formatAsOf } from "../shell/time";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { checkInvoice } from "./labels";

  /** 송장 한 줄 — 택배사 · 송장번호 → [등록](2단 확인). 🔴 6개월 안 같은 번호 재등록 불가 */
  /**
   * stock = 사입 주문일 때 그 상품의 지금 재고(재고 장부) — 사입 방식 화면만 넘긴다. 없으면 안 그린다.
   * 이 앱에서 송장을 올리면 서버가 출고만큼 재고 장부에서 뺀다(같은 주문은 한 번만).
   */
  let {
    row,
    couriers,
    ondone,
    stock = null,
  }: {
    row: InvoiceRow;
    couriers: { code: string; name: string; digits: string }[];
    ondone: (text: string) => Promise<void>;
    stock?: { onHand: number | null; status: StockRow["status"]; href: string } | null;
  } = $props();
  let courier = $state("CJGLS");
  let number = $state("");
  const check = $derived(checkInvoice(number));
  const courierName = $derived(couriers.find((c) => c.code === courier)?.name ?? courier);

  async function send(): Promise<string | null> {
    if (!check.ok || row.orderId === null || row.vendorItemId === null) return "입력을 확인하십시오";
    const r = await uploadInvoice(row.shipmentBoxId, { orderId: row.orderId, vendorItemId: row.vendorItemId, deliveryCompanyCode: courier, invoiceNumber: check.value });
    if (!r.ok) return r.reason;
    await ondone(`${row.productName} — ${r.done}`);
    return null;
  }
</script>

<li class="row">
  <div class="what">
    <b>{row.productName}</b>
    <span class="sub">×{row.qty} · 주문 {row.orderId ?? "—"} · 박스 {row.shipmentBoxId}{row.orderedAt ? ` · ${formatAsOf(row.orderedAt).text}` : ""}</span>
  </div>
  <!-- 위탁 발주 — 도매매(위탁)·도매꾹(사입)에서 고객 주소로 주문해야 공급사가 보낸다. 자동 발주(도매꾹 Private API)는 권한 승인 전 -->
  {#if row.purchase}
    {@const pu = row.purchase}
    <div class="buy">
      <p>
        <b>발주</b> {pu.market === "supply" ? "도매매(위탁)" : "도매꾹(사입)"} <a href={pu.url} target="_blank" rel="noreferrer">상품 {pu.domeNo} 열기</a>
        · {pu.optionKey ? `옵션 ${pu.optionLabel ?? "이름 모름"}(${pu.optionKey}) · ` : ""}<b>{pu.qty}개</b> <span class="sub">({pu.qtyNote})</span>
      </p>
      {#if row.receiver}
        {@const rc = row.receiver}
        <p>
          <b>받는 분</b> {rc.name} · {rc.phone || "안심번호 없음"} · ({rc.postCode}) {rc.address}{rc.message ? ` · 메시지: ${rc.message}` : ""}
          <button
            type="button"
            class="copy"
            onclick={() => void navigator.clipboard?.writeText(`${rc.name}\t${rc.phone}\t${rc.postCode}\t${rc.address}\t${rc.message}`)}
          >받는 분 복사</button>
        </p>
        <p class="sub">공급사에는 쿠팡 안심번호를 넘깁니다(실번호를 넘기지 않습니다). 도매매에서 주문한 뒤 송장번호가 뜨면 아래에 등록하십시오.</p>
      {:else}
        <p class="bad">발주서에 수취인 정보가 없습니다 — 쿠팡 Wing 에서 확인하십시오</p>
      {/if}
    </div>
  {:else if row.overseasTask}
    <!-- 해외 매입(CP-28) — 구매대행은 사람이 해외 판매처에서 사서 배대지로 보낸다(자동 구매·결제 없음) · 사입은 국내 재고 출고 -->
    {@const ot = row.overseasTask}
    <div class="buy">
      <p>
        <b>{ot.mode === "overseas_proxy" ? "해외 구매 할 일(구매대행)" : "재고 출고(사입)"}</b>
        {ot.platform} 상품 {ot.itemId}{#if ot.url} <a href={ot.url} target="_blank" rel="noreferrer">판매처 열기</a>{/if}
        · {ot.optionKey ? `옵션 ${ot.optionLabel ?? "이름 모름"}(${ot.optionKey}) · ` : ""}<b>{ot.qty}개</b> <span class="sub">({ot.qtyNote})</span>
      </p>
      {#if ot.urlNote}<p class="bad">{ot.urlNote}</p>{/if}
      {#if ot.mode === "overseas_stock" && stock}
        {#if stock.onHand === null}
          <p class="bad">재고 기록이 없어 지금 수량을 모릅니다 — <a href={stock.href}>사입 재고</a>에서 입고를 먼저 적으십시오</p>
        {:else}
          <p>
            <b>지금 재고</b> <span class="num">{stock.onHand}개</span> → 보낸 뒤 <b class="num" class:short={stock.onHand - ot.qty < 0}>{stock.onHand - ot.qty}개</b>
            <a href={stock.href}>재고 보기</a>
          </p>
          {#if stock.onHand < ot.qty}<p class="bad">재고가 {ot.qty - stock.onHand}개 모자랍니다 — 실제 수량을 확인하고 재고 화면에서 입고·조정을 적으십시오</p>{/if}
        {/if}
      {/if}
      {#if ot.customs}
        {@const cu = ot.customs}
        <p>
          <b>배대지 신청</b> 수취인 {cu.recipientName ?? "없음"} · 통관부호 {cu.pcc ?? (cu.oneTimePccc ? `일회용 ${cu.oneTimePccc}` : "없음")}
          · 통관용 전화 {cu.phone ?? "없음"} · ({cu.postCode ?? "우편번호 없음"}) {cu.address ?? ""}
          <button
            type="button"
            class="copy"
            onclick={() => void navigator.clipboard?.writeText([cu.recipientName ?? "", cu.pcc ?? cu.oneTimePccc ?? "", cu.phone ?? "", cu.postCode ?? "", cu.address ?? ""].join("\t"))}
          >통관 정보 복사</button>
        </p>
      {/if}
      {#each ot.warnings as w (w)}<p class="bad">{w}</p>{/each}
      <p class="sub">{ot.note}</p>
    </div>
  {:else}
    <p class="sub">도매 상품 코드(DOMEGGOOK-…)·해외 매입 코드(OVS-…)가 없는 주문입니다 — 이 앱 밖에서 등록한 상품이면 공급처에 직접 발주하십시오</p>
  {/if}
  {#if row.vendorItemId === null || row.orderId === null}
    <p class="bad">발주서에 옵션ID·주문번호가 없어 송장을 올릴 수 없습니다 — 쿠팡 Wing 에서 처리하십시오</p>
  {:else}
    <div class="form">
      <label><span>택배사</span>
        <select bind:value={courier}>{#each couriers as c (c.code)}<option value={c.code}>{c.name}</option>{/each}</select>
      </label>
      <label><span>송장번호 <span class="sub">{couriers.find((c) => c.code === courier)?.digits ?? ""}</span></span>
        <input inputmode="numeric" bind:value={number} aria-invalid={number !== "" && !check.ok} />
      </label>
      <InlineConfirm
        kind="primary"
        label="등록"
        confirmLabel="송장 등록 확정"
        busyLabel="등록하는 중…"
        disabled={!check.ok}
        message={`${courierName} ${check.ok ? check.value : ""} — 6개월 안에는 같은 번호를 다시 올릴 수 없습니다.`}
        onconfirm={send}
      />
    </div>
    {#if number !== "" && !check.ok}<p class="bad">{check.reason}</p>{/if}
  {/if}
</li>

<style>
  .buy {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .buy p {
    margin: 0;
  }
  .copy {
    margin-left: 6px;
    min-height: 32px;
    padding: 2px 10px;
    border: var(--line);
    border-radius: var(--radius-sm);
    background: transparent;
    font: inherit;
    cursor: pointer;
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 0;
    border-top: var(--line);
  }
  .what {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-1);
    align-items: baseline;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .form {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1);
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-aux);
    color: var(--ink-2);
  }
  select,
  input {
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
  }
  input {
    width: 200px;
    font-variant-numeric: tabular-nums;
  }
  select:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .short {
    color: var(--danger);
  }
</style>
