<script module lang="ts">
  /** 화면 자동 점검은 앱(SPA) 한 번 켤 때 한 번만 — 내 상품을 오갈 때마다 쿠팡을 다시 읽지 않는다 */
  const autoChecks = { tried: false };
</script>

<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { ProductFilter, ProductModeTab, ProductRow } from "$lib/api/contract/products";
  import { runChecks, watchCheck } from "$lib/api/products";
  import { invalidateCache } from "$lib/api/today";
  import { CHIP, FILTERS, MODE_TABS, PRICE_ACTION, modeTabsShown, modeText, registrationText } from "$lib/products/labels";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { slashFocus } from "$lib/ui/keys";
  import { MediaQuery } from "svelte/reactivity";
  import type { PageProps } from "./$types";

  /**
   * S9 내 상품 — 쿠팡에 올린 상품 중 지금 손봐야 할 것(A-5 S9). 표 1개 + 열·필터(노출제한 · 공급사 경보 · 손익분기 미달).
   * 같은 상품은 한 번만. 앱으로 등록한 상품은 등록 경로·등록자. 행 → S10.
   * 2026-10-10: 방식 탭(전체 · 국내 위탁 · 해외 구매대행 · 해외 사입 · 방식 모름 — 주소 ?mode=, 탭 건수는 모든 상품 기준).
   * 필터 칩 건수는 고른 방식 안에서. 좁은 화면(<768px)은 넓은 표 대신 상품 카드 목록.
   * 2026-10-11 판매 중 상품 관리: 상태 열 = 등록 상태 칩(임시저장·승인 대기·승인완료·반려·노출제한), 가격 점검 열 = 저장된 마지막 점검의 조정 제안.
   * [상태·가격 점검](#41b)은 이 앱 등록 상품을 쿠팡에서 다시 읽는다. 점검이 6시간 넘게 묵었거나 점검 전 상품이 있으면 화면을 열 때 한 번 캐시로 점검한다.
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("내 상품", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const narrow = new MediaQuery("max-width: 767.98px");
  const tabs = $derived(modeTabsShown(ok?.modeCounts ?? null, data.mode));
  const modeLabel = $derived(MODE_TABS.find((t) => t.id === data.mode)?.label ?? "전체");

  const href = (filter: ProductFilter, q: string | null, mode: ProductModeTab = data.mode) => {
    const sp = new URLSearchParams();
    if (mode !== "all") sp.set("mode", mode);
    if (filter !== "all") sp.set("filter", filter);
    if (q) sp.set("q", q);
    const s = sp.toString();
    return `${resolve("/products")}${s ? `?${s}` : ""}`;
  };
  const go = (filter: ProductFilter, q: string | null, mode: ProductModeTab = data.mode) =>
    void goto(href(filter, q, mode), { keepFocus: true, noScroll: true });
  const detailHref = (r: ProductRow) => `${resolve("/products")}/${r.sellerProductId}`;

  let searchText = $state("");
  $effect(() => {
    searchText = data.q ?? "";
  });

  let busy = $state<"refresh" | "watch" | "check" | null>(null);
  let msg = $state<{ bad: boolean; text: string } | null>(null);
  async function refresh() {
    busy = "refresh";
    msg = null;
    const r = await invalidateCache("products");
    if (!r.ok) msg = { bad: true, text: `캐시를 비우지 못했습니다 — ${r.reason}` };
    await invalidate("app:products");
    busy = null;
  }
  /** 최근 등록 50개의 가장 오래된 마지막 점검(점검 전이 있으면 null) — 서버(#37 checksDue·lastCheckAt)가 정한다 */
  const lastCheck = $derived(ok?.lastCheckAt ?? null);
  $effect(() => {
    if (autoChecks.tried || !ok || ok.vendorMissing || !ok.checksDue || busy !== null) return;
    autoChecks.tried = true;
    void inspect(false);
  });
  /** 등록 상태·가격 점검 — fresh=true 는 사람이 눌렀다(캐시를 비우고 새로 읽는다) */
  async function inspect(fresh: boolean) {
    busy = "check";
    if (fresh) msg = null;
    const r = await runChecks(fresh);
    if (!r.ok) msg = { bad: true, text: `상태·가격 점검 실패 — ${r.reason}` };
    else {
      const notes = [r.truncated, ...r.errors, ...r.issues.filter((x) => x.includes("저장"))].filter((x): x is string => Boolean(x));
      const needs = r.rows.filter((x) => x.price.needs).length;
      const rejected = r.rows.filter((x) => x.chip === "rejected").length;
      if (fresh || notes.length) msg = { bad: notes.length > 0, text: `등록 상품 ${r.rows.length}개 점검 — 반려 ${rejected}개 · 가격 조정 제안 ${needs}개${notes.length ? ` · ${notes.join(" · ")}` : ""}` };
      await invalidate("app:products");
    }
    busy = null;
  }
  async function check() {
    busy = "watch";
    msg = null;
    const r = await watchCheck();
    msg = r.ok ? { bad: false, text: r.started ? r.note : `이미 확인 중입니다 — ${r.note}` } : { bad: true, text: r.reason };
    if (r.ok) await invalidate("app:products");
    busy = null;
  }

  const modeColumn: Column<ProductRow> = { id: "mode", header: "방식", value: (r) => modeText(r.mode), cell: modeCell, width: "112px" };
  const baseColumns: Column<ProductRow>[] = [
    { id: "name", header: "상품명", value: (r) => r.name, rowHeader: true, core: true, cell: nameCell },
    { id: "status", header: "등록 상태", value: (r) => CHIP[r.chip].label, cell: statusCell, width: "104px" },
    { id: "vio", header: "노출제한", value: (r) => r.violations.length, cell: vioCell, core: true, width: "140px" },
    { id: "alert", header: "공급사 경보", value: (r) => r.alerts, cell: alertCell, width: "140px" },
    { id: "price", header: "가격 점검", value: (r) => (r.check ? PRICE_ACTION[r.check.priceAction].label : null), cell: priceCell, width: "168px", missing: () => "점검 기록 없음" },
    { id: "floor", header: "손익분기", value: (r) => r.floor.status, cell: floorCell, width: "124px" },
    { id: "reg", header: "등록", value: (r) => registrationText(r.registration), cell: regCell, core: true, width: "112px" },
    { id: "created", header: "등록일", value: (r) => r.createdAt, width: "100px", missing: () => "쿠팡 응답에 등록일 없음" },
  ];
  // 방식 열은 "전체" 탭에서만(한 방식 탭 안에서는 모든 행이 같은 값)
  const columns = $derived(data.mode === "all" ? [baseColumns[0]!, modeColumn, ...baseColumns.slice(1)] : baseColumns);
  const chipTitle = (r: ProductRow) =>
    [CHIP[r.chip].long, r.status ? `쿠팡 상태어: ${r.status}` : null, r.check?.rejectReason ? `반려 사유: ${r.check.rejectReason}` : null].filter(Boolean).join(" · ");
</script>

{#snippet modeCell(r: ProductRow)}
  <span class:none={r.mode === null} title={r.mode === null ? "등록 장부에 없는 상품(외부 등록·장부 이전) — 방식을 모릅니다" : undefined}>{modeText(r.mode)}</span>
{/snippet}
{#snippet emptyState()}
  {#if data.q || data.filter !== "all"}
    <EmptyState kind="filter-zero" title="조건에 맞는 상품이 없습니다" onclear={() => go("all", null)} clearLabel="조건 지우기" />
  {:else if data.mode === "unknown"}
    <EmptyState kind="first-use" title="방식을 모르는 상품이 없습니다" body="쿠팡의 상품이 모두 이 앱의 등록 장부에 있습니다.">
      {#snippet action()}<Button kind="secondary" onclick={() => go("all", null, "all")}>전체 상품 보기</Button>{/snippet}
    </EmptyState>
  {:else if data.mode !== "all"}
    <EmptyState kind="first-use" title="{modeLabel}(으)로 올린 상품이 없습니다" body="소싱에서 이 방식으로 상품을 골라 검수·등록에서 올리면 여기에 보입니다.">
      {#snippet action()}<Button kind="secondary" onclick={() => go("all", null, "all")}>전체 상품 보기</Button>{/snippet}
    </EmptyState>
  {:else}
    <EmptyState kind="first-use" title="등록된 상품이 없습니다" body="검수·등록에서 승인한 초안을 쿠팡에 올리면 여기에 보입니다.">
      {#snippet action()}<Button kind="primary" href={resolve("/review")}>검수·등록으로</Button>{/snippet}
    </EmptyState>
  {/if}
{/snippet}

{#snippet nameCell(r: ProductRow)}
  <span class="nm">
    <span class="name" title={r.name}>{r.name}</span>
    <span class="sub">{r.sellerProductId}{r.brand ? ` · ${r.brand}` : ""}</span>
    {#if r.check?.rejectReason}<span class="rj" title={r.check.rejectReason}>반려 사유: {r.check.rejectReason}</span>{/if}
  </span>
{/snippet}
{#snippet statusCell(r: ProductRow)}
  <span class="st st-{CHIP[r.chip].tone}" title={chipTitle(r)}>{CHIP[r.chip].label}</span>
  {#if r.check?.sale}<span class="st st-{r.check.sale.tone}" title="쿠팡 옵션 판매 상태(옵션 재고 조회)">{r.check.sale.label}</span>{/if}
  {#if r.check?.catalogWarning}<span class="rj" title={r.check.catalogWarning}>같은 상품 위너보다 비쌈</span>{/if}
{/snippet}
{#snippet priceCell(r: ProductRow)}
  {#if !r.check}
    <span class="none" title={r.registration.via === "app" ? "아직 점검 전 — [상태·가격 점검]을 누르십시오" : "이 앱으로 등록한 상품만 점검합니다"}>{r.registration.via === "app" ? "점검 전" : r.costSet ? "—" : "원가 없음"}</span>
  {:else if r.check.needsPrice}
    <span class="pt pt-{PRICE_ACTION[r.check.priceAction].tone}" title={r.check.priceHeadline ?? ""}>{PRICE_ACTION[r.check.priceAction].label}</span>
  {:else}
    <span class="none" title={r.check.priceHeadline ?? ""}>{PRICE_ACTION[r.check.priceAction].label}</span>
  {/if}
{/snippet}
{#snippet vioCell(r: ProductRow)}
  {#if r.violations.length === 0}
    <span class="none">—</span>
  {:else}
    <span class="tags">
      {#each r.violations as v (v.code)}<span class="tag" class:neg={v.severity === "노출제한"} class:pend={v.severity !== "노출제한"} title={v.code}>{v.label}</span>{/each}
    </span>
  {/if}
{/snippet}
{#snippet alertCell(r: ProductRow)}
  {#if r.alerts === 0}<span class="none">—</span>{:else}<span class="tag neg" title={r.alertLabel ?? ""}>{r.alertLabel}{r.alerts > 1 ? ` 외 ${r.alerts - 1}` : ""}</span>{/if}
{/snippet}
{#snippet floorCell(r: ProductRow)}
  {#if r.floor.status === "below"}<span class="tag neg" title={r.floor.reason}>미달{r.floor.floor ? ` · 하한 ${r.floor.floor.toLocaleString("ko-KR")}` : ""}</span>
  {:else if r.floor.status === "ok"}<span class="okt">통과</span>
  {:else}<span class="none" title={r.floor.reason}>판정 불가</span>{/if}
{/snippet}
{#snippet regCell(r: ProductRow)}
  <span class:none={r.registration.via === "external"}>{registrationText(r.registration)}</span>
{/snippet}

<div class="products">
  <div class="bar">
    <form class="search" role="search" onsubmit={(e) => { e.preventDefault(); go(data.filter, searchText.trim() || null); }}>
      <Icon name="search" size={18} />
      <label class="visually-hidden" for="p-search">상품 검색</label>
      <input id="p-search" type="search" bind:value={searchText} {@attach slashFocus} placeholder="상품명 · 쿠팡 상품ID" maxlength="100" autocomplete="off" />
    </form>
    <span class="grow"></span>
    {#if ok?.coupangFetchedAt}<span class="stamp">쿠팡 값 {formatAsOf(ok.coupangFetchedAt).text} 기준{lastCheck ? ` · 상태·가격 점검 ${formatAsOf(lastCheck).text}` : ""}</span>{/if}
    <Button kind="quiet" busy={busy === "check"} busyLabel="점검 중…" disabled={busy !== null || !ok || Boolean(ok.vendorMissing)} onclick={() => void inspect(true)} title="이 앱으로 등록한 상품의 쿠팡 등록 상태(반려 사유 포함)와 판매가를 다시 읽어 가격을 점검합니다(쿠팡 조회만 — 바꾸지 않습니다)">상태·가격 점검</Button>
    <Button kind="quiet" busy={busy === "watch"} busyLabel="확인 중…" disabled={busy !== null} onclick={() => void check()} title="등록 상품의 도매 원상품 재고·가격을 지금 확인합니다(도매꾹 조회)">공급사 재고 지금 확인</Button>
    <Button kind="secondary" icon="clock" busy={busy === "refresh"} busyLabel="새로 받는 중…" disabled={busy !== null} onclick={() => void refresh()}>새로고침</Button>
  </div>
  {#if msg}<p class="msg" class:bad={msg.bad} role="status">{msg.text}</p>{/if}

  {#if !data.res.ok}
    <EmptyState kind="fetch-failed" title="내 상품을 읽지 못했습니다" reason={data.res.reason} onretry={() => void refresh()} />
  {:else if ok?.vendorMissing}
    {#if owner}
      <EmptyState kind="needs-setup" title="쿠팡 업체코드가 설정되지 않았습니다" body={ok.vendorMissing} href="{resolve('/settings')}?tab=keys" linkLabel="설정 열기" />
    {:else}
      <EmptyState kind="first-use" title="쿠팡 업체코드가 설정되지 않았습니다" body="대표님께 설정을 부탁하십시오." />
    {/if}
  {:else if ok}
    <nav class="tabs" aria-label="매입 방식">
      {#each tabs as t (t.id)}
        <a class="tab" class:on={t.id === data.mode} href={href(data.filter, data.q, t.id)} aria-current={t.id === data.mode ? "page" : undefined} aria-label="{t.label} {ok.modeCounts[t.id]}개" data-sveltekit-noscroll data-sveltekit-keepfocus>
          <span class="tl-long">{t.label}</span><span class="tl-short" aria-hidden="true">{t.short}</span><span class="cnt num">{ok.modeCounts[t.id].toLocaleString("ko-KR")}</span>
        </a>
      {/each}
    </nav>
    {#if data.mode === "unknown"}<p class="fine">방식 모름 = 이 앱의 등록 장부(listings.json)에 없는 상품입니다(쿠팡에서 직접 등록했거나 장부 이전 등록). 국내 위탁으로 치지 않습니다.</p>{/if}
    <div class="filters" role="group" aria-label="필터">
      {#each FILTERS as f (f.id)}
        <FilterChip label={f.label} count={ok.counts[f.id]} on={data.filter === f.id} onchange={() => go(f.id, data.q)} />
      {/each}
    </div>
    {#if ok.truncated}<p class="warnline" role="status"><Icon name="alert" size={16} />쿠팡 목록 조회 상한(50건)에 닿았습니다 — 표와 건수는 앞 50건 기준입니다</p>{/if}
    {#each ok.violationErrors as e (e)}<p class="warnline" role="status"><Icon name="alert" size={16} />노출제한 조회 실패 — {e}</p>{/each}
    {#if ok.alertsReason}<p class="warnline" role="status"><Icon name="alert" size={16} />공급사 경보를 읽지 못했습니다 — {ok.alertsReason}</p>{/if}
    {#each ok.fileIssues as e (e)}<p class="warnline" role="status"><Icon name="alert" size={16} />{e}</p>{/each}

    {#if narrow.current}
      {#if ok.rows.length === 0}
        {@render emptyState()}
      {:else}
        <ul class="pcards" role="list" aria-label="내 상품 {modeLabel}">
          {#each ok.rows as r (r.sellerProductId)}
            {@const below = r.floor.status === "below"}
            <li>
              <a class="pcard" href={detailHref(r)}>
                <span class="pc-top">
                  <span class="st st-{CHIP[r.chip].tone}">{CHIP[r.chip].label}</span>
                  {#if data.mode === "all"}<span class="pc-mode" class:none={r.mode === null}>{modeText(r.mode)}</span>{/if}
                  <span class="grow"></span>
                  <Icon name="chevron-right" size={18} />
                </span>
                <span class="pc-name">{r.name}</span>
                <span class="sub">{r.sellerProductId} · {registrationText(r.registration)}{r.costSet ? "" : " · 원가 없음"}</span>
                {#if r.check?.rejectReason}<span class="rj">반려 사유: {r.check.rejectReason}</span>{/if}
                {#if r.check?.needsPrice}<span class="pc-price"><span class="pt pt-{PRICE_ACTION[r.check.priceAction].tone}">{PRICE_ACTION[r.check.priceAction].label}</span>{#if r.check.priceHeadline?.includes(" → ")}<span class="sub num">{r.check.priceHeadline.split(" · ").find((x) => x.includes(" → "))}</span>{/if}</span>{/if}
                {#if r.violations.length > 0 || r.alerts > 0 || below}
                  <span class="tags">
                    {#each r.violations as v (v.code)}<span class="tag" class:neg={v.severity === "노출제한"} class:pend={v.severity !== "노출제한"}>{v.label}</span>{/each}
                    {#if r.alerts > 0}<span class="tag neg">{r.alertLabel}{r.alerts > 1 ? ` 외 ${r.alerts - 1}` : ""}</span>{/if}
                    {#if below}<span class="tag neg">손익분기 미달{r.floor.floor ? ` · 하한 ${r.floor.floor.toLocaleString("ko-KR")}` : ""}</span>{/if}
                  </span>
                {/if}
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <DataTable rows={ok.rows} {columns} key={(r) => r.sellerProductId} label="내 상품 {modeLabel}" onopen={(r) => void goto(detailHref(r))} minWidth={data.mode === "all" ? "1180px" : "1070px"}>
        {#snippet empty()}{@render emptyState()}{/snippet}
      </DataTable>
    {/if}
    <p class="fine">노출제한은 승인요청을 거친 상품에만 붙습니다(임시저장·반려는 0건). 목록 응답에는 판매가가 없어 손익분기는 대개 "판정 불가"입니다 — 상세에서 옵션 판매가를 봅니다.</p>
  {/if}
</div>

<style>
  .products {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .bar,
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .grow {
    flex: 1;
  }
  .stamp,
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .search {
    display: flex;
    flex: 1 1 260px;
    max-width: 380px;
    align-items: center;
    gap: var(--sp-1);
    height: var(--control-h);
    padding: 0 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
    border-color: transparent;
  }
  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    outline: none;
  }
  .msg {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .msg.bad {
    color: var(--danger);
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
  .nm {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .st,
  .tag {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st-ok,
  .okt {
    color: var(--ok);
  }
  .st-ok {
    background: var(--ok-tint);
  }
  .st-pend,
  .tag.pend {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .st-neg,
  .tag.neg {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .st-neutral {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .tags {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .none {
    color: var(--ink-3);
  }
  /* 가격 제안 꼬리표 — 글자로 뜻을 말하고 색은 거든다: 최소마진 미달 = 경고, 시세 맞춤 = 강조(선택 색), 유지 = 조용히 */
  .pt {
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .pt-warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .pt-act {
    background: var(--accent-tint);
    color: var(--accent-strong);
  }
  .pt-quiet {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .rj {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    color: var(--danger);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.45;
    white-space: normal;
  }
  .pc-price {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  /* 방식 탭 — 역할 "위치": 켜진 탭은 굵은 잉크 + accent 3px 밑줄(주문 화면 탭과 같은 모양) */
  .tabs {
    display: flex;
    border-bottom: var(--line);
    overflow-x: auto;
    scrollbar-width: none;
    max-width: 100%;
  }
  .tab {
    position: relative;
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    min-height: 48px;
    padding: 0 var(--sp-2);
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
    white-space: nowrap;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .tab:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .tab.on {
    color: var(--ink);
    font-weight: 700;
  }
  .tab::after {
    content: "";
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 0;
    height: 3px;
    border-radius: 2px 2px 0 0;
    background: var(--accent);
    transform: scaleX(0);
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .tab.on::after {
    transform: scaleX(1);
  }
  .tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -4px;
  }
  .cnt {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .tl-short {
    display: none;
  }
  .tab.on .cnt {
    color: var(--accent-strong);
    font-weight: 700;
  }

  /* 좁은 화면 상품 카드 — 상품마다 누르면 상세로 가는 독립 객체라 괘선 카드, 손볼 것만 꼬리표로 */
  .pcards {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .pcard {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 12px;
    border: var(--line);
    border-radius: var(--radius-md);
    color: var(--ink);
    text-decoration: none;
    -webkit-tap-highlight-color: transparent;
    transition:
      background-color var(--dur-hover) var(--ease-out-quart),
      transform var(--dur-press) var(--ease-out-quart);
  }
  .pcard:active {
    transform: scale(0.98);
    background: var(--hover);
  }
  .pcard:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .pc-top {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    color: var(--ink-3);
  }
  .pc-mode {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .pc-name {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.45;
  }
  @media (max-width: 767.98px) {
    .tab {
      min-height: 44px;
      padding: 0 12px;
    }
    .search {
      max-width: none;
      flex-basis: 100%;
    }
    .bar .grow {
      display: none;
    }
    .bar .stamp {
      order: 3;
      flex-basis: 100%;
    }
    .tl-long {
      display: none;
    }
    .tl-short {
      display: inline;
    }
  }
</style>
