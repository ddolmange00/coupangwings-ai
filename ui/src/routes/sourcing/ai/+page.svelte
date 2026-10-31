<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { DraftListRow, DraftRes } from "$lib/api/contract/drafts";
  import type { CallFail } from "$lib/api/client";
  import { decideDraft, fetchDraft, imgSrc } from "$lib/api/drafts";
  import {
    AI_FIXES_EMPTY,
    EXACT_OFFERS_EMPTY,
    REJECT_REASONS,
    basisView,
    saleBasisLabel,
    complianceItems,
    reasonBullets,
    storedOffers,
    type RejectReason,
  } from "$lib/desk/model";
  import { SPEC_FIELDS, pct, won } from "$lib/review/labels";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import type { PageProps } from "./$types";

  /**
   * AI 소싱 — 상위 N건만 보고 승인 또는 거절한다. 쿠팡 등록은 여기서 하지 않는다.
   */
  let { data }: PageProps = $props();
  const queue = $derived(data.queue.ok ? data.queue : null);
  const dropped = $derived(data.dropped.ok ? data.dropped : null);
  const rows = $derived(queue?.rows ?? []);
  $effect(() => {
    setPage("AI 소싱", queue?.asOf ?? null, data.queue.ok ? "" : data.queue.reason);
  });

  let selected = $state<string | null>(null);
  $effect(() => {
    const ids = rows.map((r) => r.id);
    if (!ids.length) {
      selected = null;
      return;
    }
    if (!selected || !ids.includes(selected)) selected = ids[0] ?? null;
  });

  let detail = $state<DraftRes | CallFail | null>(null);
  let loadedFor = $state<string | null>(null);
  $effect(() => {
    const id = selected;
    if (!id) {
      detail = null;
      loadedFor = null;
      return;
    }
    let live = true;
    detail = null;
    loadedFor = null;
    void fetchDraft(id).then((res) => {
      if (!live) return;
      detail = res;
      loadedFor = id;
    });
    return () => {
      live = false;
    };
  });

  const open = $derived(detail && detail.ok && loadedFor === selected ? detail : null);
  const card = $derived(rows.find((r) => r.id === selected) ?? null);

  let dropsOpen = $state(false);
  let rejecting = $state(false);
  let chip = $state<RejectReason | "">("");
  let busy = $state<"approve" | "reject" | null>(null);
  let actMsg = $state<{ bad: boolean; text: string; href?: string } | null>(null);

  const counts = $derived(queue?.counts);
  const summary = $derived(
    counts
      ? [
          { label: "승인 대기", n: counts.ai_reviewed },
          { label: "검사 통과", n: counts.ready },
          { label: "승인됨", n: counts.approved },
          { label: "등록됨", n: counts.listed },
        ]
      : [],
  );

  function bulletsFor(row: DraftListRow): string[] {
    return reasonBullets(null, row.reviewExcerpt ? [row.reviewExcerpt] : []);
  }
  const panelReasons = $derived.by(() => {
    if (!open) return card ? bulletsFor(card) : [];
    const agent = open.agentReviews?.[0]?.notes ?? null;
    const lines = open.draft.review.map((l) => l.text);
    return reasonBullets(agent, lines);
  });
  const offers = $derived.by(() => {
    if (!open) return [];
    const exact = open.exactOffers?.filter((o) => o.confidence !== "excluded") ?? [];
    if (exact.length) {
      return exact.map((o) => ({
        where: o.source,
        seller: o.seller,
        title: o.matched.model || o.url,
        price: o.price,
        ship: o.shipping,
        at: o.checkedAt,
        url: o.url,
        match: o.confidence === "confirmed" ? "모델·사양 확정" : o.confidence === "photo_spec" ? "사진·사양 일치" : "유사(중앙값 대체)",
      }));
    }
    const e = open.draft.evidence;
    return storedOffers({
      collectedAt: e.collectedAt,
      matched: e.matched,
      samples: e.band?.samples ?? [],
    });
  });
  const compliance = $derived.by(() => {
    if (!open) return [];
    const spec = open.preview.spec;
    return complianceItems({
      copyNotes: open.draft.review.map((l) => l.text),
      trademark: card?.trademark ?? null,
      kc: spec.kcCert ?? null,
      overseas: (open.draft.sourcingMode ?? "domestic") !== "domestic",
    });
  });
  const basis = $derived.by(() => {
    const saved = open?.saleBasis?.basis;
    if (saved) return { ...saleBasisLabel(saved), fallback: open?.saleBasis?.note ?? "" };
    return card ? basisView(card.priceBasis) : null;
  });
  const priceLines = $derived.by(() => {
    if (!open || !card) return [];
    const lines = open.draft.evidence.pricing?.expected?.lines;
    if (lines?.length) return lines.map((l) => [l.label, won(l.amount)] as const);
    const sale = open.draft.sale;
    return [
      ["판매가", won(card.price.mid)],
      ["매입(공급+부담 배송)", `− ${won(sale.realCost)}`],
      ["이익", sale.realCost != null ? `${won(card.price.mid - sale.realCost)} (${pct(open.draft.marginRate)})` : pct(open.draft.marginRate)],
    ] as const;
  });
  const sourceImages = $derived.by(() => {
    if (!open) return [];
    const urls = open.draft.sections.filter((s) => s.kind === "image").flatMap((s) => s.body.split("\n").map((u) => u.trim()).filter(Boolean));
    return [...new Set(urls)].slice(0, 8);
  });
  const specNames = Object.fromEntries(SPEC_FIELDS.map((f) => [f.key, f.label]));
  const specLines = $derived.by(() => {
    if (!open) return [];
    return Object.entries(open.preview.spec).filter(([k, v]) => k !== "extra" && typeof v === "string" && v).map(([k, v]) => `${specNames[k] ?? k} · ${v}`);
  });
  const detailBlocks = $derived(open?.edit.content.filter((c) => c.lines.length) ?? []);

  const srcdoc = (html: string) =>
    `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><body style="margin:0;background:#fff">${html}</body>`;

  function choose(row: DraftListRow) {
    selected = row.id;
    rejecting = false;
    chip = "";
    actMsg = null;
  }

  async function approve() {
    if (!card) return;
    busy = "approve";
    actMsg = null;
    const res = await decideDraft(card.id, "approve", "화면에 보인 문구·상표·이미지 사용권·법무·KC 요약에 동의");
    busy = null;
    if (!res.ok) {
      actMsg = { bad: true, text: res.reason };
      return;
    }
    actMsg = {
      bad: false,
      text: "승인을 기록했습니다. 쿠팡 등록은 이 화면에서 하지 않습니다. 기존 등록 화면에서 이어 합니다.",
      href: `${resolve("/review")}/${encodeURIComponent(card.id)}`,
    };
    await invalidate("app:desk");
  }

  async function reject() {
    if (!card) return;
    busy = "reject";
    actMsg = null;
    const note = chip || "이유 없음";
    const res = await decideDraft(card.id, "reject", note);
    busy = null;
    if (!res.ok) {
      actMsg = { bad: true, text: res.reason };
      return;
    }
    actMsg = { bad: false, text: chip ? `거절을 기록했습니다 · ${chip}` : "이유 없이 거절을 기록했습니다." };
    rejecting = false;
    chip = "";
    await invalidate("app:desk");
  }
</script>

<div class="desk">
  {#if !data.queue.ok}
    <EmptyState kind="fetch-failed" title="검수 대기를 읽지 못했습니다" reason={data.queue.reason} onretry={() => void invalidate("app:desk")} />
  {:else}
    <div class="summary" aria-label="오늘 요약">
      {#each summary as item (item.label)}
        <div>
          <span class="k">{item.label}</span>
          <b class="num">{item.n.toLocaleString("ko-KR")}</b>
        </div>
      {/each}
      <div>
        <span class="k">추천 키워드</span>
        <b class="num">—</b>
        <span class="hint">키워드 수는 직접 찾기에서 봅니다</span>
      </div>
    </div>

    <div class="queue-head">
      <h2>승인 대기 · {rows.length.toLocaleString("ko-KR")}건{data.limit ? ` / 상위 ${data.limit}` : ""}</h2>
      <button type="button" class="drop-toggle" aria-expanded={dropsOpen} onclick={() => (dropsOpen = !dropsOpen)}>
        {dropsOpen ? "▾" : "▸"} 탈락/보류 { (dropped?.rows.length ?? 0).toLocaleString("ko-KR") }건
      </button>
    </div>
    {#if !data.dropped.ok}
      <p class="hint" role="alert">자동 탈락 목록을 읽지 못했습니다 — {data.dropped.reason}</p>
    {:else if dropsOpen}
      {#if data.dropped.rows.length === 0}
        <p class="hint">자동 탈락이 없습니다.</p>
      {:else}
        <ul class="drops">
          {#each data.dropped.rows as row (row.id)}
            <li>{row.title} · {row.reviewExcerpt ?? "사유 기록이 목록에 없습니다"}</li>
          {/each}
        </ul>
      {/if}
    {/if}

    {#if rows.length === 0}
      <p class="hint">승인 대기 초안이 없습니다. AI 검수가 끝난 초안이 여기 올라옵니다. 접힌 초안은 위 자동 탈락 줄에만 있습니다.</p>
    {:else}
      <div class="cards">
        {#each rows as row (row.id)}
          {@const b = basisView(row.priceBasis)}
          <button type="button" class="card" class:on={row.id === selected} aria-pressed={row.id === selected} onclick={() => choose(row)}>
            <span class="top">
              {#if row.heroImage}
                <img src={imgSrc(row.heroImage)} alt="" width="64" height="64" />
              {:else}
                <span class="ph">사진 없음</span>
              {/if}
              <span>
                <span class="name">{row.title}</span>
                <span class="hint">키워드 · {row.keyword}</span>
              </span>
            </span>
            <span class="nums">
              <span>판매가 <b class="num">{won(row.price.mid)}</b></span>
              <span>매입 <b class="num">{won(row.supplyCost)}</b></span>
              <span>마진 <b class="num">{pct(row.marginRateAtPrice ?? row.marginRate)}</b></span>
              <span class="badge" class:warn={b.tone === "warn"}>{b.label}</span>
            </span>
            {#if bulletsFor(row).length}
              <ul>
                {#each bulletsFor(row) as line (line)}<li>{line}</li>{/each}
              </ul>
            {:else}
              <p class="hint">고른 이유 기록이 없습니다. 카드를 열면 초안 메모를 다시 봅니다.</p>
            {/if}
          </button>
        {/each}
      </div>

      <section class="panel" aria-label="최종본 확인">
        <h2>최종본 확인{card ? ` · ${card.title}` : ""}</h2>
        {#if !open}
          <p class="hint">{detail && !detail.ok ? detail.reason : "최종본을 읽는 중입니다."}</p>
        {:else if card && basis}
          <div class="split">
            <div>
              <h3>가격 계산</h3>
              {#each priceLines as [k, v] (k)}
                <p class="line"><span>{k}</span><span class="num">{v}</span></p>
              {/each}
              {#if !open.draft.evidence.pricing?.expected}
                <p class="hint">수수료·배송비 줄은 이 초안에 가격 계산 내역이 있을 때만 나옵니다. 없는 줄을 채우지 않습니다.</p>
              {/if}
            </div>
            <div>
              <h3>시장 가격 <span class="badge" class:warn={basis.tone === "warn"}>{basis.label}</span></h3>
              <p class="hint">{basis.fallback}</p>
              {#if offers.length === 0}
                <p class="hint">{EXACT_OFFERS_EMPTY}</p>
              {:else}
                <p class="hint">{open.exactOffers?.length ? "배송비를 포함한 확인 가격입니다." : `아래는 저장된 기존 시장 근거입니다. ${EXACT_OFFERS_EMPTY}`}</p>
                <ul class="offers">
                  {#each offers as offer, i (`${offer.url ?? offer.title}-${i}`)}
                    <li>
                      <span>{offer.where} · {offer.seller}</span>
                      <span class="num"><b>{won(offer.price + (offer.ship ?? 0))}</b> ({won(offer.price)}{offer.ship === null ? " · 배송비 모름" : ` + 배송 ${won(offer.ship)}`})</span>
                      <span class="hint">
                        {#if offer.url}<a href={offer.url} target="_blank" rel="noopener noreferrer">{offer.url}</a>{:else}링크 없음{/if}
                        · {offer.match}{offer.at ? ` · 확인 ${formatAsOf(offer.at).text}` : ""}
                      </span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </div>

          <div class="block">
            <h3>고른 이유</h3>
            {#if panelReasons.length === 0}
              <p class="hint">AI가 고른 이유 3줄이 아직 없습니다.</p>
            {:else}
              <ul>{#each panelReasons as line (line)}<li>{line}</li>{/each}</ul>
            {/if}
            <h3>AI가 검사하고 고친 것</h3>
            <p class="hint">{AI_FIXES_EMPTY}</p>
          </div>

          <div class="split compare">
            <div>
              <h3>원본 · 도매처</h3>
              <p class="name">{open.draft.title}</p>
              <p class="hint">{open.draft.supplySource} · 매입 {won(open.draft.supplyCost)} · <a href={open.draft.supplyUrl} target="_blank" rel="noopener noreferrer">매입 원문</a></p>
              <div class="imgs">
                {#each sourceImages as url (url)}
                  <img src={imgSrc(url)} alt="" width="56" height="56" />
                {:else}
                  <p class="hint">원본 사진이 없습니다.</p>
                {/each}
              </div>
              <h3>사양</h3>
              {#if specLines.length === 0}
                <p class="hint">읽어 둔 사양이 없습니다.</p>
              {:else}
                <ul>{#each specLines as line (line)}<li>{line}</li>{/each}</ul>
              {/if}
            </div>
            <div>
              <h3>쿠팡 상세페이지 미리보기</h3>
              <p class="hint">등록에 쓰는 것과 같은 초안 HTML입니다. 저장하지 않습니다.</p>
              {#if detailBlocks.length}
                <ul class="blocks">
                  {#each detailBlocks as block (block.block)}
                    <li><span>{block.label}</span><span>{block.lines.join(" / ")}{block.from === "agent" || block.from === "generated" ? " · AI 작성" : block.from === "human" ? " · 사람 작성" : ""}</span></li>
                  {/each}
                </ul>
              {/if}
              <iframe title="{open.draft.title} 상세페이지 미리보기" sandbox="allow-popups" srcdoc={srcdoc(open.preview.html)}></iframe>
            </div>
          </div>

          <div class="decide">
            <ul class="comps">
              {#each compliance as item (item.label)}
                <li><b class:known={item.known}>{item.known ? "기록" : "모름"} · {item.label}</b> <span>{item.note}</span></li>
              {/each}
            </ul>
            <p class="hint">승인하면 위에 보인 문구·상표·이미지 사용권·법무·KC 요약에 동의한 것으로 기록됩니다. 이 단계에서는 쿠팡에 올리지 않습니다. 등록은 승인 뒤 기존 등록 화면에서 이어 합니다.</p>
            <div class="actions">
              <Button kind="primary" busy={busy === "approve"} busyLabel="승인 기록 중" disabled={busy !== null} onclick={() => void approve()}>승인하고 등록</Button>
              <Button kind="secondary" disabled={busy !== null} onclick={() => (rejecting = !rejecting)}>거절</Button>
            </div>
            {#if rejecting}
              <div class="chips">
                <span class="hint">이유 (선택)</span>
                {#each REJECT_REASONS as reason (reason)}
                  <button type="button" class:on={chip === reason} onclick={() => (chip = reason)}>{reason}</button>
                {/each}
                <button type="button" class="quiet" disabled={busy !== null} onclick={() => { chip = ""; void reject(); }}>이유 없이 거절</button>
                <Button kind="secondary" busy={busy === "reject"} busyLabel="거절 기록 중" disabled={busy !== null || chip === ""} onclick={() => void reject()}>이 이유로 거절</Button>
              </div>
            {/if}
            {#if actMsg}
              <p class="msg" class:bad={actMsg.bad} role="status">{actMsg.text}{#if actMsg.href} <a href={actMsg.href}>등록 화면에서 이어하기</a>{/if}</p>
            {/if}
          </div>
        {/if}
      </section>
    {/if}
  {/if}
</div>

<style>
  .desk {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
    min-width: 0;
  }
  .summary {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .summary > div {
    flex: 1 1 120px;
    padding: 8px 12px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .k, .hint {
    color: var(--ink-3);
    font-size: 0.75rem;
  }
  .hint {
    margin: 0;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .summary b {
    display: block;
    font-size: 1.5rem;
  }
  .queue-head {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: baseline;
  }
  h2, h3 {
    margin: 0;
    font-size: 1.125rem;
  }
  h3 {
    font-size: 1rem;
  }
  .drop-toggle, .chips button, .quiet {
    border: 0;
    background: none;
    color: var(--ink-2);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .drops, .cards ul, .offers, .blocks, .comps {
    margin: 0;
    padding-left: 18px;
  }
  .drops {
    color: var(--ink-2);
    font-size: 0.875rem;
  }
  .cards {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .card {
    flex: 1 1 280px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .card.on {
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .card:focus-visible, .chips button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .top {
    display: flex;
    gap: 10px;
    min-width: 0;
  }
  img, .ph {
    width: 64px;
    height: 64px;
    flex: none;
    border-radius: 6px;
    object-fit: cover;
    background: var(--fill, var(--hover));
  }
  .ph {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    font-size: 0.75rem;
  }
  .name {
    font-weight: 700;
  }
  .nums {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 0.875rem;
  }
  .badge {
    border: var(--line);
    border-radius: 6px;
    padding: 1px 6px;
    color: var(--ok);
    font-size: 0.75rem;
  }
  .badge.warn {
    color: var(--warn);
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding-top: 8px;
    border-top: var(--line);
  }
  .split {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
  }
  .split > div {
    flex: 1 1 280px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .line {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin: 0;
    font-size: 0.875rem;
  }
  .offers li, .blocks li, .comps li {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: space-between;
    margin: 4px 0;
    font-size: 0.875rem;
  }
  .imgs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .imgs img {
    width: 56px;
    height: 56px;
  }
  iframe {
    width: 100%;
    height: 420px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: #fff;
  }
  .decide {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 16px;
    border-top: var(--line);
  }
  .comps {
    list-style: none;
    padding: 0;
  }
  .comps b {
    color: var(--ink-2);
  }
  .comps b.known {
    color: var(--ok);
  }
  .actions, .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .chips button.on {
    color: var(--accent-strong);
    font-weight: 700;
  }
  .msg {
    margin: 0;
  }
  .msg.bad {
    color: var(--danger);
  }
  @media (max-width: 767.98px) {
    .card, .split > div {
      flex-basis: 100%;
    }
    iframe {
      height: 320px;
    }
    .actions :global(button), .actions :global(a) {
      flex: 1 1 100%;
    }
  }
</style>
