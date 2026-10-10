<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { saveCost } from "$lib/api/products";
  import { invalidateCache } from "$lib/api/today";
  import ItemEditor from "$lib/products/ItemEditor.svelte";
  import ListingCheckPanel from "$lib/products/ListingCheckPanel.svelte";
  import { statusTone } from "$lib/products/labels";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import type { PageProps } from "./$types";

  /**
   * S10 상품 상세 — 이 상품은 어떻게 등록됐고, 지금 무엇을 바꿔야 하나(A-5 S10).
   * 옵션 칸 안 수정(가격·재고·판매 상태) · 원가 · 등록 이력(언제·누가·원천·초안) · 공급사 경보 · 이 상품의 쓰기 기록.
   * 2026-10-11: 맨 위에 등록 상태(칩·반려 사유·승인요청)와 가격 점검(조정 제안·한 번 누르기 적용) — ListingCheckPanel(#41c·#41d).
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res.ok ? data.res : null);
  $effect(() => {
    setPage("상품 상세", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  let done = $state<string | null>(null);
  async function changed(text: string) {
    done = text;
    await invalidateCache("products");
    await invalidate("app:product");
  }

  // ───── 원가 ─────
  let costText = $state("");
  let shipText = $state("");
  $effect(() => {
    costText = ok?.cost ? String(ok.cost.cost) : "";
    shipText = ok?.cost ? String(ok.cost.shipping) : "0";
  });
  let costBusy = $state(false);
  let costMsg = $state<{ bad: boolean; text: string } | null>(null);
  async function submitCost(event: SubmitEvent) {
    event.preventDefault();
    if (!ok) return;
    costBusy = true;
    const r = await saveCost(ok.sellerProductId, { cost: Number(costText), shipping: Number(shipText || 0), name: ok.name ?? undefined });
    costBusy = false;
    costMsg = r.ok ? { bad: false, text: `원가 저장 — 매입 ${r.cost.toLocaleString("ko-KR")}원 · 배송 ${r.shipping.toLocaleString("ko-KR")}원` } : { bad: true, text: r.reason };
    if (r.ok) await invalidate("app:product");
  }

  const won = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ko-KR")}원`);
</script>

{#if !data.res.ok}
  <EmptyState kind="fetch-failed" title="상품을 읽지 못했습니다" reason={data.res.reason} onretry={() => void invalidate("app:product")} />
{:else if ok}
  <div class="s10">
    <div class="nav"><Button kind="quiet" icon="chevron-left" href={resolve("/products")}>내 상품</Button></div>
    <header class="head">
      <p class="meta">
        <span class="st st-{statusTone(ok.status)}">{ok.status ?? "상태 모름"}</span>
        쿠팡 상품ID <b class="num">{ok.sellerProductId}</b>
      </p>
      <h2 class="title">{ok.name ?? "(상품명을 받지 못했습니다)"}</h2>
      <p class="fine">상품명·상세페이지 수정은 쿠팡 API 가 없어 Wing 에서 합니다(C-7).</p>
    </header>
    {#if done}<p class="msg" role="status">{done}</p>{/if}
    {#each ok.fileIssues as e (e)}<p class="warnline" role="status"><Icon name="alert" size={16} />{e}</p>{/each}

    <ListingCheckPanel productId={ok.sellerProductId} onchanged={changed} />

    <div class="grid">
      <div class="col">
        <section class="block" aria-labelledby="items-title">
          <h3 id="items-title">옵션 <span class="sub">칸을 바꾸면 확인 줄이 나옵니다 · 쿠팡에 바로 반영</span></h3>
          {#if ok.itemsReason}
            <p class="bad">{ok.itemsReason}</p>
          {:else if ok.items.length === 0}
            <p class="fine">옵션이 없습니다</p>
          {:else}
            <ul class="items">
              {#each ok.items as it (it.vendorItemId ?? it.itemName)}<ItemEditor productId={ok.sellerProductId} item={it} onchanged={changed} />{/each}
            </ul>
          {/if}
        </section>

        <section class="block" aria-labelledby="cost-title">
          <h3 id="cost-title">원가 <span class="sub">손익분기·주문 실마진이 이 값으로 계산됩니다</span></h3>
          <form class="cost" onsubmit={submitCost}>
            <label><span>매입가(원)</span><input inputmode="numeric" bind:value={costText} required /></label>
            <label><span>셀러 부담 배송비(원)</span><input inputmode="numeric" bind:value={shipText} /></label>
            <Button kind="secondary" type="submit" busy={costBusy} busyLabel="저장 중…">원가 저장</Button>
          </form>
          <p class="fine">{ok.cost ? `마지막 저장 ${formatAsOf(ok.cost.updatedAt).text}` : "원가 미입력 — 손익분기·실마진 판정 불가"}</p>
          {#if costMsg}<p class="msg" class:bad={costMsg.bad} role="status">{costMsg.text}</p>{/if}
        </section>
      </div>

      <div class="col">
        <section class="block" aria-labelledby="reg-title">
          <h3 id="reg-title">등록 이력</h3>
          {#if ok.registration}
            {@const r = ok.registration}
            <dl class="facts">
              <div><dt>언제</dt><dd>{r.at ? formatAsOf(r.at).text : "—"}</dd></div>
              <div><dt>누가</dt><dd>{r.by ?? "기록 없음"}</dd></div>
              <div><dt>원천</dt><dd>{r.market === "dome" ? "도매꾹(사입)" : "도매매(위탁)"} {r.domeNo} · <a href={r.sourceUrl} target="_blank" rel="noopener noreferrer">원문</a></dd></div>
              <div><dt>등록 판매가</dt><dd class="num">{won(r.sellPrice)}</dd></div>
              <div><dt>원가 · 배송</dt><dd class="num">{won(r.costPrice)} · {won(r.shippingFee)}</dd></div>
              <div><dt>카테고리</dt><dd>{r.categoryCode ?? "—"}</dd></div>
              <div><dt>승인요청</dt><dd>{r.requestApproval === null ? "—" : r.requestApproval ? "승인요청까지" : "임시저장"}</dd></div>
              <div><dt>초안</dt><dd>{#if r.draftId}<a href="{resolve('/review')}/{encodeURIComponent(r.draftId)}">{r.draftId}</a>{:else}—{/if}</dd></div>
            </dl>
          {:else}
            <p class="fine">{ok.registrationReason}</p>
          {/if}
        </section>

        <section class="block" aria-labelledby="alert-title">
          <h3 id="alert-title">공급사 감시</h3>
          {#if ok.alerts.length === 0}
            <p class="fine">경보 기록이 없습니다{ok.registration ? "" : " — 이 앱으로 등록한 상품만 감시합니다"}</p>
          {:else}
            <ul class="list">
              {#each ok.alerts as a, i (i)}
                <li><span class="tag" class:neg={!a.resolved}>{a.label}</span> {a.detail ?? ""} <span class="sub">{formatAsOf(a.at).text}{a.resolved ? " · 해소됨" : ""}</span></li>
              {/each}
            </ul>
          {/if}
        </section>

        <section class="block" aria-labelledby="w-title">
          <h3 id="w-title">쓰기 기록 <span class="sub">approvals.log</span></h3>
          {#if ok.writes.length === 0}
            <p class="fine">이 상품에 대한 쓰기 기록이 없습니다</p>
          {:else}
            <ul class="list">
              {#each ok.writes as w, i (i)}
                <li>
                  <span class="res res-{w.result}">{w.result === "ok" ? "성공" : w.result === "fail" ? "실패" : "결과 모름"}</span>
                  <b>{w.action}</b>{w.detail ? ` ${w.detail}` : ""} · {w.by ?? "(이름 없음)"} <span class="sub">{formatAsOf(w.at).text}</span>
                  {#if w.reason}<span class="bad"> — {w.reason}</span>{/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>
    </div>
  </div>
{/if}

<style>
  .s10 {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1200px;
  }
  .nav {
    margin-left: -8px;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .meta {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .title {
    margin: 0;
    font-size: var(--fs-section);
    font-weight: 700;
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
    gap: var(--sp-3);
    align-items: start;
  }
  .col {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-2);
    border-top: var(--line);
  }
  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .sub,
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .msg {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--ok-tint);
    color: var(--ok);
    font-size: 13px;
  }
  .msg.bad {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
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
  .items,
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .list li {
    padding: 6px 0;
    border-top: var(--line);
    font-size: 13px;
  }
  .list li:first-child {
    border-top: 0;
  }
  .cost {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-1) var(--sp-2);
  }
  .cost label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-aux);
    color: var(--ink-2);
  }
  .cost input {
    width: 150px;
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--fs-table);
    text-align: right;
  }
  .cost input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .facts {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 4px var(--sp-1);
    margin: 0;
    font-size: 13px;
  }
  .facts div {
    display: contents;
  }
  .facts dt {
    color: var(--ink-3);
  }
  .facts dd {
    margin: 0;
    word-break: break-all;
  }
  .st,
  .tag,
  .res {
    display: inline-block;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st-ok,
  .res-ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .st-pend,
  .res-attempt {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .st-neg,
  .tag.neg,
  .res-fail {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .st-neutral,
  .tag {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .tag.neg {
    border-color: transparent;
  }
  @media (max-width: 1023.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
