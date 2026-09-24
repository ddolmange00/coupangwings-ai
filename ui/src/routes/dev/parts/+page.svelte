<script lang="ts">
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import AsOf from "$lib/ui/AsOf.svelte";
  import Button from "$lib/ui/Button.svelte";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column, SortState } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
  import { slashFocus } from "$lib/ui/keys";
  import SplitView from "$lib/ui/SplitView.svelte";
  import VerdictBadge, { type KeywordVerdict } from "$lib/ui/VerdictBadge.svelte";

  /**
   * 부품 견본(개발용 — 내비에 없다). 공용 부품을 한 화면에 모아 1440×900 · 390×844 에서 눈으로 검수한다.
   * 🔴 표의 행은 전부 가짜(시드 고정 난수 1,000개)다. 서버를 부르지 않는다. 쓰기 버튼도 가짜 지연 뒤 결과만 돌려준다.
   */
  interface Row {
    id: string;
    keyword: string;
    scope: string;
    monthly: number | null;
    bid3: number | null;
    supply: number | null;
    coverage: number;
    score: number;
    verdict: KeywordVerdict;
    reason: string;
  }

  function prng(seed: number) {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const A = ["캠핑", "차박", "무선", "접이식", "스테인리스", "실리콘", "원목", "대용량", "휴대용", "미니", "방수", "저소음", "자동", "투명", "초경량", "북유럽", "욕실", "주방", "아기", "고양이", "강아지", "자전거", "등산", "낚시", "홈카페", "사무실", "차량용", "베란다", "여름", "겨울"];
  const B = ["의자", "매트", "거치대", "선반", "수납함", "텀블러", "청소기", "가습기", "조명", "텐트", "방석", "쿠션", "필터", "브러시", "정리함", "케이스", "스탠드", "행거", "바구니", "도마", "냄비", "물병", "우산", "담요", "슬리퍼", "장갑", "파우치", "트레이", "스크래쳐", "급수기", "헬멧", "가방", "폴대", "랜턴"];
  const SCOPES = ["생활용품›수납·정리", "주방용품›조리도구", "스포츠·레저›캠핑", "가전›생활가전", "반려동물›고양이용품", "유아동›육아용품", "자동차용품›차량 편의", "가구·인테리어›조명"];

  function makeRows(): Row[] {
    const rand = prng(20260924);
    const out: Row[] = [];
    for (const a of A) {
      for (const b of B) {
        if (out.length >= 1000) return out;
        const score = Math.round(rand() * 1000) / 10;
        const coverage = 20 + Math.round(rand() * 80);
        const monthly = rand() < 0.03 ? null : 800 + Math.round(rand() * 119_200);
        const verdict: KeywordVerdict = score >= 65 && coverage >= 60 ? "통과" : score >= 45 ? "확인 대기" : "제외";
        out.push({
          id: `k${out.length}`,
          keyword: `${a} ${b}`,
          scope: SCOPES[Math.floor(rand() * SCOPES.length)] ?? "—",
          monthly,
          bid3: rand() < 0.08 ? null : 70 + Math.round(rand() * 233) * 10,
          supply: rand() < 0.05 ? null : Math.round(rand() * 60),
          coverage,
          score,
          verdict,
          reason: verdict === "통과" ? "수요·클릭단가·공급 기준 통과" : verdict === "확인 대기" ? "근거 비율 60% 미만 — 소스 추가 확인 필요" : "점수 45 미만",
        });
      }
    }
    return out;
  }

  const all = makeRows();
  const generatedAt = new Date().toISOString();
  setPage("부품 견본", generatedAt, "");

  let q = $state("");
  let verdicts = $state<Record<KeywordVerdict, boolean>>({ 통과: false, "확인 대기": false, 제외: false });
  let sort = $state<SortState | null>({ id: "score", dir: "desc" });
  let selectedKey = $state<string | null>(null);
  let detailOpen = $state(false);
  let table = $state<ReturnType<typeof DataTable<Row>> | null>(null);
  let loadingDemo = $state(true);

  const anyVerdict = $derived(Object.values(verdicts).some(Boolean));
  const rows = $derived(
    all.filter((r) => (!anyVerdict || verdicts[r.verdict]) && (q.trim() === "" || r.keyword.includes(q.trim()))),
  );
  const counts = $derived({
    통과: all.filter((r) => r.verdict === "통과").length,
    "확인 대기": all.filter((r) => r.verdict === "확인 대기").length,
    제외: all.filter((r) => r.verdict === "제외").length,
  });
  const selected = $derived(all.find((r) => r.id === selectedKey) ?? null);

  const columns: Column<Row>[] = [
    { id: "keyword", header: "키워드", value: (r) => r.keyword, rowHeader: true, core: true },
    { id: "scope", header: "상위›중위", value: (r) => r.scope },
    { id: "monthly", header: "월 검색", value: (r) => r.monthly, numeric: true, core: true, width: "96px", missing: () => "검색광고 응답 없음" },
    { id: "bid3", header: "클릭단가 3위", value: (r) => r.bid3, numeric: true, unit: "원", width: "120px", missing: () => "입찰가 미수집" },
    { id: "supply", header: "공급 후보", value: (r) => r.supply, numeric: true, width: "104px", missing: () => "도매꾹 미조회" },
    { id: "coverage", header: "근거", value: (r) => r.coverage, numeric: true, unit: "%", width: "80px" },
    { id: "score", header: "점수", value: (r) => r.score, numeric: true, width: "80px" },
    { id: "verdict", header: "판정", value: (r) => r.verdict, cell: verdictCell, core: true, width: "112px" },
  ];

  function clearFilters() {
    q = "";
    verdicts = { 통과: false, "확인 대기": false, 제외: false };
  }

  function closeDetail() {
    detailOpen = false;
    table?.focusActive();
  }

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
</script>

{#snippet verdictCell(row: Row)}
  <VerdictBadge verdict={row.verdict} />
{/snippet}

<div class="page">
  <p class="note">개발용 견본 — 표의 행 1,000개는 시드 고정 가짜 값이고 서버를 부르지 않습니다.</p>

  <section aria-labelledby="h-table">
    <h2 id="h-table">표 · 필터 · 분할 칸</h2>
    <div class="toolbar">
      <label class="search">
        <span class="visually-hidden">키워드 검색</span>
        <input type="search" placeholder="키워드 검색  /" bind:value={q} {@attach slashFocus} onkeydown={(e) => e.key === "Escape" && table?.focusActive()} />
      </label>
      <div class="chips" role="group" aria-label="판정 필터">
        {#each ["통과", "확인 대기", "제외"] as const as v (v)}
          <FilterChip label={v} on={verdicts[v]} count={counts[v]} onchange={(next) => (verdicts[v] = next)} />
        {/each}
      </div>
      <span class="shown num">{rows.length.toLocaleString("ko-KR")}행</span>
    </div>
    <SplitView open={detailOpen && selected !== null} detailLabel="키워드 상세" onclose={closeDetail}>
      {#snippet list()}
        <DataTable
          bind:this={table}
          {rows}
          {columns}
          key={(r) => r.id}
          label="가짜 키워드 표"
          bind:sort
          bind:selectedKey
          maxHeight="min(70dvh, 640px)"
          minWidth="920px"
          onopen={() => (detailOpen = true)}
          onescape={() => detailOpen && closeDetail()}
        >
          {#snippet empty()}
            <EmptyState kind="filter-zero" title="조건에 맞는 키워드가 0개입니다" body="판정 필터나 검색어를 줄이면 다시 보입니다." onclear={clearFilters} clearLabel="조건 지우기" />
          {/snippet}
        </DataTable>
      {/snippet}
      {#snippet detail()}
        {#if selected}
          <div class="detail">
            <h2>{selected.keyword}</h2>
            <div class="verdict-line">
              <VerdictBadge verdict={selected.verdict} />
              <span>{selected.reason}</span>
            </div>
            <dl>
              <div><dt>상위›중위</dt><dd>{selected.scope}</dd></div>
              <div><dt>월 검색</dt><dd class="num">{selected.monthly?.toLocaleString("ko-KR") ?? "—"}</dd></div>
              <div><dt>클릭단가 3위</dt><dd class="num">{selected.bid3 === null ? "—" : `${selected.bid3.toLocaleString("ko-KR")}원`}</dd></div>
              <div><dt>근거</dt><dd class="num">{selected.coverage}%</dd></div>
            </dl>
            <InlineConfirm
              label="★ 확정"
              confirmLabel="확정하기"
              busyLabel="확정 중…"
              message="‘{selected.keyword}’를 ★ 확정 목록에 넣습니다(가짜 쓰기 — 서버를 부르지 않습니다)."
              onconfirm={async () => {
                await wait(600);
                return null;
              }}
            />
          </div>
        {/if}
      {/snippet}
    </SplitView>
  </section>

  <section aria-labelledby="h-loading">
    <h2 id="h-loading">불러오는 중(같은 치수의 막대, 한 번 쓸기)</h2>
    <div class="row">
      <Button kind="secondary" onclick={() => (loadingDemo = !loadingDemo)}>{loadingDemo ? "다 불러온 모습" : "다시 불러오는 모습"}</Button>
    </div>
    <DataTable rows={loadingDemo ? [] : all.slice(0, 5)} columns={columns.slice(0, 4)} key={(r) => r.id} label="불러오는 중 견본" loading={loadingDemo} maxHeight="none" />
  </section>

  <section aria-labelledby="h-buttons">
    <h2 id="h-buttons">버튼 3종</h2>
    <div class="row">
      <Button kind="primary">주 행동</Button>
      <Button kind="secondary">보조 행동</Button>
      <Button kind="quiet">조용한 행동</Button>
    </div>
    <div class="row">
      <Button kind="primary" disabled>주 · 비활성</Button>
      <Button kind="secondary" busy busyLabel="처리 중…">보조</Button>
      <Button kind="quiet" icon="outbound" href="/" reload>이전 화면 링크</Button>
    </div>
  </section>

  <section aria-labelledby="h-verdicts">
    <h2 id="h-verdicts">판정 배지 — 상태어 + 모양</h2>
    <div class="row">
      <span class="caption">키워드</span>
      <VerdictBadge verdict="통과" /><VerdictBadge verdict="확인 대기" /><VerdictBadge verdict="제외" />
    </div>
    <div class="row">
      <span class="caption">SKU</span>
      <VerdictBadge verdict="S급" /><VerdictBadge verdict="검토" /><VerdictBadge verdict="관찰" /><VerdictBadge verdict="탈락" />
    </div>
  </section>

  <section aria-labelledby="h-confirm">
    <h2 id="h-confirm">인라인 2단 확인</h2>
    <div class="stack">
      <InlineConfirm
        label="송장 등록"
        confirmLabel="쿠팡에 등록"
        busyLabel="등록 중…"
        message="CJ대한통운 · 6012 3456 7890 을 주문 29018374 에 등록합니다. 쿠팡에 바로 반영되고 되돌릴 수 없습니다(가짜)."
        onconfirm={async () => {
          await wait(700);
          return "쿠팡 응답 400 — 이미 송장이 등록된 주문입니다(INVOICE_ALREADY_REGISTERED) · 가짜 실패";
        }}
      />
    </div>
  </section>

  <section aria-labelledby="h-empty">
    <h2 id="h-empty">빈 상태 5종</h2>
    <div class="empties">
      <EmptyState kind="first-use" title="아직 수집 전입니다" body="최신 수집을 한 번 돌리면 추천 키워드가 여기에 채워집니다.">
        {#snippet action()}<Button kind="primary">최신 수집</Button>{/snippet}
      </EmptyState>
      <EmptyState kind="filter-zero" title="조건에 맞는 초안이 0건입니다" body="‘승인됨’ 탭에 12건이 있습니다." onclear={() => {}} clearLabel="검색 지우기" />
      <EmptyState kind="fetch-failed" title="상품 목록을 불러오지 못했습니다" reason="쿠팡 요청 한도(429) — 잠시 뒤 새로고침하십시오" onretry={() => {}} />
      <EmptyState kind="disconnected" title="작업대 서버에 연결하지 못했습니다" reason="서버에 연결하지 못했습니다 — Failed to fetch · GET /api/v2/today" onretry={() => {}} />
      <EmptyState kind="needs-setup" title="쿠팡 업체코드가 없습니다" body="업체코드를 넣어야 주문·문의·상품을 부를 수 있습니다." href="/settings" reload linkLabel="설정에서 넣기" />
    </div>
  </section>

  <section aria-labelledby="h-asof">
    <h2 id="h-asof">기준 시각</h2>
    <div class="stack">
      <AsOf value={generatedAt} />
      <AsOf value={new Date(Date.now() - 86_400_000).toISOString()} source="쿠팡 정산 API · 최근 30일" />
      <AsOf value={null} note="아직 불러온 자료가 없습니다" />
    </div>
  </section>
</div>

<style>
  .page {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    min-width: 0;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  h2 {
    font-size: var(--fs-section);
    line-height: var(--lh-section);
    font-weight: 600;
  }
  .note {
    color: var(--ink-2);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  .search input {
    width: 240px;
    max-width: 100%;
    min-height: var(--control-h);
    padding: 0 12px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-size: 16px;
  }
  .search input::placeholder {
    color: var(--ink-3);
  }
  .search input:focus-visible {
    border-color: var(--accent);
    outline-offset: 0;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .shown {
    margin-left: auto;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .detail {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .verdict-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    color: var(--ink-2);
  }
  dl {
    display: grid;
    gap: var(--sp-1);
    margin: 0;
  }
  dl div {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-2);
    padding-bottom: var(--sp-1);
    border-bottom: var(--line);
  }
  dt {
    color: var(--ink-2);
  }
  dd {
    margin: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .caption {
    width: 56px;
    color: var(--ink-2);
  }
  .stack {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-1);
  }
  .empties {
    display: grid;
    gap: 0;
  }
  .empties > :global(*) + :global(*) {
    border-top: var(--line);
  }
  @media (max-width: 767.98px) {
    .search {
      flex: 1 1 100%;
    }
    .search input {
      width: 100%;
    }
    .shown {
      margin-left: 0;
    }
  }
</style>
