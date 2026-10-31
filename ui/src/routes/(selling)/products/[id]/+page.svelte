<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { deleteProduct, saveCost } from "$lib/api/products";
  import type { ProductDeleteRes } from "$lib/api/contract/products";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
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

  // ───── 삭제(#42) — 옵션 판매중지 → 쿠팡 삭제 → 장부 표시 · 초안 되돌림. 서버가 같은 규칙으로 다시 막는다 ─────
  /** 쿠팡이 삭제·수정을 받지 않는 상태(lib/productRemoval.ts BLOCKED 와 같다) */
  const DELETE_BLOCKED: Readonly<Record<string, string>> = {
    승인대기중: "쿠팡이 승인 심사 중이라 지금은 삭제할 수 없습니다 — 승인완료·반려가 된 뒤 다시",
    임시저장중: "쿠팡이 아직 상품을 만드는 중이라 지금은 삭제할 수 없습니다 — 처리가 끝난 뒤 다시",
  };
  let confirmText = $state("");
  let deleted = $state<Extract<ProductDeleteRes, { ok: true }> | null>(null);
  const deleteBlocked = $derived(ok?.status ? (DELETE_BLOCKED[ok.status] ?? null) : null);
  const onSale = $derived(ok ? ok.items.filter((i) => i.vendorItemId !== null).length : 0);
  const deleteMessage = $derived(
    ok
      ? [
          `쿠팡 상품 ${ok.sellerProductId}을(를) 삭제합니다 — 되돌릴 수 없습니다.`,
          onSale ? `옵션 ${onSale}개를 먼저 판매중지합니다.` : "",
          ok.openOrders ? `⚠ 아직 발송 전인 주문이 ${ok.openOrders}건 있습니다 — 삭제해도 이미 받은 주문은 발송해야 합니다.` : ok.openOrders === null ? "진행 중 주문 수를 확인하지 못했습니다(주문 화면에서 확인하십시오)." : "",
          ok.registration?.draftId ? "초안은 '승인' 상태로 돌아가 고친 뒤 다시 등록할 수 있습니다." : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "",
  );
  async function removeProduct(): Promise<string | null> {
    if (!ok) return "상품 정보가 없습니다";
    if (confirmText.trim() !== ok.sellerProductId) return `확인 칸에 상품ID ${ok.sellerProductId} 를 그대로 적으십시오`;
    const r = await deleteProduct(ok.sellerProductId, confirmText.trim());
    if (!r.ok) return r.reason;
    deleted = r;
    await invalidateCache("products");
    if (r.deleted) return null;
    await invalidate("app:product");
    return r.reason ?? "삭제되지 않았습니다";
  }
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
      <p class="fine">가격·재고·판매중지는 아래 옵션 칸에서 바로 고칩니다. 상품명·상세페이지·사진·고시가 잘못됐으면 맨 아래 [상품 삭제] 뒤 초안에서 고쳐 다시 등록합니다.</p>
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

    <section class="block danger" aria-labelledby="del-title">
      <h3 id="del-title">수정 · 삭제 <span class="sub">잘못 등록한 상품 바로잡기</span></h3>
      <ul class="how">
        <li><b>판매가·재고·판매중지</b> — 위 옵션 칸에서 바로 고칩니다(쿠팡에 즉시 반영).</li>
        <li>
          <b>상품명·상세페이지·사진·고시·옵션 구성</b> — 이 상품을 삭제한 뒤
          {#if ok.registration?.draftId}<a href="{resolve('/review')}/{encodeURIComponent(ok.registration.draftId)}">초안</a>{:else}초안{/if}에서 고쳐 다시 등록합니다.
          쿠팡은 승인된 상품의 가격·옵션 삭제·카테고리를 상품 수정으로 바꾸지 못하고, 수정하면 다시 승인을 받습니다.
        </li>
      </ul>
      {#if deleted?.deleted}
        <p class="msg" role="status">쿠팡에서 삭제했습니다 — 판매중지 {deleted.stopped}개 · 상품 삭제{deleted.draftReopened ? " · 초안을 승인 상태로 되돌림" : ""}</p>
        {#if deleted.draftReopened}<p><Button kind="secondary" icon="chevron-right" href="{resolve('/review')}/{encodeURIComponent(deleted.draftReopened)}">초안에서 고쳐 다시 등록</Button></p>{/if}
      {:else if ok.registration?.deletedAt}
        <p class="fine">이 앱에서 {formatAsOf(ok.registration.deletedAt).text}에 삭제한 상품입니다.</p>
      {:else if deleteBlocked}
        <p class="fine">{deleteBlocked}</p>
      {:else}
        <label class="confirm">
          <span>삭제하려면 쿠팡 상품ID <b class="num">{ok.sellerProductId}</b> 를 그대로 적으십시오</span>
          <input inputmode="numeric" autocomplete="off" bind:value={confirmText} placeholder={ok.sellerProductId} />
        </label>
        <InlineConfirm
          label="상품 삭제"
          confirmLabel="쿠팡에서 삭제"
          busyLabel="삭제 중…"
          message={deleteMessage}
          disabled={confirmText.trim() !== ok.sellerProductId}
          onconfirm={removeProduct}
        />
      {/if}
      {#if deleted}
        <ul class="list">
          {#each deleted.steps as s, i (i)}
            <li><span class="res" class:res-ok={s.ok} class:res-fail={!s.ok}>{s.ok ? "완료" : "실패"}</span> {s.kind === "stop" ? `옵션 ${s.target}` : s.kind === "delete" ? `상품 ${s.target}` : "장부"} — {s.text}</li>
          {/each}
          {#each deleted.warnings as w (w)}<li class="bad">{w}</li>{/each}
        </ul>
      {/if}
    </section>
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
  .how {
    margin: 0;
    padding-left: 18px;
    color: var(--ink-2);
    font-size: 13px;
  }
  .how li + li {
    margin-top: 4px;
  }
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 360px;
    font-size: var(--fs-aux);
    color: var(--ink-2);
  }
  .confirm input {
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--fs-table);
  }
  .confirm input:focus-visible {
    outline: 2px solid var(--danger);
    outline-offset: -1px;
  }
  @media (max-width: 1023.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
