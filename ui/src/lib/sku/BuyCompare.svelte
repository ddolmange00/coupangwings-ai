<script lang="ts">
  import type { MarketEvidence as MarketEvidenceData } from "$lib/api/contract/market";
  import type { OverseasAltRes, SkuCompareRes } from "$lib/api/contract/skus";
  import type { CallFail } from "$lib/api/client";
  import { crossCheckOverseas, fetchSkuCompare } from "$lib/api/skus";
  import { overseasFromCrosscheck } from "$lib/market/evidence";
  import MarketEvidence from "$lib/market/MarketEvidence.svelte";
  import { won } from "$lib/sourcing/format";
  import Button from "$lib/ui/Button.svelte";

  /**
   * S5 시장 근거 — SKU 상세(#18 market: 저장된 대조로 만든 국내 판매처·판매가 근거)에
   * 매입 방식 비교(#18c: 위탁·사입 두 시장 도매꾹 상세 → 두 칸 + 묶음 원가표, 화면을 열면 조회 2건)와
   * [해외 교차 확인](#20, 유료 검색 · 1일 캐시 — 버튼으로만)을 합쳐 공통 패널(MarketEvidence)로 그린다.
   * 🔴 같은 판매가(판매가 근거가)에 비춘다. 시장가 대조로 근거가 바뀌면 비교를 다시 읽는다.
   */
  let {
    origin,
    no,
    title,
    market,
    onrematch,
    rematching = false,
  }: { origin: string; no: string; title: string; market: MarketEvidenceData; onrematch: () => void; rematching?: boolean } = $props();

  let cmp = $state<SkuCompareRes | CallFail | null>(null);
  // 시장가 대조 뒤(판매가 근거·표가 바뀌면) 판매가·시장 개당가가 바뀌므로 비교를 다시 읽는다
  const compareKey = $derived(`${origin}/${no}/${market.sale.basis}/${market.sale.price ?? "-"}/${market.sellers.length}`);
  $effect(() => {
    const key = compareKey;
    let live = true;
    cmp = null;
    void fetchSkuCompare(origin, no).then((r) => {
      if (live && key === compareKey) cmp = r;
    });
    return () => {
      live = false;
    };
  });

  let alt = $state<OverseasAltRes | CallFail | null>(null);
  let altBusy = $state(false);
  async function cross() {
    altBusy = true;
    alt = await crossCheckOverseas(origin, no, { name: title, salePrice: cmp?.ok ? cmp.salePrice : market.sale.price });
    altBusy = false;
  }

  const evidence = $derived<MarketEvidenceData>({
    ...market,
    supply: cmp?.ok ? cmp.supply : null,
    supplyNote: !cmp ? "위탁·사입 두 시장을 조회하는 중…" : !cmp.ok ? `비교표를 만들지 못했습니다 — ${cmp.reason}` : null,
    overseas: alt?.ok
      ? overseasFromCrosscheck(
          alt.items,
          `검색어 "${alt.query}"${alt.translated ? " (번역)" : ""}${alt.translateNote ? ` · ${alt.translateNote}` : ""}${alt.cached ? " · 오늘 저장분" : ""}${alt.importRatesReady ? "" : " · 관세율표 준비 전 — 관세 반영 대기"}${alt.fxReason ? ` · 환율 실패: ${alt.fxReason}` : ""}`,
        )
      : market.overseas,
  });
</script>

<div class="wrap">
  {#if cmp?.ok}<p class="fine">비교 판매가 {cmp.salePrice !== null ? `${won(cmp.salePrice)} — ${cmp.saleLabel}` : cmp.saleLabel}</p>{/if}
  <MarketEvidence {evidence} {onrematch} {rematching} googleTitle={title}>
    {#snippet overseasAction()}
      <Button kind="secondary" busy={altBusy} busyLabel="해외 검색 중… 10~20초" onclick={() => void cross()}>{alt?.ok ? "해외 다시 확인" : "해외 교차 확인"}</Button>
      <span class="fine">알리익스프레스 · 테무 · 1688 — 이 상품명 기준 [참고]. 원가로 쓰지 않습니다(유료 검색 · 1일 캐시)</span>
      {#if alt && !alt.ok}<p class="bad" role="alert">해외 교차 확인 실패 — {alt.reason}</p>{/if}
    {/snippet}
  </MarketEvidence>
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .bad {
    flex-basis: 100%;
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
</style>
