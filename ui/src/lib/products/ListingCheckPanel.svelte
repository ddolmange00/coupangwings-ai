<script lang="ts">
  import { resolve } from "$app/paths";
  import type { CheckRes, ListingCheck } from "../api/contract/products";
  import type { CallFail } from "../api/client";
  import { changeItem, fetchCheck, requestApproval } from "../api/products";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import { CHIP, PRICE_ACTION, groupSuggestions, pctText, type PriceGroup } from "./labels";

  /**
   * S10 상품 상세 — 판매 중 상품 관리(2026-10-11): 등록 상태(칩 · 반려 사유 · 승인요청) + 가격 점검(조정 제안 · 한 번 누르기 적용).
   * 상세 본문(#38)이 그려진 뒤 #41c 를 부른다(같은 상품 조회 캐시를 써 쿠팡 호출이 늘지 않는다).
   * 🔴 승인요청·가격 변경은 쿠팡 쓰기 — InlineConfirm 2단 확인을 지난 클릭만. 자동 적용 없음.
   */
  let { productId, onchanged }: { productId: string; onchanged: (done: string) => Promise<void> } = $props();

  let res = $state<CheckRes | CallFail | null>(null);
  async function load() {
    res = await fetchCheck(productId);
  }
  $effect(() => {
    void productId;
    res = null;
    void load();
  });

  const c = $derived<ListingCheck | null>(res && res.ok ? res.check : null);
  const groups = $derived<PriceGroup[]>(c ? groupSuggestions(c.price.items) : []);
  const chip = $derived(c ? CHIP[c.chip] : null);

  const won = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ko-KR")}원`);
  const when = (iso: string | null) => (iso ? formatAsOf(iso).text : "시각 모름");
  const ratio = (from: number | null, to: number | null) => (from && to ? `${to >= from ? "+" : ""}${(((to - from) / from) * 100).toFixed(1)}%` : "");

  async function approve(): Promise<string | null> {
    const r = await requestApproval(productId);
    if (!r.ok) return r.reason;
    await onchanged(r.done);
    await load();
    return null;
  }

  /** 같은 제안의 옵션들을 차례로 바꾼다(쿠팡 연타 429 — 사이 300ms). 첫 실패에서 멈추고 몇 개 바꿨는지 말한다 */
  async function apply(g: PriceGroup): Promise<string | null> {
    const price = g.head.suggested;
    if (price === null || g.applicable.length === 0) return "바꿀 수 있는 옵션이 없습니다";
    let done = 0;
    for (const id of g.applicable) {
      if (done > 0) await new Promise((r) => setTimeout(r, 300));
      const r = await changeItem(productId, id, { action: "price", price, force: false });
      if (!r.ok) return `${done > 0 ? `${g.applicable.length}개 중 ${done}개는 바꿨습니다 — ` : ""}옵션 ${id}: ${r.reason}`;
      done += 1;
    }
    await onchanged(`판매가를 ${won(price)}으로 바꿨습니다${g.applicable.length > 1 ? ` — 옵션 ${g.applicable.length}개` : ""}`);
    await load();
    return null;
  }

  /** 임시저장인데 가격이 최소마진 아래면 — 승인되면 그 값으로 노출되고, 승인 전에는 이 앱에서 가격을 못 바꾼다(옵션ID 없음) */
  const lossWarning = $derived.by(() => {
    if (!c || c.chip !== "draft" || c.price.action !== "raise") return null;
    const h = c.price.items.find((i) => i.action === "raise");
    if (!h) return null;
    return `가격 점검: 최소마진 미달(지금 마진 ${pctText(h.marginRate)} → 제안 ${won(h.suggested)}) — 승인되면 지금 가격 ${won(h.salePrice)}으로 노출됩니다. 승인 전에는 이 앱에서 가격을 바꿀 수 없으니 먼저 쿠팡 Wing 에서 가격을 고치십시오.`;
  });

  function groupTitle(g: PriceGroup): string {
    if (g.items.length === 1) return g.head.itemName || "(옵션명 없음)";
    const names = g.items.map((i) => i.itemName).filter(Boolean);
    return `옵션 ${g.items.length}개 — ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` 외 ${names.length - 3}` : ""}`;
  }

  function confirmMessage(g: PriceGroup): string {
    const h = g.head;
    return `판매가 ${won(h.salePrice)} → ${won(h.suggested)}(${ratio(h.salePrice, h.suggested)}) · 마진 ${pctText(h.marginRate)} → ${pctText(h.marginRateAfter)}${g.applicable.length > 1 ? ` · 옵션 ${g.applicable.length}개를 차례로 바꿉니다` : ""}. 쿠팡에 바로 반영됩니다.`;
  }
</script>

<div class="lc" aria-busy={res === null}>
  {#if res === null}
    <section class="block" aria-label="등록 상태 불러오는 중">
      <Skeleton width="160px" height="22px" />
      <Skeleton width="70%" />
      <Skeleton width="45%" />
    </section>
    <section class="block" aria-label="가격 점검 불러오는 중">
      <Skeleton width="120px" height="22px" />
      <Skeleton width="85%" />
      <Skeleton width="60%" />
    </section>
  {:else if !res.ok}
    <p class="bad" role="alert"><Icon name="alert" size={16} />등록 상태·가격 점검을 읽지 못했습니다 — {res.reason} <Button kind="quiet" onclick={() => void load()}>다시 읽기</Button></p>
  {:else if !c}
    <p class="fine">{res.reason}</p>
  {:else}
    <section class="block" aria-labelledby="st-title">
      <h3 id="st-title">등록 상태</h3>
      <p class="state">
        <span class="chip chip-{chip?.tone}">{chip?.long}</span>
        {#if c.statusAt}<span class="sub">{when(c.statusAt)}부터</span>{/if}
        {#if c.sale}<span class="chip chip-{c.sale.tone}" title="옵션 재고 조회 기준 — 판매중 {c.sale.onSale} · 판매중지 {c.sale.stopped} · 품절 {c.sale.soldOut} · 모름 {c.sale.unknown} / 옵션 {c.sale.total}">{c.sale.label}</span>{/if}
      </p>
      {#if c.sale && c.sale.label !== "판매중" && c.sale.label !== "판매 상태 모름"}
        {@const off = c.price.items.filter((i) => i.onSale === false || (i.onSale === true && i.stock === 0))}
        {#if off.length > 0 && off.length < c.price.items.length}
          <p class="sub">{off.map((i) => `${i.itemName} ${i.onSale === false ? "판매중지" : "품절"}`).join(" · ")}</p>
        {/if}
      {/if}
      {#if c.catalog}
        <p class={c.catalog.losing ? "warn" : "sub"}>
          {#if c.catalog.losing}<Icon name="alert" size={16} />{/if}
          {c.catalog.note ?? "같은 상품 페이지"}
          {#if c.catalog.url}· <a href={c.catalog.url} target="_blank" rel="noopener noreferrer">쿠팡 상품 페이지</a>{/if}
          {#if c.catalog.at}<span class="sub"> ({when(c.catalog.at)} 읽음)</span>{/if}
        </p>
      {/if}
      {#if res.reason}<p class="warn"><Icon name="alert" size={16} />{res.reason}</p>{/if}

      {#if c.chip === "rejected"}
        <div class="reject" role="group" aria-label="반려 사유">
          <p class="rj-label">반려 사유{c.reject?.at ? ` · ${when(c.reject.at)}` : ""}</p>
          <p class="rj-text">{c.reject?.reason ?? "사유 모름 — 쿠팡 응답에 반려 설명이 없습니다"}</p>
          <p class="rj-how">고치는 곳: 쿠팡 Wing 상품 수정에서 사유를 고친 뒤 다시 승인요청합니다. 이 앱의 등록은 새 상품을 만들므로 다시 올리지 않습니다.</p>
          <div class="acts">
            {#if c.draftId}<Button kind="secondary" href="{resolve('/review')}/{encodeURIComponent(c.draftId)}" icon="review">고칠 곳 — 초안 등록 패널</Button>{/if}
            <Button kind="quiet" href="https://wing.coupang.com/" target="_blank" rel="noopener noreferrer" iconEnd="outbound">쿠팡 Wing 열기</Button>
          </div>
        </div>
      {:else if c.chip === "draft"}
        <p class="lead">임시저장이라 아직 판매에 보이지 않습니다. 승인요청을 보내야 쿠팡 심사가 시작됩니다.</p>
        {#if lossWarning}<p class="warn"><Icon name="alert" size={16} />{lossWarning}</p>{/if}
        {#if c.approval.requestedAt}<p class="sub">{c.approval.requestedBy ?? "(이름 없음)"} · {when(c.approval.requestedAt)} 승인요청을 보냈습니다 — 상태가 바뀌면 다음 점검에 보입니다</p>{/if}
        <div class="acts">
          <InlineConfirm
            kind="primary"
            label="승인요청 보내기"
            confirmLabel="승인요청 확정"
            busyLabel="쿠팡에 보내는 중…"
            message={`${lossWarning ? `${lossWarning} ` : ""}쿠팡에 승인요청을 보냅니다. 심사를 통과하면 바로 판매에 노출됩니다. 보내기 직전에 지금 상태가 임시저장인지 다시 확인합니다.`}
            onconfirm={approve}
          />
          {#if c.draftId}<Button kind="quiet" href="{resolve('/review')}/{encodeURIComponent(c.draftId)}">초안 등록 패널</Button>{/if}
        </div>
      {:else if c.chip === "pending"}
        <p class="lead">쿠팡이 심사하고 있습니다. 승인되면 판매에 노출됩니다.</p>
      {:else if c.chip === "unknown" && c.checkError}
        <p class="bad">{c.checkError}</p>
      {/if}

      {#if c.history.length > 0}
        <details class="hist">
          <summary>상태 이력 {c.history.length}줄</summary>
          <ol>
            {#each c.history as e, i (i)}
              <li><span class="num sub">{when(e.at)}</span> <b>{e.status}</b>{e.comment && e.comment !== e.status ? ` — ${e.comment}` : ""}{e.by ? ` · ${e.by}` : ""}</li>
            {/each}
          </ol>
        </details>
      {/if}
      <p class="fine">{c.checkedAt ? `쿠팡 값 ${when(c.checkedAt)} 기준` : "쿠팡 상태를 아직 읽지 않았습니다"}</p>
    </section>

    <section class="block" aria-labelledby="pc-title">
      <h3 id="pc-title">가격 점검 <span class="sub">{c.price.minLabel} · 판매수수료 {(c.price.fee.rate * 100).toFixed(1)}%</span></h3>
      {#each c.price.warnings as w (w)}<p class="warn"><Icon name="alert" size={16} />{w}</p>{/each}
      {#if c.price.market}
        {@const m = c.price.market}
        <p class="mk">
          같은 상품 <b class="num">{won(m.total)}</b>{m.shippingFee ? ` (배송 ${won(m.shippingFee)} 포함)` : ""}{m.perUnit ? ` · ${m.perUnit.fromCount}개 묶음 ${won(m.perUnit.fromTotal)}을 우리 ${m.perUnit.toCount}개로 환산` : ""} · 리뷰 {m.reviewCount ?? "모름"} · {m.at ? `${m.at.slice(0, 10)} 잰 값` : "잰 날 모름"} {m.source === "draft" ? "초안 근거" : m.source === "catalog" ? "쿠팡 같은 상품 페이지" : "상품 대조"}
          {#if m.url}· <a href={m.url} target="_blank" rel="noopener noreferrer">원문</a>{/if}
          {#if !m.usable}<span class="sub"> — 참고만: {m.why}</span>{/if}
        </p>
      {:else}
        <p class="sub">같은 상품 시세 기록 없음 — 마진만 봅니다(새 시세 조회는 하지 않습니다)</p>
      {/if}
      {#if c.price.band}<p class="sub">비슷한 상품 시세 중앙값 {won(c.price.band.median)} · {c.price.band.n}개 · {c.price.band.at?.slice(0, 10) ?? ""} (참고 — 판정에 쓰지 않음)</p>{/if}

      {#if groups.length === 0}
        <p class="fine">{c.price.headline}</p>
      {:else}
        <ul class="groups">
          {#each groups as g (g.head.vendorItemId ?? g.head.itemName)}
            {@const h = g.head}
            {@const a = PRICE_ACTION[h.action]}
            <li class="grp">
              <div class="g-head">
                <span class="g-name" title={g.items.map((i) => i.itemName).join(", ")}>{groupTitle(g)}</span>
                {#if h.coupangMade}<span class="act act-quiet" title={h.coupangMade}>쿠팡 자동생성</span>{/if}
                <span class="act act-{a.tone}">{a.label}</span>
              </div>
              <dl class="nums">
                <div><dt>판매가</dt><dd class="num">{won(h.salePrice)}{#if h.suggested !== null}{" → "}<b>{won(h.suggested)}</b>{/if}</dd></div>
                <div><dt>마진</dt><dd class="num">{pctText(h.marginRate)}{#if h.marginRateAfter !== null}{" → "}<b>{pctText(h.marginRateAfter)}</b>{/if}{h.margin !== null ? ` (${won(h.margin)})` : ""}</dd></div>
                <div><dt>최소마진가</dt><dd class="num">{won(h.minPrice)}</dd></div>
                <div><dt>원가</dt><dd>{h.cost !== null ? won(h.cost) : "모름"}</dd></div>
              </dl>
              <ul class="why">
                {#each h.reasons as r (r)}<li>{r}</li>{/each}
                {#if h.cost !== null}<li class="sub">{h.costNote}</li>{/if}
              </ul>
              {#if h.suggested !== null}
                {#if g.applicable.length > 0}
                  <InlineConfirm
                    kind={h.action === "raise" ? "primary" : "secondary"}
                    label={g.applicable.length > 1 ? `옵션 ${g.applicable.length}개 이 가격으로 바꾸기` : "이 가격으로 바꾸기"}
                    confirmLabel="변경 확정"
                    busyLabel="쿠팡에 보내는 중…"
                    message={confirmMessage(g)}
                    onconfirm={() => apply(g)}
                  />
                {:else}
                  <p class="block-why"><Icon name="lock" size={14} />{h.applyBlock ?? "바꿀 수 있는 옵션이 없습니다"}</p>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      <p class="fine">판정: 마진이 최소보다 낮으면 최소마진가로 올림 · 같은 상품 최저가(30일 안 · 리뷰 수 무관 · 쿠팡 같은 상품 페이지 위너 포함)보다 비싸면 그 값으로 내림(최소마진가 아래면 이길 수 없음 — 판매중지·재검토) · 같은 상품이 10% 넘게 비싸면 그보다 10원 싸게 올림. 자동으로 바꾸지 않습니다.</p>
    </section>
  {/if}
</div>

<style>
  .lc {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
    gap: var(--sp-3);
    align-items: start;
  }
  .lc > .bad,
  .lc > .fine {
    grid-column: 1 / -1;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-2);
    border-top: var(--line);
    min-width: 0;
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
  .lead,
  .mk {
    margin: 0;
    color: var(--ink-2);
    font-size: 14px;
    line-height: 1.5;
  }
  .state {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    margin: 0;
  }
  .chip {
    display: inline-block;
    padding: 3px 10px;
    border-radius: var(--radius-pill);
    font-size: 14px;
    font-weight: 700;
  }
  .chip-ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .chip-pend {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .chip-neg {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .chip-neutral {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .bad,
  .warn {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-icon);
    margin: 0;
    font-size: 13px;
  }
  .bad {
    color: var(--danger);
  }
  .warn {
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
  }
  /* 반려 사유 — 이 상품에서 지금 고쳐야 할 단 하나의 상태라 면으로 둘러 범위를 보인다 */
  .reject {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border-radius: var(--radius-md);
    background: var(--danger-tint);
  }
  .rj-label {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
    font-weight: 700;
  }
  .rj-text {
    margin: 0;
    color: var(--ink);
    font-size: 15px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .rj-how {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1.5;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-1);
  }
  .hist summary {
    cursor: pointer;
    color: var(--ink-2);
    font-size: 13px;
  }
  .hist summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .hist ol {
    margin: 6px 0 0;
    padding-left: 18px;
    font-size: 13px;
    line-height: 1.6;
  }
  .groups {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .grp {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 0;
    border-top: var(--line);
  }
  .grp:first-child {
    border-top: 0;
    padding-top: 4px;
  }
  .g-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-1);
  }
  .g-name {
    flex: 1 1 200px;
    min-width: 0;
    font-size: var(--fs-table);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .act {
    flex: none;
    padding: 1px 8px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .act-warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .act-act {
    background: var(--accent-tint);
    color: var(--accent-strong);
  }
  .act-quiet {
    border: var(--line-strong);
    color: var(--ink-2);
  }
  .nums {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 4px var(--sp-2);
    margin: 0;
  }
  .nums div {
    display: flex;
    flex-direction: column;
  }
  .nums dt {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .nums dd {
    margin: 0;
    font-size: 14px;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .why {
    margin: 0;
    padding-left: 18px;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1.55;
  }
  .block-why {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  @media (max-width: 1023.98px) {
    .lc {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
