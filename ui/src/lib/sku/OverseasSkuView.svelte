<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { OverseasModeView, OverseasSku } from "$lib/api/contract/skus";
  import { DEFAULT_OUTBOUND_DAYS, SOURCING_MODE_LABEL, type OverseasMode } from "$lib/api/contract/overseas";
  import { createOverseasDraft, fetchOverseasMarket, fetchOverseasSku } from "$lib/api/skus";
  import { imgSrc } from "$lib/api/drafts";
  import { formatAsOf } from "$lib/shell/time";
  import { GATE_LEVEL_LABEL, SALE_BASIS_WORD, percent, saleJudgeView, won } from "$lib/sourcing/format";
  import Button from "$lib/ui/Button.svelte";
  import VerdictBadge from "$lib/ui/VerdictBadge.svelte";

  /**
   * S5 해외 SKU 상세 — 이 해외 상품을 국내에 새로 올리면 남는가, 어떤 방식(사입·구매대행)으로 올릴까(CP-28 · 대표님 2026-10-10 두 방식 모두).
   * ① 운영자 입력: 국내 동일상품(주소·판매가·리뷰 수 — 판매가 근거) + 원가 재료(배대지·운임·통관·입고 수량 …).
   * ② 방식별 원가 분해(줄마다 확인·가정·미확인)·판정·추천가를 나란히 → 고른 방식으로 [초안 만들기](검수 큐로 · 승인 전에는 올라가지 않는다).
   * 🔴 판매가 근거는 운영자가 같은 물건이라고 확인한 국내 상품뿐이다 — 국내 키워드 시세는 참고 분포(다른 물건이 섞인다).
   * 🔴 [판정 다시 계산]은 저장 없이 계산만(외부 호출 0 — 환율은 받아 둔 표). [초안 만들기]는 환율이 없으면 한 번 받는다.
   */
  let { initial }: { initial: OverseasSku } = $props();
  let fresh = $state<OverseasSku | null>(null);
  const s = $derived(fresh ?? initial);
  const o = $derived(s.opportunity);

  // 운영자 입력 — 빈 칸 = 모름(0 으로 채우지 않는다)
  const form = $state({
    sameUrl: "",
    samePrice: "",
    sameReviews: "",
    sameShip: "",
    sameTitle: "",
    platformShipping: "",
    forwarderKrw: "",
    forwarderName: "",
    weightKg: "",
    unitsPerOrder: "1",
    taxBearer: "customer" as "customer" | "seller",
    vatBasis: "full_sale" as "full_sale" | "agency_fee",
    orderQty: "",
    freightKrw: "",
    customsFeeKrw: "",
    inboundKrw: "",
    outboundShipKrw: "",
    stockQty: "",
    proxyDays: String(DEFAULT_OUTBOUND_DAYS.overseas_proxy),
    stockDays: String(DEFAULT_OUTBOUND_DAYS.overseas_stock),
    kcMarked: false,
  });
  let mode = $state<OverseasMode>("overseas_proxy");
  const sameReady = $derived(/^https?:\/\//i.test(form.sameUrl.trim()) && Number(form.samePrice) > 0);

  function params(): Record<string, string> {
    const q: Record<string, string> = {};
    const put = (k: string, v: string) => {
      if (v.trim() !== "") q[k] = v.trim();
    };
    put("sameUrl", form.sameUrl);
    put("samePrice", form.samePrice);
    put("sameReviews", form.sameReviews);
    put("sameShip", form.sameShip);
    put("sameTitle", form.sameTitle);
    put("platformShipping", form.platformShipping);
    put("forwarderKrw", form.forwarderKrw);
    put("unitsPerOrder", form.unitsPerOrder);
    if (form.taxBearer === "seller") q.taxBearer = "seller";
    if (form.vatBasis === "agency_fee") q.vatBasis = "agency_fee";
    put("orderQty", form.orderQty);
    put("freightKrw", form.freightKrw);
    put("customsFeeKrw", form.customsFeeKrw);
    put("inboundKrw", form.inboundKrw);
    put("outboundShipKrw", form.outboundShipKrw);
    return q;
  }
  const n = (v: string): number | null => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

  let busy = $state(false);
  let err = $state<string | null>(null);
  async function market(refresh: boolean) {
    busy = true;
    err = null;
    const r = await fetchOverseasMarket(s.platform, s.id, s.keyword, refresh);
    busy = false;
    if (r.ok) fresh = r.sku;
    else err = r.reason;
  }
  let judging = $state(false);
  let judgeErr = $state<string | null>(null);
  async function rejudge() {
    judging = true;
    judgeErr = null;
    const r = await fetchOverseasSku(s.platform, s.id, s.keyword, undefined, params());
    judging = false;
    if (r.ok) fresh = { ...r.sku, market: r.sku.market ?? s.market };
    else judgeErr = r.reason;
  }
  let drafting = $state(false);
  let draftMsg = $state<{ ok: boolean; text: string; id: string | null } | null>(null);
  async function makeDraft() {
    drafting = true;
    draftMsg = null;
    const r = await createOverseasDraft(s.platform, s.id, s.keyword, {
      mode,
      same: { url: form.sameUrl.trim(), price: Number(form.samePrice), reviewCount: n(form.sameReviews), shippingFee: n(form.sameShip), title: form.sameTitle.trim() || null },
      inputs: {
        platformShipping: n(form.platformShipping),
        forwarderKrw: n(form.forwarderKrw),
        forwarderName: form.forwarderName.trim() || null,
        weightKg: n(form.weightKg),
        unitsPerOrder: n(form.unitsPerOrder) ?? 1,
        taxBearer: form.taxBearer,
        vatBasis: form.vatBasis,
        orderQty: n(form.orderQty),
        freightKrw: n(form.freightKrw),
        customsFeeKrw: n(form.customsFeeKrw),
        inboundKrw: n(form.inboundKrw),
        outboundShipKrw: n(form.outboundShipKrw),
        stockQty: n(form.stockQty),
        outboundDays: n(mode === "overseas_proxy" ? form.proxyDays : form.stockDays) ?? DEFAULT_OUTBOUND_DAYS[mode],
        kcMarked: form.kcMarked,
      },
    });
    drafting = false;
    draftMsg = r.ok ? { ok: true, text: r.note, id: r.draftId } : { ok: false, text: r.reason, id: null };
  }
  const local = (v: number | null) => (v === null ? "미표기" : `${s.currency} ${v.toLocaleString("ko-KR")}`);
  const MODES: OverseasMode[] = ["overseas_proxy", "overseas_stock"];
  const modeView = (m: OverseasMode): OverseasModeView | null => o?.modes?.[m] ?? null;
  const TAG_CLASS = { 확인: "t-ok", 가정: "t-warn", 미확인: "t-bad" } as const;
</script>

<div class="s5">
  <div class="nav">
    <Button kind="quiet" href={resolve("/sourcing/skus")}>후보 SKU</Button>
    <Button kind="quiet" href="{resolve('/sourcing')}/k/{encodeURIComponent(s.keyword)}">키워드 {s.keyword}</Button>
  </div>

  <header class="head">
    {#if s.image}<img src={imgSrc(s.image)} alt="" width="96" height="96" loading="lazy" decoding="async" />{:else}<span class="noimg">사진 없음</span>{/if}
    <div class="ht">
      <p class="meta">
        <span class="route">신규등록</span> 해외 · {s.platformLabel} {s.id}{#if s.url} · <a href={s.url} target="_blank" rel="noopener noreferrer">원문</a>{/if}
      </p>
      <h2 class="title">{s.title}</h2>
      <p class="fine">
        현지가 {local(s.priceOriginal)}{s.priceKrw !== null ? ` (참고 환산 ${won(s.priceKrw)})` : ""} · 판매처 배송비 {local(s.shippingOriginal)} · MOQ {s.moq ?? "미표기"} ·
        {s.seller || "판매자 —"}{s.rating !== null ? ` ★${s.rating}` : ""}{s.reviewCount !== null ? ` (${s.reviewCount})` : ""} · 발견 키워드 "{s.keyword}" · 마지막 {formatAsOf(s.lastSeen).text}{s.sourceNote ? ` · ${s.sourceNote}` : ""}
      </p>
    </div>
  </header>

  <section class="block card" aria-labelledby="in-title">
    <h3 id="in-title">국내 동일상품 · 원가 재료 <span class="sub">판매가 근거는 같은 물건이라고 확인한 국내 상품뿐입니다 — 리뷰 1건 이상이어야 판매가로 씁니다</span></h3>
    <div class="grid3">
      <label class="f wide"><span>국내 동일상품 주소</span><input type="url" placeholder="https://www.coupang.com/vp/products/…" bind:value={form.sameUrl} /></label>
      <label class="f"><span>판매가(원)</span><input inputmode="numeric" bind:value={form.samePrice} /></label>
      <label class="f"><span>리뷰 수 <span class="opt">모르면 비움</span></span><input inputmode="numeric" bind:value={form.sameReviews} /></label>
      <label class="f"><span>배송비(원) <span class="opt">무료 0</span></span><input inputmode="numeric" bind:value={form.sameShip} /></label>
      <label class="f"><span>상품명 <span class="opt">선택 · 법무 판정·카테고리 추천에 씀</span></span><input bind:value={form.sameTitle} /></label>
      <label class="f"><span>판매처 배송비({s.currency}) <span class="opt">비우면 스냅샷 값</span></span><input inputmode="decimal" placeholder={s.shippingOriginal === null ? "미표기" : String(s.shippingOriginal)} bind:value={form.platformShipping} /></label>
    </div>
    <div class="cols">
      <fieldset>
        <legend>구매대행 — 주문마다 해외에서 산다</legend>
        <div class="grid2">
          <label class="f"><span>배대지 요금(원, 주문 1건)</span><input inputmode="numeric" bind:value={form.forwarderKrw} /></label>
          <label class="f"><span>무게(kg) <span class="opt">참고</span></span><input inputmode="decimal" bind:value={form.weightKg} /></label>
          <label class="f"><span>배송대행업체 이름 <span class="opt">위탁 고지 수탁자</span></span><input bind:value={form.forwarderName} /></label>
          <label class="f"><span>주문 1건 개수</span><input inputmode="numeric" bind:value={form.unitsPerOrder} /></label>
          <label class="f"><span>한도 초과 관·부가세</span>
            <select bind:value={form.taxBearer}><option value="customer">구매자가 통관 때 냄</option><option value="seller">판매자 부담(관부가세 포함 판매)</option></select>
          </label>
          <label class="f"><span>매출 부가세 기준</span>
            <select bind:value={form.vatBasis}><option value="full_sale">판매가 전체 과세(보수)</option><option value="agency_fee">대행수수료만 과세(세무 확인 후)</option></select>
          </label>
          <label class="f"><span>출고 소요일 <span class="opt">기본 10일 · 가정</span></span><input inputmode="numeric" bind:value={form.proxyDays} /></label>
          <label class="check"><input type="checkbox" bind:checked={form.kcMarked} /><span>제품·포장에 KC 표시가 있다(도안·번호 고지 필요)</span></label>
        </div>
      </fieldset>
      <fieldset>
        <legend>사입 — 미리 사서 들여와 국내 재고로 판다</legend>
        <div class="grid2">
          <label class="f"><span>발주 수량 <span class="opt">MOQ {s.moq ?? "?"} 미만이면 MOQ</span></span><input inputmode="numeric" bind:value={form.orderQty} /></label>
          <label class="f"><span>국제 운임(원, 로트)</span><input inputmode="numeric" bind:value={form.freightKrw} /></label>
          <label class="f"><span>통관수수료(원, 로트)</span><input inputmode="numeric" bind:value={form.customsFeeKrw} /></label>
          <label class="f"><span>국내 입고 운송(원, 로트)</span><input inputmode="numeric" bind:value={form.inboundKrw} /></label>
          <label class="f"><span>국내 출고 택배(원, 개당)</span><input inputmode="numeric" bind:value={form.outboundShipKrw} /></label>
          <label class="f"><span>입고 수량 <span class="opt">0 이면 등록 안 됨</span></span><input inputmode="numeric" bind:value={form.stockQty} /></label>
          <label class="f"><span>출고 소요일 <span class="opt">기본 2일 · 가정</span></span><input inputmode="numeric" bind:value={form.stockDays} /></label>
        </div>
      </fieldset>
    </div>
    <div class="row">
      <Button kind="secondary" busy={judging} busyLabel="계산 중…" onclick={() => void rejudge()}>판정 다시 계산</Button>
      <span class="fine">저장하지 않고 두 방식의 원가·판정을 다시 냅니다(외부 조회 없음)</span>
    </div>
    {#if judgeErr}<p class="bad" role="alert">계산 실패 — {judgeErr}</p>{/if}
  </section>

  {#if o?.modes}
    <section class="modes" aria-label="방식별 원가·판정">
      {#each MODES as m (m)}
        {@const v = modeView(m)}
        {#if v}
          {@const jv = saleJudgeView(v.judge, s.legal.blocked)}
          <div class="mode" class:on={mode === m}>
            <label class="mhead"><input type="radio" name="mode" value={m} bind:group={mode} /><b>{SOURCING_MODE_LABEL[m]}</b>{#if jv.badge}<VerdictBadge verdict={jv.badge} />{/if}</label>
            <dl class="facts">
              <div><dt>{m === "overseas_proxy" ? "주문 1건 원가" : "개당 원가"}</dt><dd class="num">{won(v.costKrw)}</dd></div>
              <div><dt>판매가 근거</dt><dd>{SALE_BASIS_WORD[v.judge.basis]} {v.judge.price !== null ? won(v.judge.price) : ""}</dd></div>
              <div><dt>최소마진가</dt><dd class="num">{won(v.judge.minMarginPrice)}</dd></div>
              <div><dt>추천 판매가</dt><dd class="num">{v.pricing?.salePrice != null ? won(v.pricing.salePrice) : "없음 — 직접 정함"}{v.pricing?.expected ? ` · 마진 ${won(v.pricing.expected.margin)} (${percent(v.pricing.expected.marginRate, 1)})` : ""}</dd></div>
              {#if v.deMinimis}<div><dt>소액면세</dt><dd>{v.deMinimis.status === "exempt" ? "면제" : v.deMinimis.status === "taxable" ? "과세" : "판정 불가"} · 상품가 {v.deMinimis.goodsUsd !== null ? `USD ${v.deMinimis.goodsUsd.toFixed(2)}` : "USD 모름"} / 한도 USD {v.deMinimis.limitUsd}{v.deMinimis.maxUnitsWithinLimit !== null ? ` · 한 주문 ${v.deMinimis.maxUnitsWithinLimit}개까지` : ""}</dd></div>{/if}
              {#if v.lot}<div><dt>로트 · 운전자본</dt><dd class="num">{v.lot.qty.toLocaleString("ko-KR")}개 · {won(v.lot.workingCapitalKrw)} <span class="sub">수입부가세 {won(v.lot.vatPrepayKrw)} 포함</span></dd></div>{/if}
            </dl>
            <p class="judge {jv.tone}">{jv.text}</p>
            <table class="lines">
              <tbody>
                {#each v.breakdown as l (l.key)}
                  <tr class:ref={!l.inCost}><td>{l.label}<span class="sub">&nbsp;— {l.note}</span></td><td class="num">{l.amountKrw ? won(l.amountKrw) : ""}</td><td><span class="tag {TAG_CLASS[l.tag]}">{l.tag}</span></td></tr>
                {/each}
              </tbody>
            </table>
            {#if v.warnings.length}<ul class="warns">{#each v.warnings as w (w)}<li>{w}</li>{/each}</ul>{/if}
          </div>
        {/if}
      {/each}
    </section>
  {:else}
    <p class="fine">방식별 판정이 아직 없습니다 — [판정 다시 계산]을 누르십시오.</p>
  {/if}

  <div class="grid">
    <section class="block" aria-labelledby="mk-title">
      <h3 id="mk-title">국내 시장 분포 <span class="sub">"{s.keyword}" 키워드 표본 — 참고(판매가 근거 아님)</span></h3>
      {#if s.market && o}
        <div class="dist">
          {#each [["하위", o.marketLow], ["25%", o.marketP25], ["중앙", o.marketMedian], ["75%", o.marketP75], ["상위", o.marketHigh]] as const as [l, v] (l)}
            <div><span class="sub">{l}</span><b class="num">{won(v)}</b></div>
          {/each}
        </div>
        <p class="fine">표본 {o.marketSampleN}건 · 판매흔적 있는 것 {o.soldSampleN}건 · {formatAsOf(s.market.collectedAt).text} 조회</p>
        <ul class="attempts">{#each s.market.attempts as a (a.platform)}<li class:bad={!a.ok}>{a.platform} {a.ok ? `${a.itemCount}건` : `실패 — ${a.reason}`}</li>{/each}</ul>
        {#if o.priceGapWarning}<p class="warnbox" role="alert">국내 시장 중앙값이 수입원가의 {o.priceGapRatio?.toFixed(1)}배입니다 — 번역·상품군 불일치 가능. 사람이 확인하십시오.</p>{/if}
      {:else}
        <p class="fine">아직 조회 전입니다 — 동일상품을 찾을 때 참고하십시오.</p>
      {/if}
      <div class="row">
        <Button kind="secondary" {busy} busyLabel="국내 시세 조회 중… 10~60초" onclick={() => void market(Boolean(s.market))}>{s.market ? "국내 시세 다시 조회" : "국내 시세 조회"}</Button>
        <span class="fine">네이버·쿠팡(외부 조회 · 6시간 캐시)</span>
      </div>
      {#if err}<p class="bad" role="alert">국내 시세 조회 실패 — {err}</p>{/if}
    </section>

    <section class="block" aria-labelledby="chk-title">
      <h3 id="chk-title">등록 가능 점검</h3>
      <ul class="checks">
        <li class:no={s.legal.blocked}><span class="mk">{s.legal.blocked ? "막힘" : s.legal.hits.length ? "확인" : "통과"}</span><b>법무</b><span>{s.legal.hits.length ? s.legal.hits.map((h) => `${GATE_LEVEL_LABEL[h.level]} · ${h.label}`).join(" / ") : s.legal.summary}</span></li>
        <li class="warn"><span class="mk">확인</span><b>KC·전파</b><span>{mode === "overseas_proxy" ? "구매대행 — 별표13 특례 품목만 KC 없이 가능, 어린이제품은 불가(초안을 만들 때 방식별로 다시 판정합니다)" : "사입 — 판매자가 수입자라 KC 대상이면 인증·신고번호가 있어야 등록됩니다"}</span></li>
        <li class="warn"><span class="mk">확인</span><b>사진 사용권</b><span>해외 판매처 사진은 사용 허가 근거가 없습니다 — 등록 때 사람이 확인합니다</span></li>
      </ul>
      <div class="row">
        <Button kind="primary" busy={drafting} busyLabel="초안 만드는 중…" disabled={!sameReady || s.legal.blocked} onclick={() => void makeDraft()}>{SOURCING_MODE_LABEL[mode]} 초안 만들기</Button>
        <span class="fine">{s.registerDisabledReason ?? (!sameReady ? "국내 동일상품 주소와 판매가를 넣어야 만듭니다" : "검수 큐(사람이 볼 차례)로 갑니다 — 승인 전에는 올라가지 않습니다")}</span>
      </div>
      {#if draftMsg}
        <p class="msg" class:bad={!draftMsg.ok} role="status">
          {draftMsg.ok ? "" : "초안을 만들지 못했습니다 — "}{draftMsg.text}
          {#if draftMsg.id}<Button kind="quiet" onclick={() => void goto(`${resolve("/review")}/${encodeURIComponent(draftMsg!.id!)}`)}>초안 열기</Button>{/if}
        </p>
      {/if}
    </section>
  </div>
</div>

<style>
  .s5 {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1200px;
  }
  .nav {
    display: flex;
    gap: 4px;
    margin-left: -8px;
  }
  .head {
    display: flex;
    gap: var(--sp-2);
    align-items: flex-start;
  }
  .head img,
  .noimg {
    flex: none;
    width: 96px;
    height: 96px;
    border-radius: var(--radius-md);
    object-fit: cover;
  }
  .noimg {
    display: flex;
    align-items: center;
    justify-content: center;
    border: var(--line);
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .ht {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .meta {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .route {
    margin-right: 4px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .title {
    margin: 0;
    font-size: var(--fs-title);
    line-height: var(--lh-title);
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .opt {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .card {
    padding: 12px 16px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .grid3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-1);
  }
  .grid2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-1);
  }
  .cols {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  fieldset {
    margin: 0;
    padding: 8px 12px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
    min-width: 0;
  }
  legend {
    padding: 0 4px;
    font-size: 13px;
    font-weight: 700;
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
    font-weight: 600;
    min-width: 0;
  }
  .f.wide {
    grid-column: 1 / -1;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    grid-column: 1 / -1;
  }
  input:not([type="radio"]):not([type="checkbox"]),
  select {
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    font-weight: 400;
    min-width: 0;
  }
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .modes {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .mode {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px;
    border: var(--line);
    border-radius: var(--radius-md);
    min-width: 0;
  }
  .mode.on {
    border: 2px solid var(--accent);
    padding: 11px 15px;
  }
  .mhead {
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 15px;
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
    min-width: 88px;
  }
  dd {
    margin: 0;
  }
  .judge {
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .judge.bad {
    color: var(--danger);
  }
  .judge.warn {
    color: var(--warn);
  }
  .judge.muted {
    color: var(--ink-3);
  }
  .lines {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .lines td {
    padding: 4px 4px;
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
  .warns {
    margin: 0;
    padding-inline-start: 18px;
    font-size: 12px;
    color: var(--ink-2);
  }
  .warnbox {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-3);
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
  }
  .dist {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    border-top: var(--line);
    border-bottom: var(--line);
  }
  .dist div {
    display: flex;
    flex-direction: column;
    padding: 8px 0;
    font-size: 14px;
  }
  .attempts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: var(--fs-aux);
    color: var(--ink-2);
  }
  .attempts .bad {
    font-size: var(--fs-aux);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .msg {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .checks {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .checks li {
    display: grid;
    grid-template-columns: 48px 96px 1fr;
    gap: 8px;
    padding: 8px 0;
    border-top: var(--line);
  }
  .mk {
    font-weight: 700;
    color: var(--ok);
  }
  .checks li.warn .mk {
    color: var(--warn);
  }
  .checks li.no .mk {
    color: var(--danger);
  }
  @media (max-width: 1023.98px) {
    .modes,
    .cols,
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 767.98px) {
    .grid3,
    .grid2 {
      grid-template-columns: minmax(0, 1fr);
    }
    .checks li {
      grid-template-columns: 44px 1fr;
    }
    .checks li span:last-child {
      grid-column: 1 / -1;
    }
    .dist {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
</style>
