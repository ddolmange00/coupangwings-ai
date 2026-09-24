<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { MyRequestRes, RequestStatus } from "../api/contract/auth";
  import { cancelMyRequest, fetchMyRequest, login, sendSignup } from "../api/auth";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import BrandMark from "./BrandMark.svelte";
  import { checkLogin, checkSignup, NOTE_MAX, WAIT_RECHECK_MS, waitView, type SignupField } from "./authFlow";
  import { formatAsOf } from "./time";

  /**
   * S0 로그인 · 가입 요청 · 승인 대기(ui/README.md E-3, 목업 S0). 공개 포트에서 로그인 전에만 보인다 —
   * 주인 포트(대표님 기기)는 이 화면을 보지 않는다.
   * 🔴 이 화면이 부르는 것은 인증 API 뿐(로그인 전 데이터 요청 0건). 서버 거절 사유는 그대로 보여준다.
   * 모션(목업 모션 명세): 카드 1회 상승 220ms · 탭 밑줄 200ms · 입력칸 150ms · 대기 화면 교체 — 반복 애니메이션 없음.
   */
  let { onentered }: { onentered: () => Promise<void> } = $props();

  type Tab = "login" | "signup";
  let tab = $state<Tab>("login");

  let lname = $state("");
  let lpw = $state("");
  let showPw = $state(false);
  let lError = $state<string | null>(null);
  let loggingIn = $state(false);

  let sname = $state("");
  let spw = $state("");
  let spw2 = $state("");
  let snote = $state("");
  let sError = $state<{ field: SignupField | null; reason: string } | null>(null);
  let sending = $state(false);

  /** 이 기기가 보낸 요청(없으면 null) */
  let mine = $state<{ status: RequestStatus; name: string; note: string; sentAt: string } | null>(null);
  let checking = $state(false);
  let checkError = $state<string | null>(null);
  let cancelling = $state(false);

  let loginTab = $state<HTMLButtonElement | null>(null);
  let signupTab = $state<HTMLButtonElement | null>(null);

  const view = $derived(mine ? waitView(mine.status) : null);

  async function applyMine(res: MyRequestRes): Promise<void> {
    if (!res.ok) {
      // 404 = 이 기기에서 보낸 요청이 없다 — 폼을 그대로 둔다
      mine = null;
      return;
    }
    mine = { status: res.status, name: res.name, note: res.note, sentAt: res.sentAt };
    if (res.entered) {
      await new Promise((r) => setTimeout(r, 900)); // "승인됐습니다"를 한 번 보여 주고 들어간다
      await onentered();
    }
  }

  async function recheck() {
    checking = true;
    checkError = null;
    const res = await fetchMyRequest();
    checking = false;
    if (!res.ok && "status" in res && res.status !== 404) {
      checkError = res.reason;
      return;
    }
    await applyMine(res);
  }

  onMount(() => {
    void recheck();
    // 대기 중일 때만, 보이는 탭에서만 다시 확인한다.
    const timer = setInterval(() => {
      if (mine?.status === "pending" && document.visibilityState === "visible" && !checking) void recheck();
    }, WAIT_RECHECK_MS);
    return () => clearInterval(timer);
  });

  async function submitLogin() {
    const problem = checkLogin(lname, lpw);
    if (problem) {
      lError = problem;
      return;
    }
    loggingIn = true;
    lError = null;
    const res = await login(lname.trim(), lpw);
    if (!res.ok) {
      loggingIn = false;
      lError = res.reason;
      return;
    }
    await onentered();
  }

  async function submitSignup() {
    const problem = checkSignup({ name: sname, password: spw, confirm: spw2, note: snote });
    if (problem) {
      sError = problem;
      return;
    }
    sending = true;
    sError = null;
    const res = await sendSignup(sname.trim(), spw, snote.trim());
    sending = false;
    if (!res.ok) {
      sError = { field: null, reason: res.reason };
      return;
    }
    spw = "";
    spw2 = "";
    mine = { status: "pending", name: res.name, note: snote.trim(), sentAt: res.sentAt };
  }

  async function cancel() {
    cancelling = true;
    const res = await cancelMyRequest();
    cancelling = false;
    if (!res.ok && "status" in res && res.status !== 409) {
      checkError = res.reason;
      return;
    }
    mine = null;
    tab = "signup";
  }

  function startOver() {
    mine = null;
    tab = "signup";
  }

  async function choose(next: Tab) {
    tab = next;
    lError = null;
    sError = null;
    await tick();
    (next === "login" ? loginTab : signupTab)?.focus();
  }

  function onTabKey(event: KeyboardEvent) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      void choose(tab === "login" ? "signup" : "login");
    }
  }
</script>

<div class="gate">
  <div class="column">
    <div class="brand rise">
      <BrandMark size={56} compact decorative />
      <p class="word">DDOL X <span class="accent">윙스</span></p>
      <p class="tagline">쿠팡 셀러 운영 작업대</p>
    </div>

    <section class="card rise d1" aria-label="로그인">
      {#if mine && view}
        <div class="wait rise">
          <span class="badge {view.tone}" aria-hidden="true">
            {#if mine.status === "pending"}<Icon name="clock" size={24} />
            {:else if mine.status === "active"}<Icon name="check" size={24} />
            {:else}<Icon name="close" size={24} />{/if}
          </span>
          <div class="head">
            <h1>{view.title}</h1>
            <p class="lead">{view.body}</p>
          </div>
          <div class="band {view.tone}" role="status">
            <b>{view.band}</b>
            <span class="num">{formatAsOf(mine.sentAt).text} 보냄</span>
          </div>
          <dl class="facts">
            <dt>이름</dt>
            <dd class="strong">{mine.name}</dd>
            <dt>한마디</dt>
            <dd>{mine.note || "—"}</dd>
            <dt>대표님께 보임</dt>
            <dd class="muted">접속 IP · 기기(브라우저)</dd>
          </dl>
          {#if checkError}<p class="err" role="alert">{checkError}</p>{/if}
          <div class="actions">
            {#if mine.status === "pending"}
              <Button kind="secondary" onclick={() => void recheck()} busy={checking} busyLabel="확인 중…">지금 확인</Button>
              <Button kind="quiet" onclick={() => void cancel()} busy={cancelling} busyLabel="취소하는 중…">요청 취소</Button>
            {:else if mine.status !== "active"}
              <Button kind="secondary" onclick={startOver}>처음으로</Button>
            {/if}
          </div>
        </div>
      {:else}
        <div class="tabs" role="tablist" aria-label="로그인 또는 가입 요청">
          <button
            bind:this={loginTab}
            type="button"
            role="tab"
            class="tab"
            class:on={tab === "login"}
            aria-selected={tab === "login"}
            tabindex={tab === "login" ? 0 : -1}
            onclick={() => void choose("login")}
            onkeydown={onTabKey}>로그인</button
          >
          <button
            bind:this={signupTab}
            type="button"
            role="tab"
            class="tab"
            class:on={tab === "signup"}
            aria-selected={tab === "signup"}
            tabindex={tab === "signup" ? 0 : -1}
            onclick={() => void choose("signup")}
            onkeydown={onTabKey}>가입 요청</button
          >
          <span class="ind" class:right={tab === "signup"} aria-hidden="true"></span>
        </div>

        {#if tab === "login"}
          <form
            class="form swap"
            novalidate
            onsubmit={(e) => {
              e.preventDefault();
              void submitLogin();
            }}
          >
            <div class="head">
              <h1>다시 오셨네요</h1>
              <p class="lead">승인받은 이름과 비밀번호로 들어옵니다.</p>
            </div>
            <div class="field">
              <label for="l-name">이름</label>
              <input id="l-name" autocomplete="username" bind:value={lname} placeholder="예: 민수" disabled={loggingIn} aria-invalid={lError !== null} />
            </div>
            <div class="field">
              <label for="l-pw">비밀번호</label>
              <div class="pw">
                <input
                  id="l-pw"
                  type={showPw ? "text" : "password"}
                  autocomplete="current-password"
                  bind:value={lpw}
                  disabled={loggingIn}
                  aria-invalid={lError !== null}
                  aria-describedby={lError ? "l-err" : undefined}
                />
                <button type="button" class="eye" aria-label={showPw ? "비밀번호 숨기기" : "비밀번호 보기"} aria-pressed={showPw} onclick={() => (showPw = !showPw)}>
                  <Icon name="eye" />
                </button>
              </div>
            </div>
            {#if lError}<p id="l-err" class="err" role="alert"><Icon name="alert" size={16} />{lError}</p>{/if}
            <Button kind="primary" type="submit" full busy={loggingIn} busyLabel="확인 중…">로그인</Button>
            <p class="switch">처음이면 <button type="button" class="link" onclick={() => void choose("signup")}>가입 요청</button>을 보내 주십시오.</p>
          </form>
        {:else}
          <form
            class="form swap"
            novalidate
            onsubmit={(e) => {
              e.preventDefault();
              void submitSignup();
            }}
          >
            <div class="head">
              <h1>같이 쓰기 요청</h1>
              <p class="lead">이름과 비밀번호를 정해 보내면 대표님이 승인합니다. 승인 전에는 아무 데이터도 보이지 않습니다.</p>
            </div>
            <div class="field">
              <label for="s-name">이름 <span class="hint">2~12자</span></label>
              <input id="s-name" autocomplete="username" bind:value={sname} placeholder="예: 민수" disabled={sending} aria-invalid={sError?.field === "name"} />
            </div>
            <div class="two">
              <div class="field">
                <label for="s-pw">비밀번호 <span class="hint">8자 이상</span></label>
                <input id="s-pw" type="password" autocomplete="new-password" bind:value={spw} disabled={sending} aria-invalid={sError?.field === "password"} />
              </div>
              <div class="field">
                <label for="s-pw2">한 번 더</label>
                <input id="s-pw2" type="password" autocomplete="new-password" bind:value={spw2} disabled={sending} aria-invalid={sError?.field === "confirm"} />
              </div>
            </div>
            <div class="field">
              <label for="s-note">대표님께 한마디 <span class="hint">선택 · {NOTE_MAX}자</span></label>
              <input id="s-note" bind:value={snote} maxlength={NOTE_MAX} placeholder="예: 형 나 민수, 같이 소싱 보자" disabled={sending} aria-invalid={sError?.field === "note"} />
            </div>
            {#if sError}<p class="err" role="alert"><Icon name="alert" size={16} />{sError.reason}</p>{/if}
            <Button kind="primary" type="submit" full busy={sending} busyLabel="보내는 중…">요청 보내기</Button>
          </form>
        {/if}
      {/if}
    </section>

    <div class="foot rise d2">
      <p class="owner"><Icon name="lock" size={16} />대표님 기기(Tailscale)로 들어오면 이 화면 없이 바로 열립니다</p>
      <p class="fine">https 공개 주소 · 비밀번호는 복원할 수 없게 저장 · 5번 틀리면 10분 잠김</p>
    </div>
  </div>
</div>

<style>
  .gate {
    display: flex;
    min-height: 100dvh;
    align-items: center;
    justify-content: center;
    padding: var(--sp-3) 16px;
    background: var(--canvas);
  }
  .column {
    display: flex;
    width: min(420px, 100%);
    flex-direction: column;
    gap: 20px;
  }
  .brand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .word {
    font-size: var(--fs-title);
    font-weight: 700;
    line-height: var(--lh-title);
  }
  .accent {
    color: var(--accent);
  }
  .tagline {
    color: var(--ink-2);
    font-size: var(--fs-table);
  }
  .card {
    overflow: hidden;
    border: var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.04);
  }
  .tabs {
    position: relative;
    display: flex;
    padding: 0 8px;
    border-bottom: var(--line);
  }
  .tab {
    flex: 1;
    height: 44px;
    border: 0;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    background: transparent;
    color: var(--ink-2);
    font-size: var(--fs-body);
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-out-quart),
      color var(--dur-fast) var(--ease-out-quart);
  }
  /* 역할 "가리킴" */
  .tab:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  .tab.on {
    color: var(--ink);
    font-weight: 700;
  }
  .tab:focus-visible {
    outline-offset: -2px;
  }
  /* 역할 "위치" — 보라 3px 밑줄 */
  .ind {
    position: absolute;
    bottom: -1px;
    left: 8px;
    width: calc(50% - 8px);
    height: 3px;
    background: var(--accent);
    transition: transform var(--dur) var(--ease-out-quart);
  }
  .ind.right {
    transform: translateX(100%);
  }
  .form,
  .wait {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 28px 32px 32px;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  h1 {
    font-size: var(--fs-title);
    font-weight: 700;
    line-height: var(--lh-title);
  }
  .lead {
    color: var(--ink-2);
    font-size: var(--fs-table);
    line-height: 1.55;
  }
  .field {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 6px;
  }
  label {
    font-size: var(--fs-table);
    font-weight: 500;
  }
  .hint {
    color: var(--ink-3);
    font-weight: 400;
  }
  input {
    width: 100%;
    height: 44px;
    padding: 0 12px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    font-size: var(--fs-body);
    transition:
      border-color var(--dur-fast) var(--ease-out-quart),
      box-shadow var(--dur-fast) var(--ease-out-quart);
  }
  input:focus {
    border-color: var(--accent);
    outline: none;
    box-shadow: 0 0 0 3px rgb(143 47 196 / 0.18);
  }
  input[aria-invalid="true"] {
    border-color: var(--danger);
  }
  .two {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .pw {
    position: relative;
  }
  .pw input {
    padding-right: 44px;
  }
  .eye {
    position: absolute;
    top: 4px;
    right: 4px;
    display: inline-flex;
    width: 36px;
    height: 36px;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }
  .eye:hover,
  .eye[aria-pressed="true"] {
    background: var(--hover);
    color: var(--ink);
  }
  .err {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    color: var(--danger);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.5;
    animation: errin var(--dur-fast) var(--ease-out-quart) both;
  }
  .switch {
    color: var(--ink-2);
    font-size: 13px;
    text-align: center;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .badge {
    display: inline-flex;
    width: 48px;
    height: 48px;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-pill);
  }
  .band {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    padding: 0 14px;
    border-radius: var(--radius-md);
    font-size: var(--fs-table);
    transition: background-color var(--dur) var(--ease-out-quart);
  }
  .band .num {
    color: var(--ink-2);
  }
  .progress {
    background: var(--accent-tint);
    color: var(--accent-strong);
  }
  .ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .facts {
    display: grid;
    grid-template-columns: 110px minmax(0, 1fr);
    row-gap: 8px;
    margin: 0;
    font-size: var(--fs-table);
  }
  .facts dt {
    color: var(--ink-2);
  }
  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .strong {
    font-weight: 600;
  }
  .muted {
    color: var(--ink-2);
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .foot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    text-align: center;
  }
  .owner {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 500;
  }
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .rise {
    animation: rise 220ms var(--ease-out-quart) both;
  }
  .d1 {
    animation-delay: 60ms;
  }
  .d2 {
    animation-delay: 100ms;
  }
  .swap {
    animation: swap var(--dur-fast) var(--ease-out-quart) both;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  @keyframes swap {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  @keyframes errin {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  @media (max-width: 479.98px) {
    .form,
    .wait {
      padding: 24px 20px 24px;
    }
    .two {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
