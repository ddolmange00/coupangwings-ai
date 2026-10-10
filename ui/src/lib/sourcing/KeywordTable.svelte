<script lang="ts">
  import type { Snippet } from "svelte";
  import { resolve } from "$app/paths";
  import type { KeywordRow, WatchStatus } from "../api/contract/keywords";
  import Button from "../ui/Button.svelte";
  import DataTable from "../ui/DataTable.svelte";
  import type { Column, SortState } from "../ui/dataTable";
  import Icon from "../ui/Icon.svelte";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import { keywordDecision, priceRatioAlert, rankWithin, reasonLine, type EconState, type Tone } from "./decision";
  import { DRAFT_STATUS_LABEL, NO_REASONS, categoryCell, count, laneTitle, percent, won } from "./format";
  import ReasonCard from "./ReasonCard.svelte";

  /**
   * 공용 키워드 표(A-4 규칙 1) — 추천·★·카테고리·검색 네 범위가 이 표 하나를 쓴다. 대표님 2026-10-10 "뭘 알아볼 수가 없어" 개편:
   *   순위(이 표 안 · 점수순) · 키워드(+분류) · 한 줄 결론 + 사유 두 줄 · 월 검색(+판매처 경쟁) · 찾은 상품 수(판정별).
   * 🔴 키워드 줄에 매입가·판매가·남는 돈을 두지 않는다 — 대표님 2026-10-10 "키워드 내에 상품이 몇십개 몇백개일텐데 키워드만 보고 그걸 어캐 아냐".
   *    돈은 펼침의 "찾은 상품" 목록에서 **상품마다** 보인다(SKU·초안 — contract/skus.ts KeywordEconomics.items).
   * narrow = 상세가 옆에 열린 좁은 목록 — 순위·키워드만(펼침 없음).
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
    narrow = false,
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
    narrow?: boolean;
  } = $props();

  let table = $state<DataTable<KeywordRow> | null>(null);
  export function focusActive() {
    table?.focusActive();
  }

  /** 한 표에 판정이 섞였나(검색·★ 범위) — 그때만 키워드 옆에 판정어 배지(A-4 ④ 판정어를 잃지 않게) */
  const mixed = $derived(new Set(rows.map((r) => r.lane)).size > 1);
  const ranks = $derived(rankWithin(rows, (r) => r.keyword, (r) => r.score));
  const econRow = (r: KeywordRow) => {
    const e = econOf(r.keyword);
    return e.kind === "ok" ? e.row : null;
  };
  const appHref = (path: string) => `${resolve("/")}${path.slice(1)}`;

  const noCandidate = (r: KeywordRow) => {
    const e = econOf(r.keyword);
    if (e.kind === "loading") return "후보 상품 정보를 받는 중";
    if (e.kind === "failed") return `후보 상품 정보를 못 읽었습니다 — ${e.reason}`;
    return "아직 이 키워드로 찾은 상품이 없습니다 — 상세에서 [빠른 조회]";
  };

  const rankCol: Column<KeywordRow> = {
      id: "rank",
      header: "순위",
      value: (r) => ranks.get(r.keyword)?.rank ?? null,
      numeric: true,
      cell: rankCell,
      width: "68px",
      wrap: true,
      help: "이 표 안에서 추천 점수가 높은 순서. 등급(A~D)은 전체 후보 기준이라 오늘 목록에선 거의 모두 A 라 순위로 구별합니다",
      missing: () => "점수가 없어 순위를 매기지 않았습니다",
  };
  const kwCol: Column<KeywordRow> = { id: "keyword", header: "키워드", value: (r) => r.keyword, rowHeader: true, core: true, cell: kwCell, width: "15%", wrap: true };
  const fullColumns: Column<KeywordRow>[] = [
    rankCol,
    kwCol,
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
      id: "products",
      header: "찾은 상품",
      // 정렬 = 남는 상품 수 → 찾은 상품 수
      value: (r) => {
        const e = econRow(r);
        return e ? e.recommended * 10_000 + e.candidates : null;
      },
      numeric: true,
      core: true,
      cell: productsCell,
      width: "132px",
      wrap: true,
      help: "이 키워드로 찾은 상품(상세페이지 초안·상품 대조) 수. 아래 줄은 최소마진을 넘는 것 · 미달 · 값 확인 전. 돈은 상품마다 달라 줄을 펼쳐 상품별로 봅니다",
      missing: noCandidate,
    },
  ];
  // 좁은 목록(상세가 옆에 열림) — 순위·키워드만, 둘 다 핵심 열(접히는 열 없음)
  const columns = $derived<Column<KeywordRow>[]>(narrow ? [{ ...rankCol, core: true }, { ...kwCol, width: undefined }] : fullColumns);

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
    <!-- 좁은 칸(결론 열이 접힘)에서만 — 키워드 아래 결론 한 줄 + 사유 한 줄. 상세가 옆에 열린 좁은 목록에는 싣지 않는다(상세에 다 있다) -->
    {#if !narrow}
      <span class="inline-dec" aria-hidden="true">
        <span class="head {d.tone}">{@render mark(d.tone)}<span>{d.head}</span></span>
        <span class="sub">{why ? why.text : "사유 기록 없음"}</span>
      </span>
    {/if}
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

{#snippet productsCell(r: KeywordRow)}
  {@const e = econOf(r.keyword)}
  {#if e.kind === "ok" && e.row}
    {@const x = e.row}
    <span class="stack">
      <span class="v"><b>{count(x.candidates)}</b>개</span>
      <span class="sub" title="최소마진 이상 {x.recommended} · 미달 {x.below} · 값 확인 전 {x.unpriced}">
        {#if x.recommended > 0}<span class="okt">남음 {x.recommended}</span>{/if}{#if x.below > 0}{x.recommended > 0 ? " · " : ""}미달 {x.below}{/if}{#if x.unpriced > 0}{x.recommended + x.below > 0 ? " · " : ""}확인 전 {x.unpriced}{/if}
      </span>
    </span>
  {:else}
    <span class="stack">
      <span class="v none">{e.kind === "loading" ? "…" : e.kind === "failed" ? "못 읽음" : "없음"}</span>
      <span class="sub">{e.kind === "failed" ? "아래 펼침에 사유" : e.kind === "ok" ? "아직 안 찾음" : "받는 중"}</span>
    </span>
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
      {@const x = e.row}
      <section class="part" aria-label="찾은 상품">
        <h4>찾은 상품 {count(x.candidates)}개 <span class="h4note">— 매입가·판매가·남는 돈은 상품마다 다릅니다{x.candidates > x.items.length ? ` · 남는 순 ${x.items.length}개만` : ""}</span></h4>
        <ul class="items">
          {#each x.items as c (c.id)}
            {@const alert = priceRatioAlert(c)}
            <li>
              <a class="it-title" href={appHref(c.path)} title={c.title}>{c.title}</a>
              <span class="it-src">{c.source === "draft" ? `초안${c.draftStatus ? ` · ${DRAFT_STATUS_LABEL[c.draftStatus]}` : ""}` : "상품 대조"}</span>
              <span class="it-price">{c.cost === null ? "원가 ?" : won(c.cost)} → <b>{c.sellPrice === null ? "판매가 ?" : won(c.sellPrice)}</b></span>
              <span class="it-money" class:loss={c.marginUnit !== null && c.marginUnit < 0} class:alert={alert !== null}>
                {#if c.marginUnit === null}<span class="none">계산 전</span>{:else}{c.marginUnit >= 0 ? "+" : "−"}{won(Math.abs(c.marginUnit))}{/if}
              </span>
              <span class="it-judge" class:bad={c.judgement === "비추천"}>{c.judgement === "추천" ? "남음" : c.judgement === "비추천" ? "미달" : "확인 전"}{#if c.marginRate !== null}&nbsp;· {percent(c.marginRate, 1)}{/if}</span>
              {#if alert}<span class="it-alert"><Icon name="alert" size={14} />{alert}</span>{/if}
            </li>
          {/each}
        </ul>
      </section>
    {:else if e.kind === "failed"}
      <p class="err">찾은 상품 정보를 못 읽었습니다 — {e.reason}</p>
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
  detail={narrow ? undefined : detail}
  detailLabel="이유·찾은 상품"
  minWidth={narrow ? undefined : "880px"}
  rowHeight={narrow ? 56 : 76}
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
  .okt {
    color: var(--ok);
    font-weight: 600;
  }
  .h4note {
    color: var(--ink-2);
    font-weight: 400;
  }
  .items {
    display: grid;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .items li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto 7.5em 7em;
    align-items: baseline;
    gap: 2px var(--sp-2);
    padding: 6px 0;
    border-top: var(--line);
    font-size: 13px;
  }
  .it-title {
    overflow: hidden;
    color: var(--ink);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .it-src {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    white-space: nowrap;
  }
  .it-price,
  .it-money,
  .it-judge {
    text-align: right;
    white-space: nowrap;
  }
  .it-money {
    font-weight: 700;
  }
  .it-money.loss {
    color: var(--danger);
  }
  .it-money.alert {
    color: var(--ink-2);
    font-weight: 500;
    text-decoration: line-through dotted var(--warn);
  }
  .it-judge {
    color: var(--ink-2);
  }
  .it-judge.bad {
    color: var(--danger);
  }
  .it-alert {
    display: flex;
    grid-column: 1 / -1;
    gap: var(--sp-icon);
    align-items: center;
    color: var(--warn);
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
    .items li {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .it-title {
      grid-column: 1 / -1;
      white-space: normal;
    }
    .it-src {
      grid-column: 1 / -1;
    }
    dl > div {
      grid-template-columns: 1fr;
      gap: 0;
    }
  }
</style>
