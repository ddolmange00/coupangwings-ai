<script lang="ts">
  import { resolve } from "$app/paths";
  import type { OverseasSku } from "$lib/api/contract/skus";
  import { fetchOverseasMarket } from "$lib/api/skus";
  import { imgSrc } from "$lib/api/drafts";
  import { formatAsOf } from "$lib/shell/time";
  import { GATE_LEVEL_LABEL, percent, won } from "$lib/sourcing/format";
  import Button from "$lib/ui/Button.svelte";

  /**
   * S5 해외 SKU 상세 — 이 해외 상품 자체를 국내에 신규등록하면 남는가(동일 SKU 매칭이 아니다).
   * 결론 줄(추천 판매가 · 수입원가 · 해외 최소마진가 · 예상 마진율) → 국내 시장 분포 · 수입원가 내역 · 등록 가능 점검.
   * 🔴 진입은 읽기만 — 국내 시세는 [국내 시세 조회](네이버·쿠팡, 6시간 캐시). 가격 격차가 크면 오역·다른 상품군 경고, 자동 등록 보류.
   */
  let { initial }: { initial: OverseasSku } = $props();
  let fresh = $state<OverseasSku | null>(null);
  const s = $derived(fresh ?? initial);
  const o = $derived(s.opportunity);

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
  const VIABILITY: Record<string, string> = { strong: "강함", viable: "가능", watch: "관찰 — 표본·판매흔적 부족", uncompetitive: "경쟁력 없음", floor_only: "하한가만" };
  const local = (v: number | null) => (v === null ? "미표기" : `${s.currency} ${v.toLocaleString("ko-KR")}`);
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
      <p class="fine">동일 SKU 를 찾는 화면이 아닙니다 — 이 해외 상품을 국내에 새로 올렸을 때의 사업성입니다. 발견 키워드 "{s.keyword}" · 처음 {formatAsOf(s.firstSeen).text} · 마지막 {formatAsOf(s.lastSeen).text}{s.sourceNote ? ` · ${s.sourceNote}` : ""}</p>
    </div>
  </header>

  {#if !o}
    <section class="conclusion" aria-label="결론">
      <p>국내 시세를 아직 조회하지 않아 사업성을 모릅니다. 매입은 {local(s.priceOriginal)}{s.priceKrw !== null ? `(참고 환산 ${won(s.priceKrw)})` : ""}입니다.</p>
      <div class="row">
        <Button kind="primary" {busy} busyLabel="국내 시세 조회 중… 10~60초" onclick={() => void market(false)}>국내 시세 조회</Button>
        <span class="fine">네이버·쿠팡에서 "{s.keyword}" 시장 가격대를 읽습니다(외부 조회 · 6시간 캐시)</span>
      </div>
      {#if err}<p class="bad" role="alert">국내 시세 조회 실패 — {err}</p>{/if}
    </section>
  {:else}
    <section class="conclusion" aria-label="결론">
      <div class="big">
        <span class="lbl">추천 판매가</span>
        <span class="key num">{won(o.suggestedPrice)}</span>
        <span class="rate num">마진 {percent(o.marginRate, 1)} · {won(o.marginKrw)}</span>
      </div>
      <dl class="facts">
        <div><dt>수입원가</dt><dd class="num">{won(o.landedCostKrw)}{o.shippingMissing ? " (하한)" : ""}</dd></div>
        <div><dt>해외 {Math.round(o.minMarginRate * 100)}% 최소마진가</dt><dd class="num">{won(o.floorPrice)}</dd></div>
        <div><dt>시장 판단</dt><dd>{VIABILITY[o.viability] ?? o.viability}</dd></div>
        <div><dt>자동 등록 준비</dt><dd><span class="st" class:ok={o.autoReady} class:no={!o.autoReady}>{o.autoReady ? "가능" : "보류"}</span></dd></div>
      </dl>
      <p class="fine">{o.note}</p>
      {#if o.priceGapWarning}
        <p class="warnbox" role="alert">국내 시장 중앙값이 수입원가의 {o.priceGapRatio?.toFixed(1)}배입니다 — 번역·상품군 불일치 가능. 사람이 확인하기 전에는 자동 등록 준비에서 뺍니다.</p>
      {/if}
    </section>

    <div class="grid">
      <section class="block" aria-labelledby="mk-title">
        <h3 id="mk-title">국내 시장 분포 <span class="sub">"{s.keyword}" — 신규등록 판매가를 잡는 문맥</span></h3>
        <div class="dist">
          {#each [["하위", o.marketLow], ["25%", o.marketP25], ["중앙", o.marketMedian], ["75%", o.marketP75], ["상위", o.marketHigh]] as const as [l, v] (l)}
            <div><span class="sub">{l}</span><b class="num">{won(v)}</b></div>
          {/each}
        </div>
        <p class="fine">표본 {o.marketSampleN}건 · 판매흔적 있는 것 {o.soldSampleN}건{#if s.market} · {formatAsOf(s.market.collectedAt).text} 조회{/if}</p>
        {#if s.market}
          <ul class="attempts">{#each s.market.attempts as a (a.platform)}<li class:bad={!a.ok}>{a.platform} {a.ok ? `${a.itemCount}건` : `실패 — ${a.reason}`}</li>{/each}</ul>
        {/if}
        <div class="row">
          <Button kind="secondary" {busy} busyLabel="다시 조회 중…" onclick={() => void market(true)}>국내 시세 다시 조회</Button>
        </div>
        {#if err}<p class="bad" role="alert">국내 시세 조회 실패 — {err}</p>{/if}
      </section>

      <section class="block" aria-labelledby="cost-title">
        <h3 id="cost-title">수입원가 내역</h3>
        <dl class="facts col">
          <div><dt>현지가</dt><dd class="num">{local(s.priceOriginal)}{s.fxRate ? ` · 환율 ${s.fxRate.toLocaleString("ko-KR")}` : ""}</dd></div>
          <div><dt>환산 상품가</dt><dd class="num">{won(o.priceKrw)}</dd></div>
          <div><dt>국제배송</dt><dd class="num">{o.shippingMissing ? "미표기 — 원가는 하한" : won(o.shippingKrw)}</dd></div>
          <div><dt>관세</dt><dd class="num">{won(o.dutyKrw)}</dd></div>
          <div><dt>수입부가세(선납)</dt><dd class="num">{won(o.vatPrepayKrw)} <span class="sub">원가 아님 — 매입세액 공제</span></dd></div>
          <div><dt>MOQ · 판매자</dt><dd>{s.moq ?? "미표기"} · {s.seller || "—"}{s.rating !== null ? ` · ★${s.rating}` : ""}{s.reviewCount !== null ? ` (${s.reviewCount})` : ""}</dd></div>
        </dl>
      </section>
    </div>
  {/if}

  <section class="block" aria-labelledby="chk-title">
    <h3 id="chk-title">등록 가능 점검</h3>
    <ul class="checks">
      <li class:no={s.legal.blocked}><span class="mk">{s.legal.blocked ? "막힘" : s.legal.hits.length ? "확인" : "통과"}</span><b>법무</b><span>{s.legal.hits.length ? s.legal.hits.map((h) => `${GATE_LEVEL_LABEL[h.level]} · ${h.label}`).join(" / ") : s.legal.summary}</span></li>
      <li class="warn"><span class="mk">확인</span><b>KC·전파 인증</b><span>해외 직수입은 수입자가 인증 책임을 집니다 — 전기·무선·어린이 제품이면 등록 전에 인증번호가 있어야 합니다</span></li>
      <li class="warn"><span class="mk">확인</span><b>등록 경로</b><span>해외 상품은 도매 초안이 없어 이 화면에서 바로 등록하지 않습니다 — 국내 공급처를 찾으면 그 SKU 에서 등록 준비</span></li>
    </ul>
  </section>
</div>

<style>
  .s5 {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 1100px;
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
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .conclusion {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .conclusion p {
    margin: 0;
  }
  .big {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
  }
  .lbl {
    color: var(--ink-2);
    font-size: 13px;
  }
  .key {
    font-size: 22px;
    font-weight: 700;
  }
  .rate {
    color: var(--ink-2);
    font-size: 14px;
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-3);
    margin: 0;
    font-size: 13px;
  }
  .facts div {
    display: flex;
    gap: 6px;
  }
  .facts.col {
    flex-direction: column;
  }
  dt {
    color: var(--ink-3);
  }
  dd {
    margin: 0;
  }
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .st.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .st.no {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .warnbox {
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
  @media (max-width: 767.98px) {
    .grid {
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
