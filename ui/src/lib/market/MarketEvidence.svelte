<script lang="ts">
  import type { Snippet } from "svelte";
  import type { CallFail } from "../api/client";
  import type { GoogleShoppingRes } from "../api/contract/google";
  import type { MarketBundleRow, MarketEvidence, MarketSupplySide } from "../api/contract/market";
  import { searchGoogleShopping } from "../api/market";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import { linkLabel, mallText, pricePosition, shippingText, soldBadge, totalText } from "./evidence";

  /**
   * 시장 근거 패널 — 등록 화면(RegisterPanel) · SKU 상세(BuyCompare) · 초안 검수가 같은 컴포넌트를 쓴다(계약 contract/market.ts).
   * ① 판매가 근거 한 줄 ② 국내 판매처 표 ③ 해외 최저가 ④ 위탁·사입 나란히 ⑤ 묶음 원가표.
   * 🔴 모름·기록 없음을 숨기지 않는다(빈칸·0 금지). 표는 가로 스크롤 상자 안에서만 넘친다(페이지 전체 가로 스크롤 금지).
   * bundle 이 있으면(등록 화면) 그 시장 줄에 [이 묶음으로 수량 설정] — 수량·판매가를 폼에 채울 뿐 사람이 고칠 수 있다.
   */
  let {
    evidence,
    myPrice = null,
    bundle = null,
    overseasAction,
    onrematch = null,
    rematching = false,
    rematchHref = null,
    googleTitle = null,
  }: {
    evidence: MarketEvidence;
    /** 내 판매가를 바꿔 볼 때(등록 화면 입력가). null 이면 evidence.sale.myPrice */
    myPrice?: number | null;
    bundle?: { market: "supply" | "dome"; blocked: (units: number) => string | null; apply: (units: number, price: number) => void } | null;
    /** 해외 칸의 행동(SKU 화면 [해외 교차 확인]) */
    overseasAction?: Snippet;
    /** 판매 흔적 미확인일 때 다시 대조(SKU 화면 match 라우트) */
    onrematch?: (() => void) | null;
    rematching?: boolean;
    /** 초안 화면 — 다시 대조할 SKU 상세 주소 */
    rematchHref?: string | null;
    /** 우리 상품명 — 있으면 [구글 쇼핑에서 찾기](외부 호출 · 무료 크레딧 1)를 보인다. 같은 상품 후보를 가르는 기준이다 */
    googleTitle?: string | null;
  } = $props();

  // 구글 쇼핑 — 버튼을 눌러야 부른다(Bright Data 월 무료 크레딧을 네이버 시세 수집과 나눠 쓴다)
  let google = $state<GoogleShoppingRes | CallFail | null>(null);
  let googleBusy = $state(false);
  let googleQuery = $state("");
  $effect(() => {
    // 상품이 바뀌면 검색어를 그 상품명으로 되돌리고 이전 결과를 비운다
    googleQuery = googleTitle ?? "";
    google = null;
  });
  async function findOnGoogle() {
    if (!googleTitle || !googleQuery.trim()) return;
    googleBusy = true;
    google = await searchGoogleShopping({ query: googleQuery.trim(), title: googleTitle });
    googleBusy = false;
  }

  const uid = $props.id();
  const sale = $derived(evidence.sale);
  const position = $derived(pricePosition(myPrice ?? sale.myPrice, sale.range));
  const num = new Intl.NumberFormat("ko-KR");
  const won = (n: number | null) => (n === null ? "—" : `${num.format(Math.round(n))}원`);
  const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
  const judgeTone = $derived(sale.judgement === "추천" ? "ok" : sale.judgement === "비추천" ? "bad" : "warn");
  const sides = $derived(evidence.supply ? [evidence.supply.supply, evidence.supply.dome] : []);
  const rowsOf = (s: MarketSupplySide): MarketBundleRow[] => (evidence.supply ? evidence.supply.bundles[s.market] : []);
</script>

<section class="mkt" aria-labelledby="{uid}-t">
  <h3 id="{uid}-t">시장 근거 <span class="sub">국내 판매처 · 판매가 근거 · 해외 최저가 · 위탁/사입 · 묶음 원가</span></h3>

  <!-- ① 판매가 근거 한 줄 -->
  <div class="sale">
    <p class="jline {judgeTone}"><b>판매가 근거</b><span>{sale.basisLabel}</span></p>
    <p class="fine">판정 {sale.judgement} — {sale.reason}</p>
    {#if position}<p class="fine">{position}</p>{:else if sale.range === null}<p class="fine">시장 가격대 — 국내 가격 표본이 없어 모릅니다</p>{/if}
    {#if sale.rematch}
      <div class="warnline" role="note">
        <Icon name="alert" size={16} />
        <span>{sale.rematch.text}</span>
        {#if sale.rematch.action}
          {#if onrematch}
            <Button kind="secondary" busy={rematching} busyLabel="대조 중… 30~90초" onclick={() => onrematch?.()}>시장가 대조</Button>
          {:else if rematchHref}
            <a href={rematchHref}>SKU 상세 열기</a>
          {/if}
        {/if}
      </div>
    {/if}
  </div>

  <!-- ② 국내 판매처 표 -->
  <div class="part">
    <h4>국내 판매처 <span class="sub">같은 상품 먼저 · 가격은 상품가(배송비 제외) · ● = 판매가 판정에 쓴 행</span></h4>
    {#if evidence.sellersNote}<p class="fine">{evidence.sellersNote}</p>{/if}
    {#if evidence.sellers.length > 0}
      <div class="scroll">
        <table class="sellers">
          <thead>
            <tr><th class="l">구분</th><th class="l">판매몰</th><th class="l">상품명</th><th>가격</th><th>배송비</th><th>합계</th><th class="l">리뷰 · 판매 흔적</th><th class="l">링크</th></tr>
          </thead>
          <tbody>
            {#each evidence.sellers as r, i (i)}
              {@const b = soldBadge(r)}
              <tr class:used={r.usedForPrice} class:same={r.role === "same"}>
                <td class="l nowrap">{#if r.usedForPrice}<span class="dot" title="판매가 판정에 쓴 행">●</span> {/if}{r.role === "same" ? "같은 상품" : "같은 종류"}</td>
                <td class="l" class:muted={r.mall === null}>{mallText(r)}</td>
                <td class="l name">{r.title}</td>
                <td class="num">{won(r.price)}</td>
                <td class="num" class:muted={r.shippingFee === null}>{shippingText(r)}</td>
                <td class="num" class:muted={r.total === null}>{totalText(r)}</td>
                <td class="l nowrap"><span class="chip {b.tone}">{b.text}</span> <span class="sub">{b.count}</span></td>
                <td class="l nowrap">
                  {#if r.link}<a href={r.link.url} target="_blank" rel="noopener noreferrer">{linkLabel(r.link.linkKind)}</a>{:else}<span class="sub">열 곳 없음</span>{/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>

  {#if googleTitle}
    <!-- ②-b 구글 쇼핑 — 대표님(2026-09-26): "구글에 검색하면 판매 목록이 다 뜬다" -->
    <div class="part">
      <h4>구글 쇼핑 <span class="sub">버튼을 눌러야 조회 · Bright Data 무료 크레딧 1 사용(네이버 시세 수집과 같은 월 5,000 · 다 쓰면 멈춤)</span></h4>
      <div class="gq">
        <input aria-label="구글 쇼핑 검색어" bind:value={googleQuery} maxlength="100" />
        <Button kind="secondary" busy={googleBusy} busyLabel="구글 쇼핑 조회 중… 10~40초" disabled={!googleQuery.trim()} onclick={() => void findOnGoogle()}>{google?.ok ? "다시 찾기" : "구글 쇼핑에서 찾기"}</Button>
      </div>
      {#if google && !google.ok}
        <p class="bad" role="alert">구글 쇼핑 조회 실패 — {google.reason}</p>
      {:else if google?.ok}
        <p class="fine">
          같은 상품 후보 {google.items.filter((i) => i.kind === "same").length}건 · 비슷한 상품 {google.items.filter((i) => i.kind === "related").length}건{google.unrelated ? ` · 관련 없는 결과 ${google.unrelated}건 뺌` : ""}{google.dropped ? ` · 가격 없는 결과 ${google.dropped}건 뺌` : ""} · 남은 무료 크레딧 {num.format(google.remaining)}회 · 구글은 배송비를 주지 않습니다
        </p>
        {#if google.items.length > 0}
          <div class="scroll">
            <table class="sellers">
              <thead>
                <tr><th class="l">구분</th><th class="l">판매몰</th><th class="l">상품명</th><th>가격</th><th>배송비</th><th class="l">리뷰</th><th class="l">링크</th></tr>
              </thead>
              <tbody>
                {#each google.items as g, i (i)}
                  <tr>
                    <td class="l">{g.kind === "same" ? "같은 상품 후보" : "비슷한 상품"}</td>
                    <td class="l">{g.mall ?? "모름"}</td>
                    <td class="l name">{g.title}</td>
                    <td>{won(g.price)}</td>
                    <td>모름</td>
                    <td class="l">{g.reviewCount === null ? "모름" : `${num.format(g.reviewCount)}건`}</td>
                    <td class="l">{#if g.url}<a href={g.url} target="_blank" rel="noopener noreferrer">구글에서 보기</a>{:else}없음{/if}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <p class="fine">우리 상품과 비슷한 구글 쇼핑 결과가 없습니다 — 검색어를 줄여 다시 찾아보십시오</p>
        {/if}
      {/if}
    </div>
  {/if}

  <!-- ③ 해외 최저가 -->
  <div class="part">
    <h4>해외 최저가 <span class="sub">{evidence.overseas?.origin === "crosscheck" ? "이 상품명으로 교차 확인 · 참고용(원가로 쓰지 않음)" : "초안을 만들 때 모은 후보 · 같은 물건인지 미확인"}</span></h4>
    {#if overseasAction}<div class="row">{@render overseasAction()}</div>{/if}
    {#if evidence.overseas}
      {#if evidence.overseas.note}<p class="fine">{evidence.overseas.note}</p>{/if}
      {#if evidence.overseas.rows.length > 0}
        <div class="scroll">
          <table class="ovs">
            <thead><tr><th class="l">플랫폼</th><th class="l">상품명</th><th>수입원가</th><th>최소 주문</th><th class="l">링크</th></tr></thead>
            <tbody>
              {#each evidence.overseas.rows as o, i (i)}
                <tr>
                  <td class="l nowrap"><span class="site">{o.platform}</span></td>
                  <td class="l name">{o.title ?? "이름 기록 없음"}</td>
                  <td class="num">{won(o.landedCost)}{#if o.priceNote}<br /><span class="sub">{o.priceNote}</span>{/if}</td>
                  <td class="num" class:muted={o.moq === null}>{o.moq ?? (o.moqRecorded ? "모름" : "기록 없음")}</td>
                  <td class="l nowrap">{#if o.url}<a href={o.url} target="_blank" rel="noopener noreferrer">상품 열기</a>{:else}<span class="sub">주소 없음</span>{/if}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {/if}
  </div>

  <!-- ④ 위탁·사입 나란히 -->
  <div class="part">
    <h4>위탁 · 사입 <span class="sub">같은 상품번호를 두 시장에서</span></h4>
    {#if !evidence.supply}
      {#if evidence.supplyNote}<p class="fine">{evidence.supplyNote}</p>{/if}
      <p class="links">
        <a href={evidence.supplyLinks.supply} target="_blank" rel="noopener noreferrer">위탁(도매매) 원문</a> ·
        <a href={evidence.supplyLinks.dome} target="_blank" rel="noopener noreferrer">사입(도매꾹) 원문</a>
      </p>
    {:else}
      <div class="sides">
        {#each sides as s (s.market)}
          <article class="side" class:cur={s.current} aria-label={s.label}>
            <p class="sh">
              <b>{s.label}</b>
              {#if s.current}<span class="chip cur">지금 매입 시장</span>{/if}
              <span class="chip {s.available ? 'ok' : 'bad'}">{s.available ? "살 수 있음" : "살 수 없음"}</span>
            </p>
            {#if s.reason}<p class="bad">{s.reason}</p>{/if}
            <dl>
              <div><dt>공급가</dt><dd class="num">{s.unitPrice === null ? "모름" : `${won(s.unitPrice)} / 개`}{#if s.tiers.length > 1}<br /><span class="sub">{s.tiers.map((t) => `${t.qty}개↑ ${won(t.price)}`).join(" · ")}</span>{/if}</dd></div>
              <div><dt>최소 주문</dt><dd class="num">{s.moq === null ? "모름" : `${s.moq}개`}{#if s.initialCapital !== null} <span class="sub">초기 발주금 {won(s.initialCapital)}</span>{/if}</dd></div>
              <div><dt>배송</dt><dd>{#if s.shipping}<span class:warn={s.shipping.unknown !== null}>{s.shipping.text}</span><br /><span class="sub raw" title={s.shipping.raw}>원문 {s.shipping.raw}</span>{:else}<span class="muted">모름(조회 실패)</span>{/if}</dd></div>
              <div><dt>손익분기</dt><dd class="num">{won(s.breakEven)} <span class="sub">1개 · 최소마진 {Math.round(s.minMarginRate * 100)}%</span></dd></div>
              {#if s.atSale}
                <div><dt>판매가 {won(s.atSale.price)}</dt><dd class="num">개당 {won(s.atSale.marginUnit)} · {pct(s.atSale.marginRate)} <span class="chip {s.atSale.pass ? 'ok' : 'bad'}">{s.atSale.pass ? "최소마진 이상" : "최소마진 미달"}</span></dd></div>
              {/if}
            </dl>
            <p class="links"><a href={s.url} target="_blank" rel="noopener noreferrer">{s.market === "supply" ? "도매매에서 열기" : "도매꾹에서 열기"}</a></p>
          </article>
        {/each}
      </div>
    {/if}
  </div>

  <!-- ⑤ 묶음 원가표 -->
  {#if evidence.supply}
    {@const sup = evidence.supply}
    <div class="part">
      <h4>묶음 원가 <span class="sub">고객 한 주문에 N개 — 위탁은 공급사 배송비 한 번 · 사입은 입고 배송비 몫 + 출고 택배비 {won(sup.outboundShippingFee)}(설정에서 수정)</span></h4>
      <p class="fine">
        {#if sup.marketUnit}시장 개당가 {won(sup.marketUnit.price)} — {sup.marketUnit.label} · 추천 = 최소마진가 ≤ 시장 개당가 × N{:else}{sup.marketUnitReason}{/if}
      </p>
      {#each sides as s (s.market)}
        <div class="scroll">
          <table class="bundle">
            <caption>{s.label}{bundle && bundle.market !== s.market ? " — 참고(등록은 초안의 매입 시장 줄로)" : ""}</caption>
            <thead>
              <tr><th>묶음</th><th>매입 수량</th><th>상품 원가</th><th>배송</th><th>1건 원가</th><th>개당 원가</th><th>최소마진가</th><th class="l">시장가 대비</th>{#if bundle && bundle.market === s.market}<th class="l">등록</th>{/if}</tr>
            </thead>
            <tbody>
              {#each rowsOf(s) as r (r.units)}
                {@const block = bundle && bundle.market === s.market ? (r.suggestedPrice !== null ? bundle.blocked(r.units) : sup.marketUnit === null ? "시장 판매가 근거가 없어 판매가를 채우지 않습니다 — 직접 정하십시오" : "최소마진가를 계산할 수 없어 판매가를 채울 수 없습니다") : null}
                <tr class:rec={r.recommended === true}>
                  <td class="num"><b>{r.units}개</b>{#if r.recommended === true}<br /><span class="chip ok">추천</span>{/if}</td>
                  <td class="num">{r.buyQty}개</td>
                  <td class="num">{won(r.goodsCost)}</td>
                  <td class="num">{won(r.shipping)}</td>
                  <td class="num">{won(r.totalCost)}</td>
                  <td class="num">{won(r.perUnit)}</td>
                  <td class="num">{won(r.minMarginPrice)}</td>
                  <td class="l"><span class:bad={r.recommended === false}>{r.vsMarket}</span><br /><span class="sub">{r.note}</span></td>
                  {#if bundle && bundle.market === s.market}
                    <td class="l">
                      <Button kind="quiet" disabled={block !== null} onclick={() => r.suggestedPrice !== null && bundle.apply(r.units, r.suggestedPrice)}>이 묶음으로 수량 설정</Button>
                      <br /><span class="sub" class:bad={block !== null}>{block ?? `수량 ${r.units}개 · 판매가 ${won(r.suggestedPrice)}(고칠 수 있음)`}</span>
                    </td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/each}
    </div>
  {/if}
</section>

<style>
  .mkt {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  h4 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  .part,
  .sale {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .sub,
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .fine,
  .links {
    margin: 0;
  }
  .links {
    font-size: 13px;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .warn {
    color: var(--warn);
  }
  .muted {
    color: var(--ink-3);
  }
  .jline {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .jline.bad {
    color: var(--danger);
  }
  .jline.warn {
    color: var(--warn);
  }
  .warnline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-icon) var(--sp-1);
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .warnline span {
    flex: 1 1 240px;
    min-width: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    align-items: center;
  }
  /* 표 — 좁은 화면에서는 이 상자만 가로로 넘긴다(페이지 전체 가로 스크롤 금지) */
  .scroll {
    max-width: 100%;
    overflow-x: auto;
  }
  /* 구글 쇼핑 검색어 + 버튼 */
  .gq {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    align-items: center;
  }
  .gq input {
    flex: 1 1 220px;
    min-width: 0;
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  table.sellers {
    min-width: 820px;
  }
  table.ovs {
    min-width: 560px;
  }
  table.bundle {
    min-width: 860px;
  }
  caption {
    padding: 4px 0;
    text-align: left;
    font-size: 13px;
    font-weight: 600;
  }
  th,
  td {
    padding: 6px 8px;
    text-align: right;
    vertical-align: top;
  }
  th {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
    white-space: nowrap;
  }
  tbody tr {
    border-top: var(--line);
  }
  tr.used td {
    background: var(--hover);
  }
  tr.rec td {
    background: var(--ok-tint);
  }
  .l {
    text-align: left;
  }
  .nowrap {
    white-space: nowrap;
  }
  .name {
    min-width: 200px;
    max-width: 320px;
  }
  .dot {
    color: var(--ink);
  }
  .chip,
  .site {
    display: inline-block;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
    font-weight: 600;
    white-space: nowrap;
  }
  .chip.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .chip.bad {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .chip.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .chip.cur {
    border: 1px solid var(--select-line);
  }
  .sides {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 10px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .side.cur {
    border: 2px solid var(--select-line);
  }
  .sh {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    margin: 0;
    font-size: 14px;
  }
  dl {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    font-size: 13px;
  }
  dl div {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr);
    gap: 6px;
  }
  dt {
    color: var(--ink-3);
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .raw {
    overflow-wrap: anywhere;
  }
  @media (max-width: 767.98px) {
    .sides {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
