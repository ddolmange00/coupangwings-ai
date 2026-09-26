<script lang="ts">
  import type { CheckRes, KeyGroup, SettingsBody } from "$lib/api/contract/settings";
  import type { CallFail } from "$lib/api/client";
  import { checkConnections, saveKeys, saveOutboundShipping, saveTarget } from "$lib/api/settings";
  import Button from "$lib/ui/Button.svelte";

  /**
   * S14 연결·키 — 연결 진단 · 선행 조건 부족 · 키("설정됨 · N자"만, 새 값은 password 칸) · 로컬 AI · 시장가 공급자 · 기준값 · 목표 · 데이터 경로.
   * 🔴 키 값은 응답·화면 어디에도 없다. 저장하면 칸을 비운다(입력한 값도 화면에 남기지 않는다).
   */
  let { initial }: { initial: SettingsBody } = $props();
  let fresh = $state<SettingsBody | null>(null);
  const s = $derived(fresh ?? initial);

  // 그룹별 입력 — 저장 뒤 비운다
  let inputs = $state<Record<string, string>>({});
  let clears = $state<Record<string, boolean>>({});
  let busy = $state<string | null>(null);
  let msg = $state<{ group: string; tone: "ok" | "danger"; text: string } | null>(null);
  const dirty = (g: KeyGroup) => g.fields.some((f) => (inputs[f.key] ?? "").trim() !== "" || clears[f.key]);

  async function save(g: KeyGroup) {
    busy = g.id;
    msg = null;
    const values: Record<string, string> = {};
    const clear: string[] = [];
    for (const f of g.fields) {
      const v = (inputs[f.key] ?? "").trim();
      if (v) values[f.key] = v;
      else if (clears[f.key]) clear.push(f.key);
    }
    const r = await saveKeys({ values, clear });
    busy = null;
    if (!r.ok) {
      msg = { group: g.id, tone: "danger", text: `저장하지 못했습니다 — ${r.reason}` };
      return;
    }
    fresh = r;
    for (const f of g.fields) {
      inputs[f.key] = "";
      clears[f.key] = false;
    }
    msg = { group: g.id, tone: "ok", text: `${Object.keys(values).length + clear.length}개를 저장했습니다 — 값은 화면에 남기지 않습니다` };
  }

  let check = $state<CheckRes | CallFail | null>(null);
  let checking = $state(false);
  async function runCheck() {
    checking = true;
    check = await checkConnections();
    checking = false;
  }

  let target = $state("");
  let targetMsg = $state<{ tone: "ok" | "danger"; text: string } | null>(null);
  async function saveGoal() {
    busy = "target";
    targetMsg = null;
    const n = Number(target.replace(/[,\s원]/g, ""));
    const r = await saveTarget({ monthlyTarget: n });
    busy = null;
    if (!r.ok) {
      targetMsg = { tone: "danger", text: r.reason };
      return;
    }
    fresh = r;
    target = "";
    targetMsg = { tone: "ok", text: "이번 달 목표를 저장했습니다 — 오늘 화면 목표 줄이 이 값을 씁니다" };
  }

  let outbound = $state("");
  let outboundMsg = $state<{ tone: "ok" | "danger"; text: string } | null>(null);
  async function saveOutbound() {
    busy = "outbound";
    outboundMsg = null;
    const n = Number(outbound.replace(/[,\s원]/g, ""));
    const r = await saveOutboundShipping({ outboundShippingFee: n });
    busy = null;
    if (!r.ok) {
      outboundMsg = { tone: "danger", text: r.reason };
      return;
    }
    fresh = r;
    outbound = "";
    outboundMsg = { tone: "ok", text: `사입 출고 택배비를 ${won(r.outboundShipping.fee)}으로 저장했습니다` };
  }
  const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
  const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
</script>

<div class="keys">
  <section class="block" aria-labelledby="diag-title">
    <div class="bh">
      <h3 id="diag-title">연결 진단</h3>
      <Button kind="primary" busy={checking} busyLabel="확인하는 중…" onclick={() => void runCheck()}>연결 확인</Button>
    </div>
    <p class="fine">쿠팡·네이버 검색광고에 실제로 한 번씩 물어봅니다(외부 호출). 시장가 체인은 유료라 설정만 봅니다.</p>
    {#if check && !check.ok}
      <p class="msg danger" role="alert">진단하지 못했습니다 — {check.reason}</p>
    {:else if check?.ok}
      <ul class="diag">
        {#each check.rows as r (r.id)}
          <li class:ok={r.ok === true} class:bad={r.ok === false}>
            <span class="mk">{r.ok === true ? "연결됨" : r.ok === false ? "실패" : "설정 확인"}</span>
            <b>{r.label}</b>
            <span class="d">{r.detail}{r.ms !== null ? ` · ${r.ms}ms` : ""}</span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if s.missing.length}
      <div class="missing" role="status">
        <b>선행 조건 부족 {s.missing.length}건</b>
        <ul>{#each s.missing as m (m.key)}<li>{m.label} 미설정 → {m.pages.join(" · ")} 막힘</li>{/each}</ul>
      </div>
    {/if}
  </section>

  {#each s.groups as g (g.id)}
    <section class="block" aria-labelledby="g-{g.id}">
      <h3 id="g-{g.id}">{g.title}</h3>
      <p class="fine">{g.note}</p>
      {#if g.id === "ai"}
        <p class="line" class:warnline={!s.ai.available}>지금 — {s.ai.available ? `${s.ai.provider === "ollama" ? "로컬(Ollama)" : "Claude 폴백"} · ${s.ai.model ?? ""}` : "연결 안 됨"}{s.ai.reason ? ` — ${s.ai.reason}` : ""}</p>
      {/if}
      {#if g.id === "market"}
        <p class="line">Bright Data {s.brightData.configured ? `이번 달 남은 ${s.brightData.remaining.toLocaleString("ko-KR")}회 · 하루 약 ${s.brightData.perDay.toLocaleString("ko-KR")}회 · ${s.brightData.daysLeft}일 남음` : "미설정"}</p>
      {/if}
      <form class="fields" onsubmit={(e) => { e.preventDefault(); void save(g); }}>
        {#each g.fields as f (f.key)}
          <div class="field">
            <label for="k-{f.key}">{f.label}</label>
            <span class="state" class:set={f.state !== null}>{f.state ?? "미설정"}{#if f.state === null && f.blocks > 0}<span class="blocks"> · {f.blocks}개 화면 막힘</span>{/if}</span>
            <input
              id="k-{f.key}"
              type={f.secret ? "password" : "text"}
              autocomplete="off"
              spellcheck="false"
              placeholder={f.state ? "새 값 — 비우면 지금 값 그대로" : "값 넣기"}
              bind:value={inputs[f.key]}
              disabled={clears[f.key]}
            />
            {#if f.state}
              <label class="clr"><input type="checkbox" bind:checked={clears[f.key]} /> 지우기</label>
            {:else}
              <span></span>
            {/if}
          </div>
        {/each}
        <div class="row">
          {#if msg?.group === g.id}<p class="msg {msg.tone}" role="status">{msg.text}</p>{/if}
          <Button kind="secondary" type="submit" disabled={!dirty(g)} busy={busy === g.id} busyLabel="저장하는 중…">{g.title} 저장</Button>
        </div>
      </form>
    </section>
  {/each}

  <section class="block" aria-labelledby="goal-title">
    <h3 id="goal-title">이번 달 목표 매출</h3>
    <p class="fine">지금 {won(s.target.monthlyTarget)}{s.target.isSet ? "" : " (기본값 — 아직 정하지 않음)"} · {won(s.target.min)} ~ {won(s.target.max)}</p>
    <form class="row left" onsubmit={(e) => { e.preventDefault(); void saveGoal(); }}>
      <input class="goal" inputmode="numeric" placeholder="예: 10,000,000" bind:value={target} aria-label="이번 달 목표 매출" />
      <Button kind="secondary" type="submit" disabled={!target.trim()} busy={busy === "target"} busyLabel="저장하는 중…">목표 저장</Button>
    </form>
    {#if targetMsg}<p class="msg {targetMsg.tone}" role="status">{targetMsg.text}</p>{/if}
  </section>

  <section class="block" aria-labelledby="outbound-title">
    <h3 id="outbound-title">사입 출고 택배비</h3>
    <p class="fine">사입 상품을 고객에게 보낼 때 드는 택배비 — 사입·위탁 비교와 묶음 원가에 씁니다.</p>
    <p class="fine">지금 {won(s.outboundShipping.fee)} · 기본 {won(s.outboundShipping.defaultFee)} · {won(s.outboundShipping.min)} ~ {won(s.outboundShipping.max)}</p>
    <form class="row left" onsubmit={(e) => { e.preventDefault(); void saveOutbound(); }}>
      <input class="goal" inputmode="numeric" placeholder="예: 3,000" bind:value={outbound} aria-label="사입 출고 택배비" />
      <Button kind="secondary" type="submit" disabled={!outbound.trim()} busy={busy === "outbound"} busyLabel="저장하는 중…">택배비 저장</Button>
    </form>
    {#if outboundMsg}<p class="msg {outboundMsg.tone}" role="status">{outboundMsg.text}</p>{/if}
  </section>

  <section class="block" aria-labelledby="rate-title">
    <h3 id="rate-title">마진 계산 기준값</h3>
    <table>
      <tbody>
        <tr><th>카테고리 판매수수료</th><td class="num">{pct(s.rates.categoryFee)}</td><td class="warnline">상한 가정 — 실제 4~10.9%</td></tr>
        <tr><th>결제수수료</th><td class="num">{pct(s.rates.paymentFee)}</td><td></td></tr>
        <tr><th>부가세(수수료에 부과)</th><td class="num">{Math.round(s.rates.vat * 100)}%</td><td></td></tr>
        <tr><th>실효 수수료</th><td class="num"><b>{pct(s.rates.effective)}</b></td><td class="fine">업계 통설 13~18%와 정합</td></tr>
        <tr><th>월 서비스 이용료</th><td class="num">{won(s.rates.monthlyServiceFee)}</td><td class="fine">월매출 100만원 초과 시</td></tr>
      </tbody>
    </table>
    <p class="msg warn">지금은 전 상품을 상한 10.9%로 계산합니다 — 실제 요율이 4%대인 카테고리라면 적자로 판정된 상품이 흑자일 수 있습니다.</p>
  </section>

  <section class="block" aria-labelledby="path-title">
    <h3 id="path-title">데이터 폴더 · 설정 파일</h3>
    <dl class="paths">
      <div><dt>데이터 폴더</dt><dd><code>{s.paths.dataDir}</code></dd></div>
      <div><dt>설정 파일(.env)</dt><dd><code>{s.paths.configFile}</code></dd></div>
    </dl>
    <p class="fine">대표님 화면에만 보입니다. 백업은 데이터 폴더 전체를 복사하십시오.</p>
  </section>
</div>

<style>
  .keys {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    max-width: 880px;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .bh {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .line {
    margin: 0;
    font-size: 13px;
  }
  .warnline {
    color: var(--warn);
  }
  .msg {
    flex: 1 1 100%;
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .msg.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .msg.danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .msg.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .diag {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .diag li {
    display: grid;
    grid-template-columns: 72px 120px 1fr;
    gap: 8px;
    padding: 8px 0;
    border-top: var(--line);
  }
  .mk {
    color: var(--ink-3);
    font-weight: 700;
  }
  .diag li.ok .mk {
    color: var(--ok);
  }
  .diag li.bad .mk,
  .diag li.bad .d {
    color: var(--danger);
  }
  .missing {
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .missing ul {
    margin: 4px 0 0;
    padding-left: 18px;
  }
  .fields {
    display: flex;
    flex-direction: column;
  }
  .field {
    display: grid;
    grid-template-columns: 200px 150px minmax(0, 1fr) 72px;
    align-items: center;
    gap: 8px;
    padding: 6px 0;
    border-top: var(--line);
    font-size: 14px;
  }
  .state {
    color: var(--ink-3);
    font-size: 13px;
  }
  .state.set {
    color: var(--ok);
    font-weight: 600;
  }
  .blocks {
    color: var(--danger);
  }
  input:not([type="checkbox"]) {
    min-width: 0;
    padding: 6px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  input:disabled {
    background: var(--surface-2);
  }
  .clr {
    display: flex;
    gap: 4px;
    align-items: center;
    color: var(--ink-2);
    font-size: 13px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 8px;
  }
  .row.left {
    justify-content: flex-start;
  }
  .goal {
    width: 200px;
  }
  table {
    border-collapse: collapse;
    font-size: 13px;
  }
  th,
  td {
    padding: 6px 16px 6px 0;
    border-top: var(--line);
    text-align: left;
    font-weight: 400;
  }
  th {
    color: var(--ink-2);
  }
  .paths {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    font-size: 13px;
  }
  .paths div {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  dt {
    min-width: 120px;
    color: var(--ink-3);
  }
  dd {
    margin: 0;
    word-break: break-all;
  }
  @media (max-width: 767.98px) {
    .field {
      grid-template-columns: 1fr auto;
    }
    .field input:not([type="checkbox"]) {
      grid-column: 1 / -1;
    }
    .diag li {
      grid-template-columns: 64px 1fr;
    }
    .diag li .d {
      grid-column: 1 / -1;
    }
  }
</style>
