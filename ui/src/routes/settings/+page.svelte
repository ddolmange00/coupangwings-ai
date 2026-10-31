<script lang="ts">
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { slide } from "svelte/transition";
  import type { Account, ActivityRow, PeopleAction } from "$lib/api/contract/auth";
  import { actOnPerson, saveSecurity } from "$lib/api/auth";
  import { initialOf } from "$lib/shell/nameFlow";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { isWarningAction, LOG_KINDS, SETTINGS_TABS, uaLabel, type LogKind } from "$lib/shell/people";
  import { formatAsOf } from "$lib/shell/time";
  import DataTable from "$lib/ui/DataTable.svelte";
  import type { Column } from "$lib/ui/dataTable";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
  import { DUR, easeOut, ms } from "$lib/ui/motion";
  import { saveDeskPolicy } from "$lib/api/settings";
  import KeysTab from "$lib/settings/KeysTab.svelte";
  import type { PageProps } from "./$types";

  /**
   * S14 설정 — 주인 전용(ui/README.md E-3, 목업 "S14 설정 · 사람 승인 · 작업 기록").
   * 탭 = 사람 · 작업 기록 · 연결·키 · 공개 주소·보안. 모든 쓰기는 인라인 2단 확인(B-1 #18).
   */
  let { data }: PageProps = $props();

  const asOf = $derived(
    (data.people?.ok ? data.people.asOf : null) ??
      (data.activity?.ok ? data.activity.asOf : null) ??
      (data.security?.ok ? data.security.asOf : null) ??
      (data.keys?.ok ? data.keys.asOf : null),
  );
  $effect(() => {
    setPage("설정", asOf, "");
  });

  const tabHref = (id: string) => `${resolve("/settings")}?tab=${id}`;
  const tabIndex = $derived(SETTINGS_TABS.findIndex((t) => t.id === data.tab));

  // 요청 수(상단 알림)와 이 화면 자료를 함께 다시 읽는다
  const refresh = () => Promise.all([invalidate("app:settings"), invalidate("app:me")]);
  let queueMsg = $state("");
  async function saveQueue(form: FormData) {
    queueMsg = "";
    const num = (key: string) => Number(form.get(key));
    const res = await saveDeskPolicy({
      shortlistLimit: num("shortlistLimit"),
      minProfitWon: num("minProfitWon"),
      undercutWon: num("undercutWon"),
      priceFreshHours: num("priceFreshHours"),
      minMarginRate: num("minMarginRate"),
      llmProvider: form.get("llmProvider") === "agent" ? "agent" : "auto",
    });
    queueMsg = res.ok ? "저장했습니다. 다음 승인 대기 컷부터 적용됩니다." : res.reason;
    if (res.ok) await refresh();
  }

  async function act(id: number, action: PeopleAction): Promise<string | null> {
    const res = await actOnPerson(id, action);
    if (!res.ok) return res.reason;
    await refresh();
    return null;
  }

  // ───── 계정 표 ─────
  type AccountRow = { key: string; name: string; owner: boolean; account: Account | null };
  const accountRows = $derived<AccountRow[]>(
    data.people?.ok
      ? [
          { key: "owner", name: data.people.owner.name, owner: true, account: null },
          ...data.people.accounts.map((a) => ({ key: `u${a.id}`, name: a.name, owner: false, account: a })),
        ]
      : [],
  );
  const lastSeen = (r: AccountRow) => (r.owner ? null : (r.account?.lastSeenAt ?? null));
  const accountColumns: Column<AccountRow>[] = [
    { id: "name", header: "이름", value: (r) => r.name, rowHeader: true, core: true, cell: nameCell, width: "26%" },
    { id: "login", header: "로그인 방식", value: (r) => (r.owner ? "Tailscale 기기 · 자동" : "이름 + 비밀번호"), sortable: false },
    { id: "device", header: "기기", value: (r) => (r.owner ? "대표님 기기" : uaLabel(r.account?.lastUserAgent ?? null)), sortable: false },
    { id: "seen", header: "마지막 접속", value: (r) => (r.owner ? "지금" : lastSeen(r)), cell: seenCell, core: true },
    { id: "actions", header: "", value: () => null, sortable: false, cell: actionCell, core: true, width: "300px" },
  ];

  // ───── 작업 기록 ─────
  const kinds = LOG_KINDS;
  const whoOptions = $derived.by(() => {
    const names = new Set<string>();
    if (data.activity?.ok) for (const r of data.activity.rows) names.add(r.who);
    if (data.who) names.add(data.who);
    return [...names].sort((a, b) => a.localeCompare(b, "ko"));
  });
  function filterHref(who: string | null, kind: LogKind): string {
    const q = new URLSearchParams({ tab: "log" });
    if (who) q.set("who", who);
    if (kind !== "all") q.set("kind", kind);
    return `${resolve("/settings")}?${q.toString()}`;
  }
  const go = (href: string) => goto(href, { keepFocus: true, noScroll: true });
  const logColumns: Column<ActivityRow>[] = [
    { id: "at", header: "시각", value: (r) => r.at, cell: atCell, width: "120px", core: true },
    { id: "who", header: "사람", value: (r) => r.who, width: "120px", core: true },
    { id: "action", header: "행동", value: (r) => r.action, rowHeader: true, cell: actionText, core: true },
    { id: "target", header: "대상", value: (r) => r.target || null },
    { id: "detail", header: "내용", value: (r) => r.detail ?? null },
    { id: "ip", header: "접속", value: (r) => r.ip || null, width: "150px" },
  ];

  // ───── 보안 ─────
  async function setSignup(open: boolean): Promise<string | null> {
    const res = await saveSecurity(open);
    if (!res.ok) return res.reason;
    await refresh();
    return null;
  }
</script>

{#snippet nameCell(r: AccountRow)}
  <span class="who">
    <span class="initial" class:partner={!r.owner} aria-hidden="true">{initialOf(r.name)}</span>
    <span class="nm">{r.name}</span>
    {#if r.owner}<span class="tag owner">주인</span>{:else}<span class="tag">동업자</span>{/if}
    {#if r.account?.status === "blocked"}<span class="tag danger">차단됨</span>{/if}
  </span>
{/snippet}

{#snippet seenCell(r: AccountRow)}
  {#if r.owner}<span class="ok">지금 접속 중</span>
  {:else if r.account?.lastSeenAt}<span class="num">{formatAsOf(r.account.lastSeenAt).text}</span>
  {:else}<span class="muted">아직 접속 전</span>{/if}
{/snippet}

{#snippet actionCell(r: AccountRow)}
  {#if r.owner}
    <span class="muted small">주인 계정은 바꿀 수 없습니다</span>
  {:else if r.account}
    {@const a = r.account}
    <div class="acts">
      {#if a.status === "active"}
        <InlineConfirm
          label="로그아웃시키기"
          confirmLabel="로그아웃시키기"
          busyLabel="끊는 중…"
          message={`${a.name} 님을 모든 기기에서 로그아웃시킵니다. 다시 로그인하면 들어올 수 있습니다.`}
          onconfirm={() => act(a.id, "logout-all")}
        />
        <InlineConfirm
          label="차단"
          confirmLabel="차단 확정"
          busyLabel="차단하는 중…"
          message={`${a.name} 님을 즉시 끊고 로그인을 막습니다. 차단은 나중에 풀 수 있습니다.`}
          onconfirm={() => act(a.id, "block")}
        />
      {:else}
        <InlineConfirm
          label="차단 풀기"
          confirmLabel="차단 풀기"
          busyLabel="푸는 중…"
          message={`${a.name} 님이 다시 이름과 비밀번호로 로그인할 수 있게 됩니다.`}
          onconfirm={() => act(a.id, "unblock")}
        />
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet atCell(r: ActivityRow)}
  <time class="num" datetime={r.at} title={formatAsOf(r.at).full}>{formatAsOf(r.at).text}</time>
{/snippet}

{#snippet actionText(r: ActivityRow)}
  <span class:warn={isWarningAction(r.action) || r.result === "fail"} class:pending={r.result === "attempt"}>{#if r.kind === "coupang"}<span class="kc">쿠팡</span>{/if}{r.action}{#if r.result === "attempt"} · 결과 없음{/if}</span>
{/snippet}

<div class="settings">
  <p class="nest">
    <a href={resolve("/partner")}>파트너</a>
    <a href={resolve("/sourcing/setup")}>소싱 기준</a>
  </p>
  <p class="owner-only"><span class="tag owner">주인 전용</span> 동업자 계정에는 이 메뉴가 없고, 주소로 들어와도 서버가 거부합니다</p>

  <nav class="tabs" aria-label="설정 구역">
    {#each SETTINGS_TABS as t (t.id)}
      <a
        class="tab"
        class:on={t.id === data.tab}
        href={tabHref(t.id)}
        aria-current={t.id === data.tab ? "page" : undefined}
        data-sveltekit-noscroll
      >
        {t.label}
        {#if t.id === "people" && data.people?.ok && data.people.requests.length > 0}
          <span class="cnt num">{data.people.requests.length}</span>
        {/if}
      </a>
    {/each}
    <span class="ind" style:--i={tabIndex} aria-hidden="true"></span>
  </nav>

  {#if data.tab === "people"}
    {#if data.people && !data.people.ok}
      <EmptyState kind="fetch-failed" title="사람 목록을 읽지 못했습니다" reason={data.people.reason} onretry={() => void refresh()} retryLabel="다시 읽기" />
    {:else if data.people?.ok}
      <section aria-labelledby="req-title" class="block">
        <div class="h">
          <h2 id="req-title">가입 요청</h2>
          <span class="sub">공개 주소에서 들어온 요청 · 승인 전에는 아무 데이터도 못 봅니다</span>
        </div>
        {#if data.people.requests.length === 0}
          <EmptyState kind="first-use" title="대기 중인 가입 요청이 없습니다" body="친구가 공개 주소에서 가입 요청을 보내면 여기와 화면 상단에 뜹니다." />
        {:else}
          <ul class="requests">
            {#each data.people.requests as q (q.id)}
              <!-- 승인·거절로 빠지는 요청은 200ms 에 접히며 사라진다 -->
              <li class="req" out:slide={{ duration: ms(DUR), easing: easeOut }}>
                <span class="initial partner big" aria-hidden="true">{initialOf(q.name)}</span>
                <div class="req-body">
                  <p class="req-head"><b>{q.name}</b> <span class="muted num">{formatAsOf(q.requestedAt).text} 요청</span></p>
                  {#if q.note}<p class="note">“{q.note}”</p>{/if}
                  <dl class="facts">
                    <div><dt>접속 IP</dt><dd class="mono">{q.ip}</dd></div>
                    <div><dt>기기</dt><dd>{uaLabel(q.userAgent)}</dd></div>
                    <div>
                      <dt>이 IP 로그인 실패(24시간)</dt>
                      <dd class="num" class:warn={q.loginFailures24h > 0}>{q.loginFailures24h}회</dd>
                    </div>
                  </dl>
                </div>
                <div class="req-acts">
                  <InlineConfirm
                    kind="primary"
                    label="승인"
                    confirmLabel="승인 확정"
                    busyLabel="승인하는 중…"
                    message={`${q.name} 님을 동업자로 승인할까요? 설정·작업 기록을 뺀 모든 작업 — 쿠팡 등록, 가격 수정, 주문 승인까지 — 을 할 수 있게 됩니다.`}
                    onconfirm={() => act(q.id, "approve")}
                  />
                  <InlineConfirm
                    label="거절"
                    confirmLabel="거절 확정"
                    busyLabel="거절하는 중…"
                    message="요청을 거절할까요? 같은 IP 에서는 24시간 동안 다시 요청할 수 없습니다."
                    onconfirm={() => act(q.id, "reject")}
                  />
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>

      <section aria-labelledby="acc-title" class="block">
        <div class="h"><h2 id="acc-title">계정</h2></div>
        <DataTable rows={accountRows} columns={accountColumns} key={(r) => r.key} label="계정" />
      </section>

      <section aria-labelledby="perm-title" class="block">
        <div class="h"><h2 id="perm-title">동업자가 할 수 있는 것</h2></div>
        <ul class="perm">
          <li class="yes"><Icon name="check" size={16} />키워드 검색 · 추천 · 소싱 조회</li>
          <li class="no"><Icon name="close" size={16} />설정 · API 키 · 연결 · 기준값</li>
          <li class="yes"><Icon name="check" size={16} />상세페이지 검수 · 수정 · 쿠팡 등록</li>
          <li class="no"><Icon name="close" size={16} />작업 기록 보기</li>
          <li class="yes"><Icon name="check" size={16} />내 상품 수정 · 주문 · 문의 · 반품 처리</li>
          <li class="no"><Icon name="close" size={16} />가입 승인 · 차단 · 목표·시장 설정 저장</li>
          <li class="yes"><Icon name="check" size={16} />성과 · 정산 보기 · AI 상담</li>
        </ul>
      </section>
    {/if}
  {:else if data.tab === "log"}
    <section class="block" aria-label="작업 기록">
      <div class="filters">
        <span class="flabel">사람</span>
        <FilterChip label="전체" on={data.who === null} onchange={() => void go(filterHref(null, data.kind))} />
        {#each whoOptions as w (w)}
          <FilterChip label={w} on={data.who === w} onchange={(next) => void go(filterHref(next ? w : null, data.kind))} />
        {/each}
        <span class="gap"></span>
        <span class="flabel">종류</span>
        {#each kinds as k (k.id)}
          <FilterChip label={k.label} on={data.kind === k.id} onchange={() => void go(filterHref(data.who, k.id))} />
        {/each}
      </div>
      {#if data.activity && !data.activity.ok}
        <EmptyState kind="fetch-failed" title="작업 기록을 읽지 못했습니다" reason={data.activity.reason} onretry={() => void refresh()} retryLabel="다시 읽기" />
      {:else if data.activity?.ok}
        <DataTable rows={data.activity.rows} columns={logColumns} key={(r) => `${r.at}-${r.who}-${r.action}-${r.target}`} label="작업 기록" sort={{ id: "at", dir: "desc" }}>
          {#snippet empty()}
            {#if data.who !== null || data.kind !== "all"}
              <EmptyState kind="filter-zero" title="조건에 맞는 기록이 없습니다" onclear={() => void go(filterHref(null, "all"))} clearLabel="조건 지우기" />
            {:else}
              <EmptyState kind="first-use" title="아직 기록이 없습니다" body="로그인·초안 판정·쿠팡 쓰기가 생기면 사람·시각과 함께 여기에 쌓입니다." />
            {/if}
          {/snippet}
        </DataTable>
        {#each data.activity.issues as issue, i (i)}<p class="issue" role="alert">{issue}</p>{/each}
        <p class="fine">
          계정·로그인 · 초안 판정 · 쿠팡 쓰기(등록·가격·재고·판매 상태·주문 승인·송장·문의 답변·반품) · 그 밖 작업을 시각순으로 합쳤습니다.
          쿠팡 쓰기는 시도와 결과를 한 줄로 묶고, 결과가 없으면 "결과 없음"으로 남깁니다. 기록은 지우거나 고칠 수 없습니다.
        </p>
      {/if}
    </section>
  {:else if data.tab === "keys"}
    {#if data.keys && !data.keys.ok}
      <EmptyState kind="fetch-failed" title="연결·키를 읽지 못했습니다" reason={data.keys.reason} onretry={() => void refresh()} retryLabel="다시 읽기" />
    {:else if data.keys?.ok}
      <KeysTab initial={data.keys} />
    {/if}
  {:else if data.tab === "security"}
    {#if data.security && !data.security.ok}
      <EmptyState kind="fetch-failed" title="보안 설정을 읽지 못했습니다" reason={data.security.reason} onretry={() => void refresh()} retryLabel="다시 읽기" />
    {:else if data.security?.ok}
      {@const open = data.security.signupOpen}
      <section class="block" aria-label="공개 주소 · 보안">
        <dl class="sec">
          <div class="sec-row">
            <dt>공개 주소</dt>
            <dd>
              <p>동업자는 Tailscale Funnel 이 연 https 주소로 들어옵니다. Funnel 은 <b>공개 포트</b>만 가리켜야 합니다.</p>
              <p class="mono small">tailscale funnel --bg --https=443 http://127.0.0.1:[KAIBRA_PUBLIC_PORT]</p>
              <p class="small muted">끌 때: <span class="mono">tailscale funnel --https=443 off</span> · 주인 포트(3000)는 절대 funnel 하지 않습니다</p>
            </dd>
            <dd class="state"><span class="muted">앱에서 켜고 끄지 않음</span></dd>
          </div>
          <div class="sec-row">
            <dt>가입 요청 받기</dt>
            <dd><p class="muted">끄면 새 가입 요청을 받지 않습니다. 이미 승인한 동업자는 그대로 로그인합니다.</p></dd>
            <dd class="state">
              <b class={open ? "ok" : "danger"}>{open ? "켜짐" : "꺼짐"}</b>
              <InlineConfirm
                label={open ? "끄기" : "켜기"}
                confirmLabel={open ? "요청 받기 끄기" : "요청 받기 켜기"}
                busyLabel="바꾸는 중…"
                message={open ? "새 가입 요청을 받지 않습니다." : "공개 주소에서 다시 가입 요청을 받습니다."}
                onconfirm={() => setSignup(!open)}
              />
            </dd>
          </div>
          <div class="sec-row">
            <dt>로그인 실패 제한</dt>
            <dd><p class="muted">같은 IP 에서 10분에 5번 틀리면 10분 잠김 · 가입 요청도 10분 5번</p></dd>
            <dd class="state num">5회 / 10분</dd>
          </div>
          <div class="sec-row">
            <dt>로그인 유지</dt>
            <dd><p class="muted">https 전용 쿠키 · 차단하거나 로그아웃시키면 즉시 끊김</p></dd>
            <dd class="state num">30일</dd>
          </div>
          <div class="sec-row">
            <dt>비밀번호 저장</dt>
            <dd><p class="muted">복원할 수 없는 해시(argon2id)로만 저장 · 원문은 어디에도 없음</p></dd>
            <dd class="state">—</dd>
          </div>
          <div class="sec-row">
            <dt>주인 알아보기</dt>
            <dd><p class="muted">주인 포트(대표님 기기 · Tailscale serve)로 들어오면 주인 — 공개 포트에서는 누구도 주인이 될 수 없음</p></dd>
            <dd class="state">포트로 구분</dd>
          </div>
        </dl>
      </section>
    {/if}
  {:else if data.tab === "queue"}
    {#if data.desk && !data.desk.ok}
      <EmptyState kind="fetch-failed" title="승인 기준을 읽지 못했습니다" reason={data.desk.reason} onretry={() => void refresh()} retryLabel="다시 읽기" />
    {:else if data.desk?.ok}
      {@const desk = data.desk}
      <form class="block" onsubmit={(e) => { e.preventDefault(); void saveQueue(new FormData(e.currentTarget)); }}>
        <h2>승인 대기</h2>
        <p class="fine">상위 이 건수만 승인 대기에 올립니다. 나머지는 탈락 또는 보류로 남고, 지우지 않습니다.</p>
        <label>승인 대기 수 <input name="shortlistLimit" type="number" min="1" max="200" value={desk.shortlistLimit} /></label>
        <label>최소 이익(원) <input name="minProfitWon" type="number" min="0" step="100" value={desk.minProfitWon} /></label>
        <label>내리는 폭(원) <input name="undercutWon" type="number" min="0" step="10" value={desk.undercutWon} /></label>
        <label>가격 유효 시간 <input name="priceFreshHours" type="number" min="1" max="336" value={desk.priceFreshHours} /></label>
        <label>최소마진율 (0.1 = 10%) <input name="minMarginRate" type="number" min="0" max="0.99" step="0.01" value={desk.minMarginRate} /></label>
        <label>LLM
          <select name="llmProvider">
            <option value="auto" selected={desk.llmProvider === "auto"}>자동 (Ollama 후 Claude)</option>
            <option value="agent" selected={desk.llmProvider === "agent"}>에이전트 (Ollama를 부르지 않음)</option>
          </select>
        </label>
        <button type="submit">저장</button>
        {#if queueMsg}<p class="fine" role="status">{queueMsg}</p>{/if}
      </form>
    {/if}
  {/if}
</div>

<style>
  .nest {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin: 0;
    font-size: 0.875rem;
  }
  .nest a {
    color: var(--accent-strong);
  }
  .settings {
    display: flex;
    max-width: 1120px;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .owner-only {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .tabs {
    position: relative;
    display: flex;
    border-bottom: var(--line);
    --w: 140px;
  }
  .tab {
    display: inline-flex;
    width: var(--w);
    min-height: 48px;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    color: var(--ink-2);
    font-size: var(--fs-table);
    font-weight: 500;
    text-decoration: none;
    transition:
      background-color var(--dur-fast) var(--ease-out-quart),
      color var(--dur-fast) var(--ease-out-quart);
  }
  .tab:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .tab.on {
    color: var(--ink);
    font-weight: 700;
  }
  .ind {
    position: absolute;
    bottom: -1px;
    left: 0;
    width: var(--w);
    height: 3px;
    background: var(--accent);
    transform: translateX(calc(var(--i) * 100%));
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .cnt {
    min-width: 20px;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--accent);
    color: var(--surface);
    font-size: var(--fs-aux);
    font-weight: 700;
    line-height: 20px;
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
    gap: 10px;
  }
  h2 {
    font-size: var(--fs-section);
    font-weight: 600;
    line-height: var(--lh-section);
  }
  .sub,
  .muted {
    color: var(--ink-2);
  }
  .small {
    font-size: 13px;
  }
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    line-height: 1.5;
  }
  .requests {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .req {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-2);
    padding: 18px 20px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .req-body {
    display: flex;
    min-width: 240px;
    flex: 1;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .req-head b {
    font-size: 17px;
    font-weight: 700;
  }
  .note {
    font-size: var(--fs-body);
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 20px;
    margin: 0;
    font-size: 13px;
  }
  .facts div {
    display: inline-flex;
    gap: 6px;
  }
  .facts dt {
    color: var(--ink-2);
  }
  .facts dd {
    margin: 0;
  }
  .req-acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .who {
    display: inline-flex;
    min-width: 0;
    align-items: center;
    gap: 8px;
  }
  .nm {
    font-weight: 600;
  }
  .initial {
    display: inline-grid;
    width: 28px;
    height: 28px;
    flex: none;
    place-items: center;
    border-radius: var(--radius-pill);
    background: var(--ink);
    color: var(--surface);
    font-size: 13px;
    font-weight: 600;
  }
  .initial.partner {
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-weight: 700;
  }
  .initial.big {
    width: 44px;
    height: 44px;
    font-size: 17px;
  }
  .tag {
    flex: none;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .tag.owner {
    background: none;
    color: var(--ink);
    box-shadow: inset 0 0 0 1.5px var(--ink);
  }
  .tag.danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .ok {
    color: var(--ok);
    font-weight: 600;
  }
  .danger,
  .warn {
    color: var(--danger);
    font-weight: 600;
  }
  .pending {
    color: var(--warn);
    font-weight: 600;
  }
  .kc {
    margin-right: 6px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .issue {
    margin: 0;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  .perm {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 32px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: var(--fs-table);
  }
  .perm li {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .perm .yes :global(svg) {
    color: var(--ok);
  }
  .perm .no :global(svg) {
    color: var(--danger);
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .flabel {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .gap {
    width: var(--sp-2);
  }
  .sec {
    display: flex;
    max-width: 960px;
    flex-direction: column;
    margin: 0;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .sec-row {
    display: grid;
    grid-template-columns: 180px minmax(0, 1fr) 240px;
    align-items: center;
    column-gap: var(--sp-2);
    min-height: 56px;
    padding: 12px 20px;
  }
  .sec-row + .sec-row {
    border-top: 1px solid var(--surface-2);
  }
  .sec-row dt {
    font-weight: 600;
  }
  .sec-row dd {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 4px;
    margin: 0;
  }
  .sec-row .state {
    align-items: flex-end;
    font-size: 13px;
    text-align: right;
  }
  @media (max-width: 767.98px) {
    .tabs {
      --w: 25%;
    }
    .perm {
      grid-template-columns: minmax(0, 1fr);
    }
    .sec-row {
      grid-template-columns: minmax(0, 1fr);
      row-gap: 6px;
    }
    .sec-row .state {
      align-items: flex-start;
      text-align: left;
    }
  }
</style>
