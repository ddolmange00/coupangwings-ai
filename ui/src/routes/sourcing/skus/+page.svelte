<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { SkuLane, SkuListRow, SkuSort } from "$lib/api/contract/skus";
  import { DRAFT_STATUS_LABEL, SALE_BASIS_WORD, percent, vsMinText, won } from "$lib/sourcing/format";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import VerdictBadge from "$lib/ui/VerdictBadge.svelte";
  import type { PageProps } from "./$types";

  /**
   * S4 후보 SKU — 지금 최소마진을 넘는 SKU 는 무엇이고 개당 얼마 남나(A-5 S4). 카드 0개, 표 1개 + 레인.
   * 마진은 SKU 행에만, 행마다 판매 방식별 최소마진. 초안이 있으면 S8 링크(내용은 다시 그리지 않는다).
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  $effect(() => {
    setPage("소싱", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  // 레인 = 판정(lib/margin.ts judgeSale): 판매가(동일상품·예측) ≥ 최소마진가 추천 · 미만 비추천 · 원가 미확인·판매가 미상 판단 보류
  const LANES: readonly { id: SkuLane; label: string }[] = [
    { id: "pass", label: "추천" },
    { id: "below", label: "비추천" },
    { id: "unpriced", label: "판단 보류" },
  ];
  const href = (lane: SkuLane, sort: SkuSort) => {
    const sp = new URLSearchParams();
    if (lane !== "pass") sp.set("lane", lane);
    if (sort !== "unit") sp.set("sort", sort);
    const s = sp.toString();
    return `${resolve("/sourcing/skus")}${s ? `?${s}` : ""}`;
  };
  const go = (lane: SkuLane, sort: SkuSort) => void goto(href(lane, sort), { keepFocus: true, noScroll: true });
  const open = (r: SkuListRow) => void goto(`${resolve("/")}sourcing/sku/${r.origin}/${encodeURIComponent(r.no)}?keyword=${encodeURIComponent(r.keyword)}`);

  const columns: Column<SkuListRow>[] = [
    { id: "title", header: "상품", value: (r) => r.title, rowHeader: true, core: true, cell: titleCell },
    { id: "keyword", header: "발견 키워드", value: (r) => r.keyword, cell: kwCell, width: "128px" },
    { id: "cost", header: "원가", value: (r) => r.cost, numeric: true, cell: costCell, width: "104px" },
    { id: "sell", header: "판매가(근거)", value: (r) => r.sellPrice, numeric: true, cell: sellCell, width: "132px", missing: (r) => r.saleLabel },
    { id: "unit", header: "개당 마진", value: (r) => r.marginUnit, numeric: true, core: true, cell: unitCell, width: "104px", missing: () => "판매가 근거가 없어 계산하지 않았습니다" },
    { id: "rate", header: "마진율", value: (r) => r.marginRate, numeric: true, cell: rateCell, width: "84px", missing: () => "모름" },
    { id: "vsmin", header: "최소마진 대비", value: (r) => r.vsMin, numeric: true, cell: vsCell, width: "124px", missing: () => "모름" },
    { id: "comp", header: "경쟁", value: (r) => r.competition, width: "96px", missing: () => "경쟁 신호 없음" },
    { id: "draft", header: "초안", value: (r) => (r.draft ? DRAFT_STATUS_LABEL[r.draft.status] : null), cell: draftCell, width: "112px", missing: () => "초안 없음" },
    { id: "verdict", header: "판정", value: (r) => r.judge.judgement, core: true, cell: verdictCell, width: "104px" },
    { id: "register", header: "등록", value: () => "등록 준비", cell: registerCell, width: "96px" },
  ];
</script>

{#snippet titleCell(r: SkuListRow)}
  <span class="tt"><span class="name" title={r.title}>{r.title}</span><span class="sub">{r.buyVia} · {r.origin} {r.no} · {r.route ?? "경로 없음(판매가 근거 없음)"}</span></span>
{/snippet}
{#snippet kwCell(r: SkuListRow)}
  <span>{#if r.starred}<span title="★ 확정 키워드">★ </span>{/if}{r.keyword}</span>
{/snippet}
{#snippet costCell(r: SkuListRow)}
  <span class="two" title={r.costNote ?? "도매꾹 상세 공급가(최소 주문 수량)"}><span class="num">{won(r.cost)}</span><span class="sub" class:warn={!r.costConfirmed}>{r.costConfirmed ? `배송 ${won(r.shipBorne)}` : "원가 미확인"}</span></span>
{/snippet}
{#snippet sellCell(r: SkuListRow)}
  <span class="two" title={r.saleLabel}><span class="num">{won(r.sellPrice)}</span><span class="sub">{SALE_BASIS_WORD[r.judge.basis]}{r.judge.basis === "same" && r.similarity !== null ? ` · ${r.similarity.toFixed(2)}` : r.judge.sampleN !== null ? ` · 표본 ${r.judge.sampleN}` : ""}</span></span>
{/snippet}
{#snippet unitCell(r: SkuListRow)}
  <span class="num" class:below={r.lane === "below"}>{won(r.marginUnit)}</span>
{/snippet}
{#snippet rateCell(r: SkuListRow)}
  <span class="num" class:below={r.lane === "below"}>{percent(r.marginRate, 1)}</span>
{/snippet}
{#snippet vsCell(r: SkuListRow)}
  {@const v = vsMinText(r.vsMin)}
  <span class="num" class:below={v?.below} title="최소마진 {Math.round(r.minMarginRate * 100)}%({r.buyVia})">{v ? v.text : "—"}</span>
{/snippet}
{#snippet draftCell(r: SkuListRow)}
  {#if r.draft}<a href="{resolve('/review')}/{encodeURIComponent(r.draft.id)}" onclick={(e) => e.stopPropagation()}>{DRAFT_STATUS_LABEL[r.draft.status]}</a>{:else}<span class="none">—</span>{/if}
{/snippet}
{#snippet verdictCell(r: SkuListRow)}
  <span class="two" title={r.verdictReason}><VerdictBadge verdict={r.verdict} /><span class="sub" class:below={r.judge.judgement === "비추천"}>{r.judge.judgement}</span></span>
{/snippet}
{#snippet registerCell(r: SkuListRow)}
  <!-- 판정과 무관하게 있다 — 비추천·보류는 초안 만들기 화면이 경고로 보인다(대표님 2026-09-24). 법무로 막히면 서버가 주소를 비우고 사유를 싣는다 -->
  {#if r.registerHref}
    <a class="lnk" href="{resolve('/')}{r.registerHref.slice(1)}" title={r.judge.judgement === "추천" ? "초안 만들기" : `${r.judge.judgement} — ${r.judge.reason}`} onclick={(e) => e.stopPropagation()}>등록 준비</a>
  {:else}
    <span class="blocked" title={r.registerDisabledReason ?? "서버가 등록 준비 주소도 사유도 주지 않았습니다"}>{r.registerDisabledReason ?? "서버가 등록 준비 주소도 사유도 주지 않았습니다"}</span>
  {/if}
{/snippet}

<div class="skus">
  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="후보 SKU 를 읽지 못했습니다" reason={data.res.reason} onretry={() => void invalidate("app:skus")} />
  {:else if ok}
    <div class="bar">
      <div class="lanes" role="group" aria-label="레인">
        {#each LANES as l (l.id)}<FilterChip label={l.label} count={ok.counts[l.id]} on={data.lane === l.id} onchange={() => go(l.id, data.sort)} />{/each}
      </div>
      <div class="seg" role="group" aria-label="정렬">
        <button type="button" aria-pressed={data.sort === "unit"} class:on={data.sort === "unit"} onclick={() => go(data.lane, "unit")}>개당 공헌이익</button>
        <button type="button" aria-pressed={data.sort === "rate"} class:on={data.sort === "rate"} onclick={() => go(data.lane, "rate")}>마진율</button>
      </div>
    </div>
    <p class="summary">
      대조된 SKU(동일상품·판매가 예측) <b class="num">{ok.matchedTotal.toLocaleString("ko-KR")}</b>개 · 추천 {ok.counts.pass} · 비추천 {ok.counts.below} · 판단 보류 {ok.counts.unpriced}{ok.latestDate ? ` · 최근 대조 ${ok.latestDate}` : ""}
      {#if ok.excluded.outOfFocus || ok.excluded.legal}<span class="sub"> · 제외: 카테고리 밖 {ok.excluded.outOfFocus} · 인증·판매금지 키워드 {ok.excluded.legal}</span>{/if}
    </p>
    {#if ok.reason}<p class="warnline"><Icon name="alert" size={16} />{ok.reason}</p>{/if}
    <DataTable rows={ok.rows} {columns} key={(r) => r.id} label="후보 SKU · {LANES.find((l) => l.id === data.lane)?.label}" onopen={open} minWidth="1240px">
      {#snippet empty()}
        {#if ok.matchedTotal === 0}
          <EmptyState kind="first-use" title="대조된 SKU 가 아직 없습니다" body="키워드 상세에서 [상품단위 대조]를 돌리면 같은 상품(동일상품)·같은 종류(판매가 예측)로 대조된 SKU 가 여기에 쌓입니다.">
            {#snippet action()}<a class="lnk" href={resolve("/sourcing")}>소싱 탐색으로</a>{/snippet}
          </EmptyState>
        {:else if data.lane === "pass"}
          <EmptyState kind="first-use" title="추천 SKU 가 없습니다" body="비추천 {ok.counts.below}건 · 판단 보류 {ok.counts.unpriced}건 — 원가가 도매꾹 상세로 확인되지 않은 SKU 는 판단 보류입니다(다음 상품 대조 때 확정)." />
        {:else}
          <EmptyState kind="first-use" title="이 레인에 SKU 가 없습니다" />
        {/if}
      {/snippet}
    </DataTable>
    <p class="sub">원가 = 도매꾹 상세 공급가(해당 시장·최소 주문 수량). 판매가 = 동일상품가 → 없으면 같은 종류 상품군 중앙값(판매가 예측). 판매가 ≥ 최소마진가면 추천 · 미만 비추천 · 원가 미확인·판매가 미상은 판단 보류. 최소마진 위탁 10% · 사입 15%. 판정과 무관하게 [등록 준비]를 누를 수 있습니다(법무 차단 품목만 막힘).</p>
  {/if}
</div>

<style>
  .skus {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .bar,
  .lanes {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .bar {
    justify-content: space-between;
  }
  .seg {
    display: inline-flex;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }
  .seg button {
    height: 32px;
    padding: 0 12px;
    border: 0;
    border-left: var(--line);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .seg button:first-child {
    border-left: 0;
  }
  .seg button:hover {
    background: var(--hover);
    font-weight: 700;
  }
  /* 역할 "켜진 조건": 고른 정렬 = 검정 채움 */
  .seg button.on {
    background: var(--ink);
    color: #fff;
    font-weight: 700;
  }
  .seg button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .summary {
    margin: 0;
    font-size: 13px;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  p.sub {
    margin: 0;
  }
  .warnline {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .tt,
  .two {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .two {
    align-items: flex-end;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .below {
    color: var(--danger);
    font-weight: 600;
  }
  .none {
    color: var(--ink-3);
  }
  .sub.warn {
    color: var(--warn);
  }
  .lnk {
    font-size: 14px;
  }
  .blocked {
    color: var(--danger);
    font-size: var(--fs-aux);
  }
</style>
