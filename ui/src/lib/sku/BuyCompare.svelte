<script lang="ts">
  import type { OverseasAltRes, SkuCompareRes } from "$lib/api/contract/skus";
  import type { CallFail } from "$lib/api/client";
  import { crossCheckOverseas, fetchSkuCompare } from "$lib/api/skus";
  import { percent, won } from "$lib/sourcing/format";
  import Button from "$lib/ui/Button.svelte";

  /**
   * S5 매입 방식 비교표 — 위탁(도매매) · 사입(도매꾹: MOQ·초기금·계단가) · 해외(현지가·환산·관세 반영 원가·배송 미표기).
   * 위탁·사입은 같은 상품번호를 두 시장에서(화면을 열면 도매꾹 조회 2건), 해외는 [해외 교차 확인](#20, 유료 검색 · 1일 캐시)으로만.
   * 🔴 같은 판매가에 비춘다. 지금 보는 SKU 행 = E-1 선택(검은 테두리). 판정은 상태 색.
   */
  let { origin, no, title, salePrice }: { origin: string; no: string; title: string; salePrice: number | null } = $props();

  let cmp = $state<SkuCompareRes | CallFail | null>(null);
  $effect(() => {
    let live = true;
    cmp = null;
    void fetchSkuCompare(origin, no).then((r) => {
      if (live) cmp = r;
    });
    return () => {
      live = false;
    };
  });

  let alt = $state<OverseasAltRes | CallFail | null>(null);
  let altBusy = $state(false);
  async function cross() {
    altBusy = true;
    alt = await crossCheckOverseas(origin, no, { name: title, salePrice: cmp?.ok ? cmp.salePrice : salePrice });
    altBusy = false;
  }
  const passText = (p: boolean | null) => (p === null ? "판매가 모름" : p ? "최소마진 이상" : "최소마진 미달");
</script>

<section class="block" aria-labelledby="cmp-title">
  <h3 id="cmp-title">매입 방식 비교 <span class="sub">같은 판매가 기준</span></h3>
  {#if !cmp}
    <p class="fine" aria-busy="true">위탁·사입 두 시장을 조회하는 중…</p>
  {:else if !cmp.ok}
    <p class="bad" role="alert">비교표를 만들지 못했습니다 — {cmp.reason}</p>
  {:else}
    <p class="fine">{cmp.salePrice !== null ? `판매가 ${won(cmp.salePrice)} — ${cmp.saleLabel}` : cmp.saleLabel}</p>
    <div class="scroll">
      <table>
        <thead>
          <tr><th class="l">방식</th><th>매입가</th><th>MOQ · 초기 발주금</th><th>배송</th><th>손익분기</th><th>개당 마진</th><th>마진율</th><th class="l">판정</th></tr>
        </thead>
        <tbody>
          {#each cmp.rows as r (r.origin)}
            <tr class:cur={r.current}>
              <td class="l"><b>{r.via}</b> <span class="sub">{r.origin === "dome" ? "도매꾹" : "도매매"}{r.current ? " · 지금 보는 것" : ""}</span></td>
              {#if !r.available}
                <td class="l none" colspan="7">{r.reason}</td>
              {:else}
                <td class="num">{won(r.cost)}{#if r.tiers.length > 1}<br /><span class="sub">{r.tiers.map((t) => `${t.qty}개↑ ${won(t.price)}`).join(" · ")}</span>{/if}</td>
                <td class="num">{r.moq === null ? "없음(주문마다 발주)" : `${r.moq}개 · ${won(r.initialCapital)}`}</td>
                <td class="num">{won(r.shippingFee)} <span class="sub">{r.shippingBearer === "P" ? "선불" : "착불"}</span></td>
                <td class="num">{won(r.breakEven)}</td>
                <td class="num">{won(r.marginUnit)}</td>
                <td class="num">{percent(r.marginRate, 1)} <span class="sub">/ 최소 {Math.round(r.minMarginRate * 100)}%</span></td>
                <td class="l"><span class="st" class:ok={r.pass === true} class:no={r.pass === false}>{passText(r.pass)}</span>{#if r.reason}<br /><span class="sub bad">{r.reason}</span>{/if}</td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <div class="row">
    <Button kind="secondary" busy={altBusy} busyLabel="해외 검색 중… 10~20초" onclick={() => void cross()}>{alt?.ok ? "해외 다시 확인" : "해외 교차 확인"}</Button>
    <span class="fine">알리익스프레스 · 테무 · 1688 — 이 상품명 기준 [참고]. 원가로 쓰지 않습니다(유료 검색 · 1일 캐시)</span>
  </div>
  {#if alt && !alt.ok}
    <p class="bad" role="alert">해외 교차 확인 실패 — {alt.reason}</p>
  {:else if alt?.ok}
    <p class="fine">검색어 "{alt.query}"{alt.translated ? " (번역)" : ""}{alt.translateNote ? ` · ${alt.translateNote}` : ""}{alt.cached ? " · 오늘 저장분" : ""} · 해외 최소마진 {Math.round(alt.minMarginRate * 100)}%{alt.importRatesReady ? "" : " · 관세율표 준비 전 — 관세 반영 대기"}{alt.fxReason ? ` · 환율 실패: ${alt.fxReason}` : ""}</p>
    {#if alt.items.length === 0}
      <p class="fine">해외 후보가 없습니다.</p>
    {:else}
      <div class="scroll">
        <table>
          <thead><tr><th class="l">해외</th><th>현지가</th><th>환산</th><th>수입원가</th><th>개당 마진</th><th>마진율</th><th class="l">판정</th></tr></thead>
          <tbody>
            {#each alt.items as a, i (i)}
              <tr>
                <td class="l name"><span class="site">{a.site}</span> {#if a.url}<a href={a.url} target="_blank" rel="noopener noreferrer">{a.name}</a>{:else}{a.name}{/if}{#if a.moq}<br /><span class="sub">MOQ {a.moq}</span>{/if}</td>
                <td class="num">{a.priceValue === null ? "—" : `${a.currency ?? ""} ${a.priceValue.toLocaleString("ko-KR")}`}</td>
                <td class="num">{won(a.krw)}</td>
                <td class="num">{won(a.landedKrw)}{#if a.dutyLabel}<br /><span class="sub">{a.dutyLabel}</span>{/if}{#if a.landedReason}<br /><span class="sub">{a.landedReason}</span>{/if}</td>
                <td class="num">{won(a.marginUnit)}</td>
                <td class="num">{percent(a.marginRate, 1)}</td>
                <td class="l"><span class="st" class:ok={a.pass === true} class:no={a.pass === false}>{passText(a.pass)}</span>{#if a.shippingMissing}<br /><span class="sub">국제배송 미표기 — 원가는 하한</span>{/if}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</section>

<style>
  .block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .scroll {
    overflow-x: auto;
  }
  table {
    width: 100%;
    min-width: 760px;
    border-collapse: collapse;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    padding: 8px 10px;
    text-align: right;
    vertical-align: top;
  }
  th {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
    white-space: nowrap;
  }
  tbody tr {
    border-top: var(--line);
  }
  tbody tr:hover {
    background: var(--hover);
  }
  /* E-1 선택 = 지금 보는 SKU */
  tr.cur td {
    border-top: 2px solid var(--select-line);
    border-bottom: 2px solid var(--select-line);
  }
  tr.cur td:first-child {
    border-left: 2px solid var(--select-line);
  }
  tr.cur td:last-child {
    border-right: 2px solid var(--select-line);
  }
  .l {
    text-align: left;
  }
  .none {
    color: var(--ink-3);
  }
  .name {
    max-width: 280px;
  }
  .site {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 600;
    white-space: nowrap;
  }
  .st.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .st.no {
    background: var(--danger-tint);
    color: var(--danger);
  }
</style>
