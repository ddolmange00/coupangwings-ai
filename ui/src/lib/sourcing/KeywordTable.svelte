<script lang="ts">
  import type { Snippet } from "svelte";
  import { resolve } from "$app/paths";
  import type { KeywordRow, WatchStatus } from "../api/contract/keywords";
  import Button from "../ui/Button.svelte";
  import DataTable from "../ui/DataTable.svelte";
  import type { Column, SortState } from "../ui/dataTable";
  import Icon from "../ui/Icon.svelte";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import { candidateNote, keywordDecision, priceRatioAlert, rankWithin, reasonLine, type EconState, type Tone } from "./decision";
  import { DRAFT_STATUS_LABEL, NO_REASONS, categoryCell, count, laneTitle, percent, won } from "./format";
  import ReasonCard from "./ReasonCard.svelte";

  /**
   * 공용 키워드 표(A-4 규칙 1) — 추천·★·카테고리·검색 네 범위가 이 표 하나를 쓴다. 대표님 2026-10-10 "뭘 알아볼 수가 없어" 개편:
   *   순위(이 표 안 · 점수순) · 키워드(+분류) · 한 줄 결론 + 사유 두 줄 · 월 검색(+판매처 경쟁) · 대표 후보 매입가 → 판매가 · 1개당 남는 돈(+마진율).
   * 결론·돈은 lib/sourcing/decision.ts — 돈은 **구체 상품 하나**(SKU·초안)의 것만, 후보가 없으면 "후보 상품 없음".
   * 클릭단가·도매 매물·근거 비율·점수·등급은 펼침의 "세부 지표"로 내리고 뜻을 함께 적는다(표에 내부 용어 열을 두지 않는다).
   * 행 누름 = 상세(S3). 끝 칸 단추(또는 →) = 펼침: 사유 전부 · 다음 행동 · 세부 지표.
   */
  let {
    rows,
    label,
    selectedKey = null,
    onopen,
    econOf,
    onwatch,
    sort = $bindable(null),
    empty,
    maxHeight,
    foldBelow = 720,
  }: {
    rows: readonly KeywordRow[];
    label: string;
    selectedKey?: string | null;
    onopen: (row: KeywordRow) => void;
    econOf: (keyword: string) => EconState;
    /** ★ 확정·숨김·해제 — 실패 사유를 돌려준다(null = 성공) */
    onwatch?: (keyword: string, status: WatchStatus) => Promise<string | null>;
    sort?: SortState | null;
    empty?: Snippet;
    maxHeight?: string;
    foldBelow?: number;
  } = $props();

  let table = $state<DataTable<KeywordRow> | null>(null);
  export function focusActive() {
    table?.focusActive();
  }

  /** 한 표에 판정이 섞였나(검색·★ 범위) — 그때만 키워드 옆에 판정어 배지(A-4 ④ 판정어를 잃지 않게) */
  const mixed = $derived(new Set(rows.map((r) => r.lane)).size > 1);
  const ranks = $derived(rankWithin(rows, (r) => r.keyword, (r) => r.score));
  const best = (r: KeywordRow) => {
    const e = econOf(r.keyword);
    return e.kind === "ok" && e.row ? e.row.best : null;
  };
  const appHref = (path: string) => `${resolve("/")}${path.slice(1)}`;

  const noCandidate = (r: KeywordRow) => {
    const e = econOf(r.keyword);
    if (e.kind === "loading") return "후보 상품 정보를 받는 중";
    if (e.kind === "failed") return `후보 상품 정보를 못 읽었습니다 — ${e.reason}`;
    return "아직 이 키워드로 찾은 상품이 없습니다 — 상세에서 [빠른 조회]";
  };

  const columns: Column<KeywordRow>[] = [
    {
      id: "rank",
      header: "순위",
      value: (r) => ranks.get(r.keyword)?.rank ?? null,
      numeric: true,
      cell: rankCell,
      width: "68px",
      wrap: true,
      help: "이 표 안에서 추천 점수가 높은 순서. 등급(A~D)은 전체 후보 기준이라 오늘 목록에선 거의 모두 A 라 순위로 구별합니다",
      missing: () => "점수가 없어 순위를 매기지 않았습니다",
    },
    { id: "keyword", header: "키워드", value: (r) => r.keyword, rowHeader: true, core: true, cell: kwCell, width: "15%", wrap: true },
    {
      id: "decision",
      header: "결론 · 이유",
      value: (r) => keywordDecision(r, econOf(r.keyword)).head,
      sortable: false,
      cell: decisionCell,
      wrap: true,
    },
    {
      id: "qc",
      header: "월 검색",
      value: (r) => r.monthlyQc,
      numeric: true,
      cell: qcCell,
      width: "96px",
      wrap: true,
      help: "네이버 월간 검색 수(PC+모바일). 아래 줄은 판매처 경쟁 — 같은 상품을 파는 곳 수·가격 격차·리뷰로 매긴 값",
      missing: () => "검색량 미확인",
    },
    {
      id: "price",
      header: "매입가 → 판매가",
      value: (r) => best(r)?.sellPrice ?? null,
      numeric: true,
      cell: priceCell,
      width: "148px",
      wrap: true,
      help: "대표 후보 상품 1개의 매입가(배송비 부담분 포함) → 판매가. 키워드 평균이 아니라 실제 상품 하나의 값입니다",
      missing: noCandidate,
    },
    {
      id: "profit",
      header: "1개당 남는 돈",
      value: (r) => best(r)?.marginUnit ?? null,
      numeric: true,
      core: true,
      cell: profitCell,
      width: "124px",
      wrap: true,
      help: "대표 후보를 그 판매가로 1개 팔면 수수료·배송비를 빼고 남는 돈. 아래 줄은 마진율(남는 돈 ÷ 판매가)",
      missing: noCandidate,
    },
  ];

  // 펼침의 ★·숨김 — 행마다 진행·실패 사유
  let watchBusy = $state<{ kw: string; status: WatchStatus } | null>(null);
  let watchError = $state<{ kw: string; text: string } | null>(null);
  async function watch(kw: string, status: WatchStatus) {
    if (!onwatch || watchBusy) return;
    watchBusy = { kw, status };
    watchError = null;
    const reason = await onwatch(kw, status);
    watchBusy = null;
    if (reason) watchError = { kw, text: reason };
  }
</script>

{#snippet mark(tone: Tone)}
  <svg class="mark {tone}" width="12" height="12" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
    {#if tone === "go"}
      <circle cx="5" cy="5" r="4" fill="currentColor" />
    {:else if tone === "check"}
      <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" stroke-width="1.2" />
      <path d="M5 1.1a3.9 3.9 0 0 1 0 7.8Z" fill="currentColor" />
    {:else if tone === "wait"}
      <circle cx="5" cy="5" r="3.7" fill="none" stroke="currentColor" stroke-width="1.6" />
    {:else}
      <path d="M1.5 5h7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    {/if}
  </svg>
{/snippet}

{#snippet rankCell(r: KeywordRow)}
  {@const k = ranks.get(r.keyword)}
  {#if k}
    <span class="rank" title="{k.of}개 중 {k.rank}위 · 점수 {r.score === null ? '—' : Math.round(r.score)}">
      <span class="rn"><b>{k.rank}</b><span class="of">/{k.of}</span></span>
      {#if k.tier}<span class="tier" class:top={k.tier === "상위 25%"}>{k.tier}</span>{/if}
    </span>
  {:else}
    <span class="none" title="점수가 없어 순위를 매기지 않았습니다">—</span>
  {/if}
{/snippet}

{#snippet kwCell(r: KeywordRow)}
  {@const c = categoryCell(r)}
  {@const d = keywordDecision(r, econOf(r.keyword))}
  {@const why = reasonLine(r.reasons)}
  <span class="kw">
    <span class="kt">
      {#if r.watch === "starred"}<span class="star" title="★ 확정한 키워드" aria-label="★ 확정">★</span>{/if}
      <span class="t">{r.keyword}</span>
      {#if r.watch === "excluded"}<span class="hid">숨김</span>{/if}
      {#if mixed && r.lane}<span class="lane"><VerdictBadge verdict={r.lane} /></span>{/if}
    </span>
    <span class="sub cat" title={c.title}>{c.text ?? "분류 없음"}</span>
    <!-- 좁은 칸(결론 열이 접힘)에서만 — 키워드 아래 결론 한 줄 + 사유 한 줄 -->
    <span class="inline-dec" aria-hidden="true">
      <span class="head {d.tone}">{@render mark(d.tone)}<span>{d.head}</span></span>
      <span class="sub">{why ? why.text : "사유 기록 없음"}</span>
    </span>
  </span>
{/snippet}

{#snippet decisionCell(r: KeywordRow)}
  {@const d = keywordDecision(r, econOf(r.keyword))}
  {@const why = reasonLine(r.reasons)}
  <span class="dec">
    <span class="head {d.tone}">{@render mark(d.tone)}<span>{d.head}</span></span>
    {#if why}
      <span class="why" title={why.text}>
        {why.text}{#if why.cautions > 0}<span class="chip warn">주의 {why.cautions}</span>{/if}{#if why.unknowns > 0}<span class="chip">미확인 {why.unknowns}</span>{/if}
      </span>
    {:else}
      <span class="why muted" title={NO_REASONS}>사유 기록 없음 — 채점 전이거나 옛 채점입니다</span>
    {/if}
  </span>
{/snippet}

{#snippet qcCell(r: KeywordRow)}
  {@const e = econOf(r.keyword)}
  {@const comp = e.kind === "ok" ? e.competition : null}
  <span class="stack">
    <span class="v">{r.monthlyQc === null ? "—" : count(r.monthlyQc)}</span>
    <span class="sub" title={comp?.note ?? "판매처 경쟁을 아직 재지 않았습니다"}>{comp ? comp.label : "경쟁 미확인"}</span>
  </span>
{/snippet}

{#snippet priceCell(r: KeywordRow)}
  {@const e = econOf(r.keyword)}
  {#if e.kind === "ok" && e.row}
    {@const b = e.row.best}
    <span class="stack">
      <span class="v">{b.cost === null ? "원가 ?" : count(b.cost)} → <b>{b.sellPrice === null ? "판매가 ?" : won(b.sellPrice)}</b></span>
      <span class="sub" title={candidateNote(e.row, (s) => DRAFT_STATUS_LABEL[s])}>후보 {e.row.candidates}개 · {b.source === "draft" ? "초안" : "상품 대조"}</span>
    </span>
  {:else}
    <span class="stack">
      <span class="v none">{e.kind === "loading" ? "…" : e.kind === "failed" ? "못 읽음" : "후보 없음"}</span>
      <span class="sub">{e.kind === "failed" ? "아래 펼침에 사유" : e.kind === "ok" ? "아직 안 찾음" : "받는 중"}</span>
    </span>
  {/if}
{/snippet}

{#snippet profitCell(r: KeywordRow)}
  {@const b = best(r)}
  {#if b && b.marginUnit !== null}
    {@const alert = priceRatioAlert(b)}
    <span class="stack">
      <span class="money" class:loss={b.marginUnit < 0} class:alert={alert !== null}>{b.marginUnit >= 0 ? "+" : "−"}{won(Math.abs(b.marginUnit))}</span>
      <span class="sub" class:bad={b.judgement === "비추천"}>
        {#if alert}<span title={alert}>값 확인 필요</span>{:else}마진 {percent(b.marginRate, 1)}{#if b.judgement === "비추천"} · 미달{/if}{/if}
      </span>
    </span>
  {:else if b}
    <span class="stack"><span class="v none">계산 전</span><span class="sub">{b.cost === null ? "원가 미확인" : "판매가 미확인"}</span></span>
  {:else}
    <span class="none" title={noCandidate(r)}>—</span>
  {/if}
{/snippet}

{#snippet detail(r: KeywordRow)}
  {@const e = econOf(r.keyword)}
  {@const d = keywordDecision(r, e)}
  {@const k = ranks.get(r.keyword)}
  <div class="more">
    <p class="next"><b>다음 할 일</b> · {d.next}</p>
    <div class="acts">
      <Button kind="primary" iconEnd="chevron-right" onclick={() => onopen(r)}>후보 상품 보기</Button>
      {#if e.kind === "ok" && e.row}
        <Button kind="secondary" href={appHref(e.row.best.path)}>대표 후보 열기</Button>
      {/if}
      {#if onwatch}
        {@const busy = watchBusy?.kw === r.keyword ? watchBusy.status : null}
        {#if r.watch === "starred"}
          <Button kind="quiet" busy={busy === "candidate"} busyLabel="푸는 중" disabled={watchBusy !== null} onclick={() => void watch(r.keyword, "candidate")}>★ 확정 해제</Button>
        {:else}
          <Button kind="secondary" busy={busy === "starred"} busyLabel="확정하는 중" disabled={watchBusy !== null || r.lane === "제외"} onclick={() => void watch(r.keyword, "starred")}>★ 확정</Button>
        {/if}
        {#if r.watch === "excluded"}
          <Button kind="quiet" busy={busy === "candidate"} busyLabel="푸는 중" disabled={watchBusy !== null} onclick={() => void watch(r.keyword, "candidate")}>숨김 해제</Button>
        {:else}
          <Button kind="quiet" icon="eye" busy={busy === "excluded"} busyLabel="숨기는 중" disabled={watchBusy !== null} onclick={() => void watch(r.keyword, "excluded")}>숨기기</Button>
        {/if}
      {/if}
    </div>
    {#if watchError?.kw === r.keyword}<p class="err" role="alert">{watchError.text}</p>{/if}

    <section class="part" aria-label="추천 사유 전부">
      <h4>왜 이 결론인가</h4>
      <ReasonCard reasons={r.reasons} note={laneTitle(r)} />
    </section>

    {#if e.kind === "ok" && e.row}
      {@const b = e.row.best}
      {@const alert = priceRatioAlert(b)}
      <section class="part" aria-label="대표 후보">
        <h4>대표 후보 — {b.title}</h4>
        <dl>
          <div><dt>판정</dt><dd>{b.judgement} · {b.reason}</dd></div>
          <div><dt>판매가 근거</dt><dd>{b.basisLabel}</dd></div>
          <div><dt>후보 수</dt><dd>{e.row.candidates}개 — 최소마진 이상 {e.row.recommended} · 미달 {e.row.below} · 값 확인 전 {e.row.unpriced}</dd></div>
          {#if alert}<div><dt>확인</dt><dd class="warnt"><Icon name="alert" size={14} />{alert}</dd></div>{/if}
        </dl>
      </section>
    {:else if e.kind === "failed"}
      <p class="err">후보 상품 정보를 못 읽었습니다 — {e.reason}</p>
    {/if}

    <section class="part" aria-label="세부 지표">
      <h4>세부 지표</h4>
      <dl>
        <div><dt>추천 점수</dt><dd>{r.score === null ? "—" : Math.round(r.score)}{#if k} · 이 표 {k.of}개 중 {k.rank}위{/if}{#if r.grade} · 전체 후보 기준 등급 {r.grade}{/if}</dd></div>
        <div><dt title="네이버 파워링크 3위 예상 클릭단가 — 높을수록 이 키워드에 광고비가 몰린다(돈이 오가는 시장) 신호. 마진에서 빼지 않습니다">광고 클릭단가(3위)</dt><dd>{won(r.bid3)}</dd></div>
        <div><dt title="도매매·도매꾹에 이 키워드로 올라온 상품 수 — 매입처를 찾을 수 있는지">도매 매물</dt><dd>{r.supplyCount === null ? "미확인" : `${count(r.supplyCount)}개`}</dd></div>
        <div><dt title="점수 계산에 필요한 재료 중 실제로 확보한 비율 — 낮으면 점수를 덜 믿습니다">판단 재료 확보</dt><dd>{percent(r.coverage)}</dd></div>
        {#if e.kind === "ok" && e.competition}<div><dt>판매처 경쟁</dt><dd>{e.competition.label} · {e.competition.note}</dd></div>{/if}
      </dl>
    </section>
  </div>
{/snippet}

<DataTable
  bind:this={table}
  bind:sort
  {rows}
  {columns}
  key={(r) => r.keyword}
  {label}
  {selectedKey}
  {onopen}
  {empty}
  {maxHeight}
  {foldBelow}
  {detail}
  detailLabel="이유·다음 할 일"
  minWidth="880px"
  rowHeight={76}
/>

<style>
  .inline-dec {
    display: none;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-weight: 400;
  }
  :global(.folded) .inline-dec {
    display: flex;
  }
  :global(.folded) .cat {
    display: none;
  }
  .rank {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-end;
    line-height: 1.25;
  }
  .rn b {
    font-size: 16px;
    font-weight: 700;
  }
  .of {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .tier {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    white-space: nowrap;
  }
  .tier.top {
    color: var(--ink);
    font-weight: 700;
  }
  .kw,
  .stack,
  .dec {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    line-height: 1.4;
  }
  .stack {
    align-items: flex-end;
  }
  .kt {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    min-width: 0;
  }
  .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }
  .star {
    color: var(--ink);
  }
  .lane {
    flex: none;
    font-size: var(--fs-aux);
  }
  .hid {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .sub {
    overflow: hidden;
    max-width: 100%;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 400;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub.bad {
    color: var(--danger);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .head > span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mark {
    flex: none;
  }
  .mark.go {
    color: var(--ok);
  }
  .mark.check {
    color: var(--warn);
  }
  .mark.wait {
    color: var(--ink-3);
  }
  .mark.stop {
    color: var(--ink-3);
  }
  .head.go {
    color: var(--ok);
  }
  /* 사유 두 줄 — 자르지 않고 접는다(전문은 펼침·툴팁) */
  .why {
    display: -webkit-box;
    overflow: hidden;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1.4;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    white-space: normal;
  }
  .why.muted {
    color: var(--ink-3);
  }
  .chip {
    display: inline-block;
    margin-left: 6px;
    padding: 0 5px;
    border: var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
    font-size: 11px;
    line-height: 16px;
    vertical-align: 1px;
  }
  .chip.warn {
    border-color: transparent;
    background: var(--warn-tint);
    color: var(--warn);
  }
  .v {
    white-space: nowrap;
  }
  .money {
    font-size: 16px;
    font-weight: 700;
    white-space: nowrap;
  }
  .money.loss {
    color: var(--danger);
  }
  .money.alert {
    color: var(--ink-2);
    font-weight: 500;
    text-decoration: line-through dotted var(--warn);
  }
  .none {
    color: var(--ink-3);
  }

  .more {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    max-width: 960px;
    padding: 4px 0;
  }
  .next {
    margin: 0;
    font-size: var(--fs-table);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .part h4 {
    margin: 0 0 6px;
    font-size: 13px;
    font-weight: 700;
    color: var(--ink);
  }
  dl {
    display: grid;
    gap: 4px;
    margin: 0;
  }
  dl > div {
    display: grid;
    grid-template-columns: 9.5em minmax(0, 1fr);
    gap: var(--sp-1);
    font-size: 13px;
  }
  dt {
    color: var(--ink-2);
  }
  dt[title] {
    text-decoration: underline dotted var(--rule-strong);
    text-underline-offset: 3px;
    cursor: help;
  }
  dd {
    margin: 0;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .warnt {
    display: flex;
    gap: var(--sp-icon);
    align-items: flex-start;
    color: var(--warn);
  }
  .err {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  @media (max-width: 767.98px) {
    dl > div {
      grid-template-columns: 1fr;
      gap: 0;
    }
  }
</style>
