<script lang="ts">
  import { resolve } from "$app/paths";
  import type { OverseasDraftSource } from "$lib/api/contract/overseas";
  import { SOURCING_MODE_LABEL } from "$lib/api/contract/overseas";
  import { won } from "$lib/sourcing/format";

  /**
   * 검수 화면의 해외 매입 칸(CP-28) — 초안에 굳힌 해외 매입 원문(overseas_json) 그대로(읽기 전용).
   * 방식 · 매입처 · 운영자 국내 동일상품(판매가 근거) · 원가 분해(확인·가정·미확인) · 법무 경로 · 구매대행 고지.
   * 🔴 입력을 고치려면 SKU 화면(해외)에서 [초안 만들기]를 다시 누른다 — 같은 초안을 새 입력으로 다시 만든다(승인됨이면 다시 열기 먼저).
   */
  let { o, keyword }: { o: OverseasDraftSource; keyword: string } = $props();
  const proxy = $derived(o.mode === "overseas_proxy");
  const TAG_CLASS = { 확인: "t-ok", 가정: "t-warn", 미확인: "t-bad" } as const;
  const STEP_WORD = { allowed: "통과", notice: "고지", gate: "확인", blocked: "막힘" } as const;
  const skuHref = $derived(`${resolve("/sourcing")}/sku/${encodeURIComponent(o.platform)}/${encodeURIComponent(o.itemId)}?keyword=${encodeURIComponent(keyword)}`);
</script>

<section class="ovs" aria-labelledby="ovs-title">
  <h3 id="ovs-title"><span class="chip" class:proxy>{SOURCING_MODE_LABEL[o.mode]}</span> 해외 매입 <span class="sub">초안 {o.collectedAt.slice(0, 10)} 기준 · 환율 1 {o.currency} = {o.fx.rate.toLocaleString("ko-KR")}원({o.fx.asOf ?? "시점 미상"})</span></h3>
  <dl class="facts">
    <div><dt>매입처</dt><dd>{o.platformLabel} {o.itemId} · {o.currency} {o.unitPrice.toLocaleString("ko-KR")}{o.moq ? ` · MOQ ${o.moq}` : ""}{#if o.url} · <a href={o.url} target="_blank" rel="noopener noreferrer">원문</a>{/if}</dd></div>
    <div><dt>국내 동일상품</dt><dd><a href={o.same.url} target="_blank" rel="noopener noreferrer">{o.same.title ?? o.same.url}</a> · {won(o.same.price)} · 리뷰 {o.same.reviewCount ?? "모름"}{o.same.shippingFee != null ? ` · 배송비 ${won(o.same.shippingFee)}` : ""}</dd></div>
    <div><dt>{proxy ? "주문 1건 원가" : "개당 원가"}</dt><dd class="num">{won(o.cost.perSaleKrw)}{o.cost.shipBorneKrw ? ` + 국내 출고 택배 ${won(o.cost.shipBorneKrw)}` : ""}{o.cost.shippingMissing ? " — 미입력 항목이 있어 하한" : ""}</dd></div>
    <div><dt>출고 소요일</dt><dd>{o.inputs.outboundDays}일 <span class="sub">(가정 — 쿠팡 상한 미확인)</span></dd></div>
    {#if proxy}
      <div><dt>주문 1건</dt><dd>{o.inputs.unitsPerOrder}개 · 한도 초과 세금 {o.inputs.taxBearer === "seller" ? "판매자 부담" : "구매자 납부"} · 배송대행업체 {o.inputs.forwarderName ?? "이름 없음"}</dd></div>
      {#if o.cost.deMinimis}<div><dt>소액면세</dt><dd>{o.cost.deMinimis.status === "exempt" ? "면제" : o.cost.deMinimis.status === "taxable" ? "과세" : "판정 불가"} · 한도 USD {o.cost.deMinimis.limitUsd}{o.cost.deMinimis.maxUnitsWithinLimit !== null ? ` · 한 주문 ${o.cost.deMinimis.maxUnitsWithinLimit}개까지` : ""}</dd></div>{/if}
    {:else}
      <div><dt>입고 수량</dt><dd class:bad={!(o.inputs.stockQty && o.inputs.stockQty > 0)}>{o.inputs.stockQty ?? 0}개{!(o.inputs.stockQty && o.inputs.stockQty > 0) ? " — 입고 전에는 등록되지 않습니다" : ""}</dd></div>
      {#if o.cost.lot}<div><dt>로트 · 운전자본</dt><dd class="num">{o.cost.lot.qty.toLocaleString("ko-KR")}개 · {won(o.cost.lot.workingCapitalKrw)}</dd></div>{/if}
    {/if}
  </dl>
  <details>
    <summary>원가 분해 {o.cost.lines.length}줄</summary>
    <table class="lines">
      <tbody>
        {#each o.cost.lines as l (l.key)}
          <tr class:ref={!l.inCost}><td>{l.label}<span class="sub">&nbsp;— {l.note}</span></td><td class="num">{l.amountKrw ? won(l.amountKrw) : ""}</td><td><span class="tag {TAG_CLASS[l.tag]}">{l.tag}</span></td></tr>
        {/each}
      </tbody>
    </table>
  </details>
  {#if o.legal.steps.length}
    <ul class="steps">
      {#each o.legal.steps as st, i (i)}<li class="s-{st.status}"><b>{STEP_WORD[st.status]}</b> {st.text}</li>{/each}
    </ul>
  {/if}
  {#if proxy && o.legal.notice?.length}
    <p class="fine">상세페이지 KC 고지(전안법 §36): {o.legal.notice.join(" ")}</p>
  {/if}
  <p class="fine">{proxy ? "상세페이지에 구매대행 안내·개인통관고유부호·관부가세·배송대행업체 위탁 고지가 실립니다(미리보기 참조)." : "상세페이지에 수입 상품 안내가 실리고 위탁판매 고지는 빠집니다."} 입력을 고치려면 <a href={skuHref}>SKU 화면(해외)</a>에서 초안을 다시 만드십시오.</p>
</section>

<style>
  .ovs {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .chip {
    margin-right: 4px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .chip.proxy {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .sub,
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .fine {
    margin: 0;
  }
  .facts {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    font-size: 13px;
  }
  .facts div {
    display: flex;
    gap: 6px;
  }
  dt {
    color: var(--ink-3);
    min-width: 96px;
  }
  dd {
    margin: 0;
    min-width: 0;
  }
  .bad {
    color: var(--danger);
    font-weight: 600;
  }
  summary {
    cursor: pointer;
    min-height: 32px;
    align-content: center;
    font-size: 13px;
    font-weight: 600;
  }
  .lines {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .lines td {
    padding: 4px;
    border-top: var(--line);
    vertical-align: top;
  }
  .lines td.num {
    text-align: right;
    white-space: nowrap;
  }
  .lines tr.ref td {
    color: var(--ink-3);
  }
  .tag {
    padding: 0 4px;
    border-radius: var(--radius-sm);
    font-weight: 700;
    white-space: nowrap;
  }
  .t-ok {
    color: var(--ok);
  }
  .t-warn {
    color: var(--warn);
    background: var(--warn-tint);
  }
  .t-bad {
    color: var(--danger);
    background: var(--danger-tint);
  }
  .steps {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .steps li {
    padding: 4px 0;
    border-top: var(--line);
  }
  .steps .s-blocked b {
    color: var(--danger);
  }
  .steps .s-gate b,
  .steps .s-notice b {
    color: var(--warn);
  }
  .steps .s-allowed b {
    color: var(--ok);
  }
</style>
