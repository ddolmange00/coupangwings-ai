<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { SkuMatchRes } from "$lib/api/contract/skus";
  import type { CallFail } from "$lib/api/client";
  import { imgSrc } from "$lib/api/drafts";
  import { matchSku } from "$lib/api/skus";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import { GATE_LEVEL_LABEL, SALE_BASIS_WORD, costWarning, percent, saleJudgeView, vsMinText, won } from "$lib/sourcing/format";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import VerdictBadge from "$lib/ui/VerdictBadge.svelte";
  import BuyCompare from "$lib/sku/BuyCompare.svelte";
  import OverseasSkuView from "$lib/sku/OverseasSkuView.svelte";
  import type { PageProps } from "./$types";

  /**
   * S5 SKU 상세(국내 도매) — 이 값에 사서 이 값에 팔면 남는가, 등록해도 되는가(A-5 S5).
   * 결론 줄(판매 근거가 · 매입가 · 손익분기 · 개당 마진·마진율 · 최소마진 · 근거 수준) → 매입 · 판매 근거 · 등록 가능 점검 → [등록 준비].
   * 🔴 광고비 항목 0(C-8). 마진 옆에는 늘 판매가 근거 수준.
   */
  let { data }: PageProps = $props();
  const ok = $derived(data.res?.ok ? data.res : null);
  const s = $derived(ok?.sku ?? null);
  const ov = $derived(data.overseas?.ok ? data.overseas : null);
  $effect(() => {
    const r = data.overseas ?? data.res;
    setPage("SKU 상세", r?.ok ? r.asOf : null, r && !r.ok ? r.reason : "");
  });

  let matching = $state(false);
  let matchRes = $state<SkuMatchRes | CallFail | null>(null);
  async function runMatch() {
    matching = true;
    matchRes = await matchSku(data.origin, data.no, data.keyword);
    matching = false;
    if (matchRes.ok) await invalidate("app:sku");
  }
  const VERDICT_TEXT = { matched: "같은 상품 찾음", ambiguous: "애매함 — 사람이 확인", no_match: "같은 상품 없음" } as const;
  // 법무 차단이면 판매 판정은 참고로만(format.ts saleJudgeView) · 원가 미확인은 경고 줄로(숨기지 않는다)
  const jv = $derived(s ? saleJudgeView(s.judge, s.legal.blocked) : null);
  // 미확인 사유(costNote)는 매입 칸 "원가 근거" 에 있으므로 경고 줄에는 싣지 않는다(같은 문장 반복 방지)
  const costWarn = $derived(s ? costWarning(s.costConfirmed) : null);
</script>

{#if data.overseas && !data.overseas.ok}
  <EmptyState kind="fetch-failed" title="해외 SKU 를 읽지 못했습니다" reason={data.overseas.reason} onretry={() => void invalidate("app:sku")} />
{:else if ov}
  <OverseasSkuView initial={ov.sku} />
{:else if data.res && !data.res.ok}
  <EmptyState kind="fetch-failed" title="SKU 를 읽지 못했습니다" reason={data.res.reason} onretry={() => void invalidate("app:sku")} />
{:else if s}
  <div class="s5">
    <div class="nav"><Button kind="quiet" icon="chevron-left" href={resolve("/sourcing/skus")}>후보 SKU</Button>{#if s.keyword}<Button kind="quiet" href="{resolve('/sourcing')}/k/{encodeURIComponent(s.keyword)}">키워드 {s.keyword}</Button>{/if}</div>

    <header class="head">
      {#if s.image}<img src={imgSrc(s.image)} alt="" width="96" height="96" loading="lazy" decoding="async" />{:else}<span class="noimg">사진 없음</span>{/if}
      <div class="ht">
        <p class="meta">
          {#if s.route}<span class="route">{s.route}</span>{/if}
          {s.buyVia} · {s.origin === "dome" ? "도매꾹" : "도매매"} {s.no} · <a href={s.sourceUrl} target="_blank" rel="noopener noreferrer">원문</a>
        </p>
        <h2 class="title">{s.title}</h2>
        <p class="verdict">
          <VerdictBadge verdict={s.verdict} />
          {#if jv?.badge}<VerdictBadge verdict={jv.badge} />{/if}
          <span>{s.legal.blocked ? `법무 차단 — ${s.legal.summary}` : s.verdictReason}</span>
        </p>
      </div>
    </header>

    <section class="conclusion" aria-label="결론">
      <div class="big">
        <span class="lbl">개당 마진</span>
        <span class="key num">{won(s.marginUnit)}</span>
        <span class="rate num">{percent(s.marginRate, 1)}</span>
      </div>
      <dl class="facts">
        <div><dt>판매 근거</dt><dd><b>{SALE_BASIS_WORD[s.judge.basis]}</b> · {s.judge.price === null ? "—" : won(s.judge.price)}{s.judge.sampleN !== null ? ` · 표본 ${s.judge.sampleN}건` : ""}</dd></div>
        <div><dt>원가</dt><dd class="num">{s.costConfirmed ? won(s.cost) : "원가 미확인"}</dd></div>
        <div><dt>최소마진가</dt><dd class="num">{won(s.judge.minMarginPrice)}</dd></div>
        <div><dt>손익분기</dt><dd class="num">{won(s.breakEven)}</dd></div>
        <div><dt>최소마진</dt><dd>{Math.round(s.minMarginRate * 100)}%({s.buyVia}) {#if vsMinText(s.vsMin)}{@const v = vsMinText(s.vsMin)}<span class:below={v?.below}>{v?.text}</span>{/if}</dd></div>
      </dl>
      <p class="fine">{s.judge.basisLabel}</p>
      {#if s.judge.samples.length}<p class="fine">같은 종류 대표 상품: {s.judge.samples.map((x) => `${x.title} ${won(x.price)}`).join(" · ")}</p>{/if}
      {#if jv}<p class="judge {jv.tone}">{jv.badge ? `판정 ${jv.badge} — ` : ""}{jv.text}</p>{/if}
      {#if costWarn}<p class="warnline" role="note"><Icon name="alert" size={16} />{costWarn}</p>{/if}
      <details class="calculation">
        <summary>마진 계산 내역과 적용 조건</summary>
        {#if s.judge.calculation}
          <dl class="facts col">
            {#each s.judge.calculation.lines as line (line.label)}
              <div><dt>{line.label}</dt><dd class="num">{won(line.amount)}</dd></div>
            {/each}
            <div><dt>공헌이익</dt><dd class="num"><b>{won(s.judge.calculation.margin)} · {percent(s.judge.calculation.marginRate, 1)}</b></dd></div>
          </dl>
        {:else}<p>판매가 또는 원가 근거가 부족해 마진을 확정하지 않았습니다.</p>{/if}
        <ul>{#each s.judge.assumptions ?? [] as note (note)}<li>{note}</li>{/each}</ul>
      </details>
    </section>

    <div class="grid">
      <section class="block" aria-labelledby="buy-title">
        <h3 id="buy-title">매입</h3>
        <dl class="facts col">
          <div><dt>방식</dt><dd>{s.buyVia}{s.origin === "dome" ? " — 미리 사서 재고로" : " — 주문마다 발주, 재고 부담 없음"}</dd></div>
          <div><dt>원가</dt><dd class="num">{s.costConfirmed ? won(s.cost) : "원가 미확인"}</dd></div>
          {#if s.costNote}<div><dt>원가 근거</dt><dd>{s.costNote}</dd></div>{/if}
          {#if s.moq !== null}<div><dt>MOQ · 초기금</dt><dd class="num">{s.moq}개 · {won(s.initialCapital)}</dd></div>{/if}
          <div><dt>배송비</dt><dd class="num">{won(s.shippingFee)} · {s.shippingBearer === "P" ? "선불(셀러 부담)" : "착불"}</dd></div>
          <div><dt>재고 · 옵션</dt><dd class="num">{s.inventory.toLocaleString("ko-KR")}개 · {s.optionCount}가지</dd></div>
        </dl>
        {#if s.tiers.length > 1}
          <p class="fine">계단가: {s.tiers.map((t) => `${t.qty}개 이상 ${won(t.price)}`).join(" · ")}</p>
        {/if}
      </section>

      <section class="block" aria-labelledby="sale-title">
        <h3 id="sale-title">판매 근거</h3>
        {#if s.matches.length === 0}
          <p class="fine">아직 시장가 대조 전 — 손익분기만 압니다.</p>
        {:else}
          <ul class="list">
            {#each s.matches as m, i (i)}
              <li>
                <b>{m.verdict === "matched" ? "같은 상품" : m.verdict === "ambiguous" ? "애매" : "없음"}</b>
                {m.source ?? ""} {m.title ?? ""} {m.price !== null ? `· ${won(m.price)}` : ""}{m.similarity !== null ? ` · 유사도 ${m.similarity.toFixed(2)}` : ""}
                <span class="sub">{m.date}{m.keyword ? ` · ${m.keyword}` : ""}</span>
                {#if m.note}<span class="sub"> — {m.note}</span>{/if}
              </li>
            {/each}
          </ul>
        {/if}
        <div class="row">
          <Button kind="secondary" busy={matching} busyLabel="대조 중… 30~90초" onclick={() => void runMatch()}>{s.matches.length ? "다시 대조" : "시장가 대조"}</Button>
          <span class="fine">시장가 검색에서 같은 상품을 찾아 저장합니다(외부 조회)</span>
        </div>
        {#if matchRes}
          <p class="msg" class:bad={!matchRes.ok} role="status">
            {#if !matchRes.ok}대조 실패 — {matchRes.reason}{:else}{VERDICT_TEXT[matchRes.verdict]}{matchRes.marketPrice ? ` · ${won(matchRes.marketPrice)}` : ""}{matchRes.note ? ` — ${matchRes.note}` : ""}{matchRes.persistWarning ? ` · 저장 실패: ${matchRes.persistWarning}` : ""}{/if}
          </p>
        {/if}
      </section>

      <section class="block" aria-labelledby="chk-title">
        <h3 id="chk-title">등록 가능 점검</h3>
        <ul class="checks">
          <li class:no={s.legal.blocked}><span class="mk">{s.legal.blocked ? "막힘" : s.legal.hits.length ? "확인" : "통과"}</span><b>법무</b><span>{s.legal.hits.length ? s.legal.hits.map((h) => `${GATE_LEVEL_LABEL[h.level]} · ${h.label}`).join(" / ") : s.legal.summary}</span></li>
          <li class="warn"><span class="mk">확인</span><b>KC 인증</b><span>{s.certReason}</span></li>
          <li class:no={!s.modelUsable}><span class="mk">{s.modelUsable ? "통과" : "막힘"}</span><b>모델명</b><span>{s.modelUsable ? s.model : "도매꾹 모델명이 쓸 수 없는 값 — 등록 화면에서 직접 넣어야 합니다"}</span></li>
          <li class:no={!s.imageReusable}><span class="mk">{s.imageReusable ? "통과" : "막힘"}</span><b>이미지 사용권</b><span>{s.imageReusable ? "외부 마켓 사용 허용" : "허용 안 함 — 자체 이미지 필요"}</span></li>
          <li class:no={s.inventory <= 0}><span class="mk">{s.inventory > 0 ? "통과" : "막힘"}</span><b>재고</b><span>{s.inventory.toLocaleString("ko-KR")}개</span></li>
          {#if s.difficulty}<li><span class="mk">참고</span><b>난이도</b><span>{s.difficulty.level}{s.difficulty.reasons.length ? ` — ${s.difficulty.reasons.join(" · ")}` : ""}</span></li>{/if}
        </ul>
        <!-- 🔴 [등록 준비]는 판매 판정·재고·이미지 점검으로는 막지 않는다(대표님 2026-09-24) — 경고로 보이고 쿠팡 등록 게이트가 다시 본다.
             법무 차단만 서버가 주소를 비운다(registerHref null + registerDisabledReason). -->
        <div class="row">
          {#if s.registerHref}
            <Button kind="primary" href={`${resolve("/")}${s.registerHref.slice(1)}`}>등록 준비</Button>
            <span class="fine">이 상품으로 초안을 만들어 검수로 보냅니다 — 승인 전에는 올라가지 않습니다</span>
          {:else}
            <Button kind="primary" disabled>등록 준비</Button>
            <span class="fine">{s.registerDisabledReason ?? "서버가 등록 준비 주소도 사유도 주지 않았습니다"}</span>
          {/if}
        </div>
        {#if jv?.badge && jv.badge !== "추천"}<p class="judge {jv.tone}">판정 {jv.badge} — {jv.text}</p>{/if}
        <!-- 법무 차단이면 서버가 같은 문장을 비활성 사유와 blockReason 둘 다에 싣는다 — 버튼 옆에 한 번만(해결 가능한 "등록 전 확인" 으로 읽히지 않게) -->
        {#if s.blockReason && s.blockReason !== s.registerDisabledReason}<p class="bad">등록 전 확인: {s.blockReason}</p>{/if}
      </section>
    </div>
    <BuyCompare origin={s.origin} no={s.no} title={s.title} market={s.marketEvidence} onrematch={() => void runMatch()} rematching={matching} />
    <p class="fine">확인 {formatAsOf(ok!.asOf).text} · 광고 집행 시 마진은 싣지 않습니다(입찰가는 수익성 증거일 뿐 — C-8)</p>
  </div>
{/if}

<style>
  .calculation { margin-top: 16px; }
  .calculation summary { cursor: pointer; min-height: 44px; align-content: center; font-weight: 600; }
  .calculation summary:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
  .calculation ul { padding-inline-start: 20px; line-height: 1.6; max-width: 75ch; }
  .calculation li + li { margin-top: 8px; }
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
    display: inline-block;
    margin-right: 4px;
    padding: 0 6px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--ink);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .title {
    margin: 0;
    font-size: var(--fs-section);
    font-weight: 700;
  }
  .verdict {
    display: flex;
    gap: var(--sp-1);
    align-items: center;
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .conclusion {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-3);
    padding: var(--sp-2) 0;
    border-top: var(--line);
    border-bottom: var(--line);
  }
  .conclusion .fine {
    flex-basis: 100%;
  }
  .big {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1);
  }
  .lbl {
    color: var(--ink-2);
    font-size: 13px;
  }
  /* 역할 "핵심 숫자": 개당 마진 */
  .key {
    font-size: 22px;
    font-weight: 700;
  }
  .rate {
    font-weight: 600;
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-3);
    margin: 0;
    font-size: 13px;
  }
  .facts.col {
    flex-direction: column;
  }
  .facts div {
    display: flex;
    gap: 6px;
  }
  .facts dt {
    color: var(--ink-3);
    min-width: 72px;
  }
  .facts dd {
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-3);
    align-items: start;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .fine,
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .below,
  .bad {
    color: var(--danger);
    font-weight: 600;
  }
  .bad {
    margin: 0;
    font-size: 13px;
  }
  .msg {
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  /* 판정 줄 — 결론 칸의 판정어 + 사유. 법무 차단이면 흐리게(참고) */
  .judge {
    flex-basis: 100%;
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .judge.bad {
    color: var(--danger);
    font-weight: 600;
  }
  .judge.warn {
    color: var(--warn);
  }
  .judge.muted {
    color: var(--ink-3);
  }
  .warnline {
    display: flex;
    flex-basis: 100%;
    align-items: flex-start;
    gap: var(--sp-icon);
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .msg.bad {
    color: var(--danger);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .list,
  .checks {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .list li {
    padding: 6px 0;
    border-top: var(--line);
  }
  .list li:first-child {
    border-top: 0;
  }
  .checks li {
    display: grid;
    grid-template-columns: 36px 80px minmax(0, 1fr);
    gap: 6px;
    padding: 5px 6px;
    border-top: var(--line);
  }
  .checks li:first-child {
    border-top: 0;
  }
  .mk {
    color: var(--ok);
    font-weight: 700;
  }
  .checks li.no {
    background: var(--danger-tint);
  }
  .checks li.no .mk {
    color: var(--danger);
  }
  .checks li.warn .mk {
    color: var(--warn);
  }
  @media (max-width: 1023.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
