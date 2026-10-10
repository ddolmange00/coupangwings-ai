<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { WatchStatus } from "$lib/api/contract/keywords";
  import keywordPolicy from "$lib/api/contract/keywordPolicy.json";
  import { setWatch } from "$lib/api/sourcing";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import { getExplorer } from "$lib/sourcing/explorer.svelte";
  import { EXCLUDED_KIND_LABEL, GATE_LEVEL_LABEL, percent } from "$lib/sourcing/format";
  import { KeywordView } from "$lib/sourcing/keywordView.svelte";
  import ReasonCard from "$lib/sourcing/ReasonCard.svelte";
  import { toSearchParams, withScope, DEFAULT_QUERY } from "$lib/sourcing/query";
  import SkuPanel from "$lib/sourcing/SkuPanel.svelte";
  import TrendLine from "$lib/sourcing/TrendLine.svelte";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import Skeleton from "$lib/ui/Skeleton.svelte";
  import VerdictBadge from "$lib/ui/VerdictBadge.svelte";

  /**
   * S3 키워드 상세 — 어디서 왔든 같은 주소·같은 화면(A-4 규칙 2). 진입은 읽기만(#12·#14 GET, C-4).
   * 🔴 머리·판정 근거에는 매입가·마진 숫자가 없다(S3 완료 조건 ②) — 돈은 SKU 후보 표에만.
   * 🔴 클릭단가는 수익성 증거일 뿐 광고비로 빼지 않는다(C-8).
   */
  const explorer = getExplorer();
  const view = new KeywordView();
  const keyword = $derived(page.params.keyword ?? "");
  $effect(() => {
    view.open(keyword);
  });
  $effect(() => () => view.close());

  const detail = $derived(view.detail);
  const ok = $derived(detail?.ok ? detail : null);
  const head = $derived(ok?.head ?? null);
  const cand = $derived(ok?.candidate ?? null);
  /** 통과·확인 대기 — 판정 사유(근거 비율 문장)를 사유 카드 아래로 내린다 */
  const passLane = $derived(head?.verdict === "통과" || head?.verdict === "확인 대기");

  $effect(() => {
    setPage("키워드 상세", ok ? ok.asOf : null, detail && !detail.ok ? detail.reason : "키워드를 받는 중");
  });

  const sameMidHref = $derived.by(() => {
    if (!head?.top) return null;
    const q = withScope(DEFAULT_QUERY, "cat", { top: head.top, mid: head.mid });
    return `${resolve("/sourcing")}?${toSearchParams(q).toString()}`;
  });

  // ───── ★ 확정 · 숨기기(#13) ─────
  let watchBusy = $state<WatchStatus | null>(null);
  let watchError = $state<string | null>(null);
  let watchNote = $state<string | null>(null);
  async function watch(status: WatchStatus) {
    watchBusy = status;
    watchError = null;
    watchNote = null;
    const res = await setWatch(keyword, status);
    watchBusy = null;
    if (!res.ok) {
      watchError = res.reason;
      return;
    }
    if (res.logReason) watchNote = `바꿨지만 기록은 못 남겼습니다 — ${res.logReason}`;
    view.reloadDetail();
    explorer.invalidate();
  }

  // ───── 수집된 적 없는 키워드 — 그 자리에서 조회(#11) ─────
  async function lookupNow() {
    await explorer.runSearch(keyword);
    view.reloadDetail();
  }
  const searching = $derived(explorer.search.phase === "running" && explorer.search.q === keyword);
  const searchFailed = $derived(explorer.search.phase === "failed" && explorer.search.q === keyword ? explorer.search.reason : null);

  const componentScore = (v: number | null) => (v === null ? null : Math.round(v * 100));
  const weights = $derived.by(() => {
    const components = cand?.scored.components ?? [];
    return {
      all: components.reduce((sum, c) => sum + c.weight, 0),
      known: components.reduce((sum, c) => sum + (c.value === null ? 0 : c.weight), 0),
      weighted: components.reduce((sum, c) => sum + (c.value ?? 0) * c.weight, 0),
    };
  });
</script>

<article class="kd">
  {#if detail === null}
    <div class="sk" aria-hidden="true">
      <Skeleton width="40%" height="14px" />
      <Skeleton width="60%" height="28px" />
      <Skeleton width="80%" height="16px" />
      <Skeleton height="160px" />
    </div>
  {:else if !detail.ok}
    <EmptyState kind="fetch-failed" title="‘{keyword}’ 을(를) 읽지 못했습니다" reason={detail.reason} onretry={() => view.reloadDetail()} />
  {:else if ok && head}
    <header class="head">
      <p class="lineage">
        {#if head.top}
          <span>{head.top}{head.mid ? ` › ${head.mid}` : ""}</span>
          {#if head.lineageLabel}<span class="src">· 출처 {head.lineageLabel}</span>{/if}
          {#if sameMidHref}<a href={sameMidHref}>같은 {head.mid ? "중위" : "상위"} 보기</a>{/if}
        {:else if ok.collected}
          <span class="src">상위·중위 모름 — 쿠팡 판정·수집 계보 모두 없음</span>
        {/if}
      </p>
      <h2 class="title">{head.keyword}</h2>
      <!-- 수집 스냅샷에 없어도 직접 검색 저장분이 판정을 가질 수 있다(#12 head 규칙) -->
      {#if ok.collected || head.verdict !== null}
        <div class="verdict">
          {#if head.verdict}<VerdictBadge verdict={head.verdict} />{:else}<span class="wait">분류 대기</span>{/if}
          <!-- 제외·분류 대기는 판정 사유가 곧 결론이라 여기 둔다. 통과·확인 대기의 근거 비율 문장은 사유 카드 아래 작은 글씨로 -->
          {#if !passLane}
            <span class="why">
              {#if head.excludedKind}{EXCLUDED_KIND_LABEL[head.excludedKind]} — {/if}{head.verdictReason ?? "사유 없음"}
            </span>
          {/if}
        </div>
        <dl class="meta">
          <div><dt>점수</dt><dd class="num">{head.recommendScore === null ? "—" : Math.round(head.recommendScore)}{head.recommendScore !== null && head.excludedKind === null && cand?.grade ? ` · ${cand.grade}` : ""}</dd></div>
          <div><dt>근거</dt><dd class="num">{percent(head.coverage)}</dd></div>
          <div><dt>수집</dt><dd class="num">{head.snapshotDate ?? "—"}</dd></div>
          <div><dt>채점</dt><dd class="num">{head.scoredAt ? formatAsOf(head.scoredAt).text : "채점 전"}</dd></div>
        </dl>
        <div class="watch">
          {#if head.watchStatus === "starred"}
            <button type="button" class="picked" aria-pressed="true" disabled={watchBusy !== null} onclick={() => void watch("candidate")} title="누르면 ★ 확정을 해제합니다">
              ★ 확정됨
            </button>
          {:else}
            <Button kind="secondary" busy={watchBusy === "starred"} busyLabel="확정하는 중" disabled={watchBusy !== null} onclick={() => void watch("starred")}>★ 확정</Button>
          {/if}
          {#if head.watchStatus === "excluded"}
            <Button kind="quiet" busy={watchBusy === "candidate"} busyLabel="푸는 중" disabled={watchBusy !== null} onclick={() => void watch("candidate")}>숨김 해제</Button>
          {:else}
            <Button kind="quiet" icon="eye" busy={watchBusy === "excluded"} busyLabel="숨기는 중" disabled={watchBusy !== null} onclick={() => void watch("excluded")}>숨기기</Button>
          {/if}
        </div>
        {#if watchError}<p class="bad" role="alert">{watchError}</p>{/if}
        {#if watchNote}<p class="fine" role="status">{watchNote}</p>{/if}
      {/if}
    </header>

    {#if ok.collected || head.verdict !== null}
      <section class="block" aria-labelledby="rs-title">
        <div class="h">
          <h3 id="rs-title">추천 사유</h3>
          <span class="sub">왜 좋은가 · 왜 지금인가 — 수집 끝 채점 때 굳힌 값</span>
        </div>
        {#if head.reasons === undefined}
          <!-- 화면(ui/build)과 Node API 는 따로 갱신된다 — 옛 API 응답엔 이 칸이 없다. 숨기지 않고 알린다 -->
          <p class="bad">서버 응답에 사유 칸이 없습니다 — Node API 가 이 화면보다 옛 버전입니다(앱 갱신 뒤 다시 여십시오)</p>
        {:else}
          <ReasonCard reasons={head.reasons} note={passLane ? (head.verdictReason ?? "판정 사유 없음") : null} />
        {/if}
      </section>
    {/if}

    {#if !ok.collected}
      <section class="block">
        {#if searchFailed}
          <EmptyState kind="fetch-failed" title="조회하지 못했습니다" reason={searchFailed} onretry={() => void lookupNow()} retryLabel="다시 조회" />
        {:else}
          <EmptyState kind="first-use" title="수집된 적 없는 키워드입니다" body="검색량·입찰가·도매 매물·12개월 추이를 그 자리에서 받아 저장합니다(외부 호출).">
            {#snippet action()}
              <Button kind="primary" icon="search" busy={searching} busyLabel="조회 중…" onclick={() => void lookupNow()}>조회</Button>
            {/snippet}
          </EmptyState>
        {/if}
      </section>
    {/if}
    {#if ok.collected || cand}
      <section class="block" aria-labelledby="ev-title">
        <div class="h">
          <h3 id="ev-title">판정 근거</h3>
          <span class="sub">원값 → 성분 점수 → 최종 점수 기여</span>
        </div>
        {#if cand && head.recommendScore !== null}
          {#if cand.scored.blocked}
            <p class="gate" role="status"><Icon name="alert" size={16} />하드 게이트 — {cand.scored.blocked}. 점수와 무관하게 최하위입니다.</p>
          {/if}
          <table class="ev">
            <thead>
              <tr><th scope="col">성분</th><th scope="col">원값 · 출처 · 산식</th><th scope="col" class="r">점수</th><th scope="col" class="r">가중</th><th scope="col" class="r">기여</th></tr>
            </thead>
            <tbody>
              {#each cand.scored.components as c (c.key)}
                {@const s = componentScore(c.value)}
                <tr>
                  <th scope="row" title={c.formula}>{c.label}</th>
                  <td>
                    <span class="raw">{c.raw}</span>
                    <span class="from">{c.source}</span>
                    <span class="from">{c.formula}</span>
                  </td>
                  <td class="r">
                    {#if s === null}
                      <span class="unk" title="미확인 — 0 으로 세지 않고 분모에서 뺍니다">미확인</span>
                    {:else}
                      <span class="bar" aria-hidden="true"><span style:width="{s}%"></span></span>
                      <span class="num">{s}</span>
                    {/if}
                  </td>
                  <td class="r num">{c.weight}</td>
                  <td class="r num">{c.value === null ? "미확인" : `${(weights.known > 0 ? c.value * c.weight / weights.known * 100 : 0).toFixed(1)}점`}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          <p class="cov">
            근거 비율 <b class="num">{percent(cand.scored.evidence.coverage)}</b> · {cand.scored.evidence.label} · 확인 {cand.scored.evidence.observed}/{cand.scored.evidence.total}항목
            · 이 판정 기준 {formatAsOf(cand.collectedAt).text}
          </p>
          <p class="fine">최종 점수는 확인된 성분만 계산합니다. 기여 합계 {((weights.known > 0 ? weights.weighted / weights.known : 0) * 100).toFixed(2)}점을 반올림해 {cand.score}점입니다. 근거 비율은 확인 가중치 {weights.known} ÷ 전체 {weights.all}입니다. 미확인은 점수의 분모에서 빠지고 근거 비율을 낮춥니다.</p>
          <p class="fine">점수는 탐색 순서입니다. 통과는 확인된 근거가 화면 기준 {percent(keywordPolicy.screenCoverage)} 이상이라는 뜻이며, 자동 선정은 {percent(keywordPolicy.autoCoverage)}를 요구합니다. 상품 후보에서는 공급 조건·동일상품 여부·수익성을 다시 확인합니다.</p>
          {#if cand.missing.length > 0}
            <ul class="missing" aria-label="미확인 항목">
              {#each cand.missing as m (m.field)}<li><b>{m.field}</b> — {m.reason}</li>{/each}
            </ul>
          {/if}
        {:else if head.verdict === "제외"}
          <p class="fine">추천 풀에서 제외되어 점수를 매기지 않았습니다 — {head.verdictReason ?? "제외 사유 미기록"}</p>
        {:else}
          <p class="fine">판정 근거를 만들 저장분이 없습니다{ok.missing.length ? ` — ${ok.missing.map((m) => m.reason).join(" · ")}` : ""}</p>
        {/if}
      </section>

      <section class="block" aria-labelledby="tr-title">
        <div class="h"><h3 id="tr-title">12개월 추이</h3></div>
        <TrendLine series={ok.trend.series} history={ok.trend.history} />
        {#if ok.trend.series === null}
          <p class="fine">{ok.missing.find((m) => m.field === "trendSeries")?.reason ?? "12개월 추이 저장분이 없습니다"}</p>
        {/if}
      </section>
    {/if}

    <section class="block" aria-labelledby="lg-title">
      <div class="h"><h3 id="lg-title">법무 판정</h3></div>
      {#if ok.legal.reason}
        <p class="bad">규칙표를 읽지 못했습니다 — {ok.legal.reason}</p>
      {:else if ok.legal.hits.length === 0}
        <p class="fine">{ok.legal.summary}</p>
      {:else}
        <ul class="gates">
          {#each ok.legal.hits as g (g.id)}
            <li class:block={g.level === "BLOCK"}>
              <p class="gl"><b>{GATE_LEVEL_LABEL[g.level]}</b> · {g.label}</p>
              <p>{g.detail}</p>
              <p class="act">조치 — {g.action}</p>
              <p class="on">걸린 말: {g.matchedOn}</p>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <SkuPanel {keyword} skus={view.skus} loading={view.skusLoading} onreload={() => view.reloadSkus()} />
  {/if}
</article>

<style>
  .kd {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    min-width: 0;
    max-width: 960px;
    padding-bottom: var(--sp-3);
  }
  .sk {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .lineage {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .lineage a {
    margin-left: auto;
  }
  .src {
    color: var(--ink-3);
  }
  .title {
    margin: 0;
    font-size: var(--fs-title);
    line-height: var(--lh-title);
    font-weight: 700;
    word-break: keep-all;
  }
  .verdict {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    align-items: baseline;
  }
  .why {
    color: var(--ink-2);
    font-size: var(--fs-table);
  }
  .wait {
    color: var(--ink-3);
    font-weight: 600;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-2);
    margin: 0;
    font-size: 13px;
  }
  .meta div {
    display: flex;
    gap: 6px;
  }
  .meta dt {
    color: var(--ink-3);
  }
  .meta dd {
    margin: 0;
    font-weight: 600;
  }
  .watch {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  /* 역할 "선택": ★ 확정됨 = 흰 면 + 검정 2px 테두리 + 700 */
  .picked {
    height: var(--control-h);
    padding: 0 14px;
    border: 0;
    border-radius: var(--radius-sm);
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--select-line);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    font-weight: 700;
    cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease-out-quart);
  }
  .picked:hover {
    background: var(--hover);
  }
  .picked:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .h {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-1);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
    font-weight: 600;
  }
  .sub,
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .fine {
    margin: 0;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .gate {
    display: flex;
    gap: var(--sp-icon);
    align-items: flex-start;
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .ev {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  .ev thead th {
    height: 32px;
    padding: 0 8px;
    background: var(--head);
    border-bottom: 1px solid var(--ink);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
    text-align: left;
  }
  .ev tbody th,
  .ev td {
    padding: 6px 8px;
    border-top: var(--line);
    vertical-align: top;
    text-align: left;
  }
  .ev tbody tr:first-child th,
  .ev tbody tr:first-child td {
    border-top: 0;
  }
  .ev tbody th {
    font-weight: 500;
    white-space: nowrap;
  }
  .ev tbody tr:hover {
    background: var(--hover);
  }
  .ev tbody tr:hover th {
    font-weight: 700;
  }
  .ev .r {
    text-align: right;
    white-space: nowrap;
  }
  .raw {
    display: block;
  }
  .from {
    display: block;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .bar {
    display: inline-block;
    width: 48px;
    height: 4px;
    margin-right: 6px;
    border-radius: var(--radius-pill);
    background: var(--rule);
    vertical-align: middle;
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--ink);
  }
  .unk {
    color: var(--ink-3);
  }
  .cov {
    margin: 0;
    font-size: 13px;
  }
  .missing {
    margin: 0;
    padding-left: 18px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .gates {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .gates li {
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--ink);
    font-size: 13px;
  }
  .gates li.block {
    background: var(--danger-tint);
  }
  .gates p {
    margin: 0 0 2px;
  }
  .gl b {
    color: var(--warn);
  }
  .gates li.block .gl b {
    color: var(--danger);
  }
  .act {
    font-weight: 600;
  }
  .on {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
</style>
