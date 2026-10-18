<script lang="ts">
  import type { CallCenterRow, CancelRow, ExchangeRow } from "../api/contract/orders";
  import { actOnCallCenter, actOnCancel, actOnExchange } from "../api/orders";
  import { formatAsOf } from "../shell/time";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { checkInvoice } from "./labels";
  import PickupInvoice from "./PickupInvoice.svelte";

  /**
   * 2026-10-18 가산 큐 한 줄 — 고객 취소 요청 · 교환 · 쿠팡 고객센터 문의.
   * 🔴 전부 쿠팡 쓰기 — InlineConfirm 2단 확인을 지난 클릭만. 실패하면 쿠팡 사유 원문을 그 자리에 둔다.
   */
  type Props =
    | { kind: "cancel"; row: CancelRow; couriers: { code: string; name: string; digits: string }[]; ondone: (text: string) => Promise<void> }
    | { kind: "exchange"; row: ExchangeRow; couriers: { code: string; name: string; digits: string }[]; ondone: (text: string) => Promise<void> }
    | { kind: "callcenter"; row: CallCenterRow; ondone: (text: string) => Promise<void> };
  let props: Props = $props();

  // 취소 요청 — 이미출고에 쓸 택배사·송장
  let courier = $state("");
  let invoice = $state("");
  $effect(() => {
    if (props.kind === "cancel" && !courier) courier = props.couriers[0]?.code ?? "";
  });
  const inv = $derived(checkInvoice(invoice));

  // 고객센터 답변
  let text = $state("");
  const len = $derived(text.trim().length);
</script>

{#if props.kind === "cancel"}
  {@const r = props.row}
  <li class="row">
    <div class="what">
      <b>{r.items || "취소 상품"}</b>
      <span class="st">{r.statusLabel}</span>
      <span class="sub">접수 {r.receiptId ?? "—"} · 주문 {r.orderId ?? "—"} · {r.reason ?? "사유 —"}{r.requester ? ` · ${r.requester}` : ""}{r.createdAt ? ` · ${formatAsOf(r.createdAt).text}` : ""}{r.releaseStopStatus ? ` · 출고중지 처리: ${r.releaseStopStatus}` : ""}</span>
    </div>
    {#if r.receiptId !== null && r.next === "decide"}
      {@const id = r.receiptId}
      <p class="lead">고객이 취소했습니다. 도매처에 아직 발주하지 않았거나 발주를 막았으면 <b>출고중지</b>, 이미 보냈으면 <b>이미출고</b>(송장)로 답합니다.</p>
      <div class="acts">
        <InlineConfirm
          kind="primary"
          label="출고중지 완료"
          confirmLabel="출고중지 확정"
          busyLabel="처리 중…"
          message={`${r.count}개를 출고중지로 처리합니다. 도매처 발주를 먼저 취소했는지 확인하십시오 — 출고중지 뒤 상품이 배송되면 왕복 반품 배송비는 판매자 부담입니다.`}
          onconfirm={async () => {
            const res = await actOnCancel(id, { action: "stop", cancelCount: r.count });
            if (!res.ok) return res.reason;
            await props.ondone(`접수 ${id} — ${res.done}`);
            return null;
          }}
        />
      </div>
      <div class="ship">
        <label><span>택배사</span><select bind:value={courier}>{#each props.couriers as c (c.code)}<option value={c.code}>{c.name}</option>{/each}</select></label>
        <label><span>송장번호</span><input inputmode="numeric" bind:value={invoice} placeholder="이미 보낸 송장" /></label>
        <InlineConfirm
          label="이미출고"
          confirmLabel="이미출고 확정"
          busyLabel="처리 중…"
          disabled={!inv.ok || !courier}
          message="이미 보냈다고 답합니다. 고객이 받은 뒤 반품으로 이어집니다."
          onconfirm={async () => {
            if (!inv.ok) return inv.reason;
            const res = await actOnCancel(id, { action: "shipped", deliveryCompanyCode: courier, invoiceNumber: inv.value });
            if (!res.ok) return res.reason;
            await props.ondone(`접수 ${id} — ${res.done}`);
            return null;
          }}
        />
      </div>
      {#if invoice && !inv.ok}<p class="bad">{inv.reason}</p>{/if}
    {:else}
      <p class="sub">여기서 할 일이 없습니다 — 쿠팡이 처리했거나 처리 대기입니다</p>
    {/if}
  </li>
{:else if props.kind === "exchange"}
  {@const r = props.row}
  <li class="row">
    <div class="what">
      <b>{r.items || "교환 상품"}</b>
      <span class="st">{r.statusLabel}</span>
      <span class="sub">교환 {r.exchangeId} · 주문 {r.orderId ?? "—"} · {r.reason ?? "사유 —"}{r.collectLabel ? ` · 회수: ${r.collectLabel}` : ""}{r.createdAt ? ` · ${formatAsOf(r.createdAt).text}` : ""}</span>
    </div>
    <div class="acts">
      {#if r.canConfirm}
        <InlineConfirm
          kind="primary"
          label="회수 상품 입고 확인"
          confirmLabel="입고 확인 확정"
          busyLabel="처리 중…"
          message="회수 상품이 실제로 들어왔습니까? 입고 확인 뒤 교환 상품 송장은 쿠팡 Wing 에서 올립니다(10분 뒤부터)."
          onconfirm={async () => {
            const res = await actOnExchange(r.exchangeId, { action: "confirm" });
            if (!res.ok) return res.reason;
            await props.ondone(`교환 ${r.exchangeId} — ${res.done}`);
            return null;
          }}
        />
      {/if}
      {#if r.canReject}
        <InlineConfirm
          label="거부 — 품절"
          confirmLabel="거부 확정"
          busyLabel="처리 중…"
          message="교환할 상품이 품절이라 교환을 거부합니다. 고객에게 알림이 갑니다."
          onconfirm={async () => {
            const res = await actOnExchange(r.exchangeId, { action: "reject", code: "SOLDOUT" });
            if (!res.ok) return res.reason;
            await props.ondone(`교환 ${r.exchangeId} — ${res.done}`);
            return null;
          }}
        />
        <InlineConfirm
          label="거부 — 고객 철회"
          confirmLabel="거부 확정"
          busyLabel="처리 중…"
          message="고객이 교환을 거두었다고 거부합니다."
          onconfirm={async () => {
            const res = await actOnExchange(r.exchangeId, { action: "reject", code: "WITHDRAW" });
            if (!res.ok) return res.reason;
            await props.ondone(`교환 ${r.exchangeId} — ${res.done}`);
            return null;
          }}
        />
      {/if}
      {#if !r.canConfirm && !r.canReject && !r.canPickup}<span class="sub">지금 여기서 할 일이 없습니다 — 회수 진행 중이거나 쿠팡 Wing 에서 처리할 단계입니다</span>{/if}
    </div>
    {#if r.canPickup}<PickupInvoice type="EXCHANGE" id={r.exchangeId} couriers={props.couriers} ondone={props.ondone} />{/if}
  </li>
{:else}
  {@const r = props.row}
  <li class="row">
    <div class="what">
      <b>{r.itemName || "(상품명 없음)"}</b>
      <span class="st">{r.kind === "answer" ? "답변 필요" : "미확인"}</span>
      <span class="sub">문의 {r.inquiryId} · 주문 {r.orderId ?? "—"}{r.inquiryAt ? ` · ${formatAsOf(r.inquiryAt).text}` : ""} · 24시간이 지나면 쿠팡이 자동 답변합니다</span>
    </div>
    <blockquote>{r.content}</blockquote>
    {#if r.ask}<p class="sub">상담원 요청: {r.ask}</p>{/if}
    {#if r.kind === "answer"}
      <label class="reply">
        <span>답변 <span class="sub">{len.toLocaleString("ko-KR")} / 1,000자</span></span>
        <textarea rows="4" bind:value={text} maxlength={1100}></textarea>
      </label>
      <InlineConfirm
        kind="primary"
        label="쿠팡에 답변 전송"
        confirmLabel="전송 확정"
        busyLabel="보내는 중…"
        disabled={len < 2 || len > 1000}
        message="이 문장을 쿠팡 고객센터 문의 답변으로 보냅니다. 한 번 보내면 되돌릴 수 없습니다."
        onconfirm={async () => {
          const res = await actOnCallCenter(r.inquiryId, { action: "reply", content: text.trim() });
          if (!res.ok) return res.reason;
          await props.ondone(`고객센터 문의 ${r.inquiryId} — ${res.done}`);
          return null;
        }}
      />
    {:else}
      <InlineConfirm
        label="확인"
        confirmLabel="확인 확정"
        busyLabel="처리 중…"
        message="쿠팡 상담원이 넘긴 문의를 확인했다고 알립니다."
        onconfirm={async () => {
          const res = await actOnCallCenter(r.inquiryId, { action: "confirm" });
          if (!res.ok) return res.reason;
          await props.ondone(`고객센터 문의 ${r.inquiryId} — ${res.done}`);
          return null;
        }}
      />
    {/if}
  </li>
{/if}

<style>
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
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .lead {
    margin: 0;
    font-size: var(--fs-table);
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .acts,
  .ship {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1);
  }
  .ship label,
  .reply {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
    font-weight: 600;
  }
  select,
  input,
  textarea {
    padding: 6px 8px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--fs-table);
    font-weight: 400;
  }
  textarea {
    width: 100%;
    line-height: 1.5;
    resize: vertical;
  }
  select:focus-visible,
  input:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  blockquote {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    box-shadow: inset 0 0 0 1px var(--rule);
    white-space: pre-wrap;
    font-size: var(--fs-table);
  }
</style>
