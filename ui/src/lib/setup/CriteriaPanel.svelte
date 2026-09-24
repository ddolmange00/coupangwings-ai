<script lang="ts">
  import type { CriteriaField, CriteriaProfile, SourcingCriteria, TrialRes } from "$lib/api/contract/setup";
  import { fetchTrial, saveCriteria } from "$lib/api/setup";
  import Button from "$lib/ui/Button.svelte";
  import { EVIDENCE, FIELD_LABEL, GRADES, limitFrom, loosenOnce, pct, RISKS, sameCriteria, won } from "./labels";

  /**
   * S6 소싱 조건 — 자동/검색 두 벌(같은 계약) · 저장·기본값 · 조건 시험(키워드 1개 → 통과 N/전체, 막는 조건, "풀면 +N").
   * 🔴 시험은 저장하지 않는다(지금 만지는 값을 서버가 비춰 줄 뿐). 자동 실행은 저장된 조건만 쓴다 — 저장 전이면 표시.
   */
  let {
    edit = $bindable(),
    saved = $bindable(),
    defaults,
    samples,
  }: {
    edit: Record<CriteriaProfile, SourcingCriteria>;
    saved: Record<CriteriaProfile, SourcingCriteria>;
    defaults: Record<CriteriaProfile, SourcingCriteria>;
    samples: string[];
  } = $props();

  let profile = $state<CriteriaProfile>("auto");
  const c = $derived(edit[profile]);
  const dirty = $derived(!sameCriteria(edit[profile], saved[profile]));
  const isDefault = $derived(sameCriteria(edit[profile], defaults[profile]));
  const update = (patch: Partial<SourcingCriteria>) => (edit = { ...edit, [profile]: { ...edit[profile], ...patch } });

  // ── 조건 시험(300ms 멈추면 부른다 · 이전 요청은 끊는다)
  // svelte-ignore state_referenced_locally
  let keyword = $state(samples[0] ?? "");
  let trial = $state<Extract<TrialRes, { ok: true }> | null>(null);
  let trialErr = $state<string | null>(null);
  let trialBusy = $state(false);
  $effect(() => {
    const kw = keyword.trim();
    const crit = $state.snapshot(edit[profile]) as SourcingCriteria;
    if (!kw) {
      trial = null;
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      trialBusy = true;
      const r = await fetchTrial(kw, crit, ctl.signal);
      if (ctl.signal.aborted) return;
      trialBusy = false;
      if (r.ok) {
        trial = r;
        trialErr = null;
      } else trialErr = r.reason;
    }, 300);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  });

  let busy = $state(false);
  let msg = $state<{ tone: "ok" | "danger"; text: string } | null>(null);
  async function save() {
    busy = true;
    msg = null;
    const r = await saveCriteria(profile, $state.snapshot(edit[profile]) as SourcingCriteria);
    busy = false;
    if (!r.ok) {
      msg = { tone: "danger", text: `저장하지 못했습니다 — ${r.reason}` };
      return;
    }
    // 서버가 정규화한 값을 되받는다 — 화면과 저장분이 갈라지지 않게
    saved = { ...saved, [r.profile]: r.criteria };
    edit = { ...edit, [r.profile]: r.criteria };
    msg = { tone: "ok", text: `${r.profile === "auto" ? "자동 추출" : "검색"} 조건을 저장했습니다${r.profile === "auto" ? " — 다음 자동 실행부터 이 조건입니다" : ""}` };
  }

  const blocked = (f: CriteriaField) => trial?.blockedBy[f] ?? 0;
  const gain = (f: CriteriaField) => trial?.gains[f] ?? 0;
  const loosen = $derived(trial ? loosenOnce(c, trial.blockedBy) : null);
  let costMin = $state<string | null>(null);
  let costMax = $state<string | null>(null);
  let moqText = $state<string | null>(null);
  let capText = $state<string | null>(null);
  $effect(() => {
    // 프로필을 바꾸면 입력 중이던 글자를 버리고 값으로 다시 그린다
    void profile;
    costMin = costMax = moqText = capText = null;
  });
  function setLimit(text: string, apply: (v: number | null) => void) {
    const v = limitFrom(text);
    if (v !== undefined) apply(v);
  }
</script>

{#snippet head(field: CriteriaField, label: string, value: string)}
  <div class="fhead">
    <span class="flab">{label}</span>
    {#if trial}
      {#if blocked(field) === 0}
        <span class="bchip none">막는 것 없음</span>
      {:else}
        <span class="bchip" title={gain(field) > 0 ? `이 조건만 풀면 ${gain(field)}건이 더 통과합니다` : "이 조건만 풀어서는 늘지 않습니다 — 다른 조건에도 걸려 있습니다"}>
          {blocked(field)}건 차단{gain(field) > 0 ? ` · 풀면 +${gain(field)}` : ""}
        </span>
      {/if}
    {/if}
    <b class="fval num">{value}</b>
  </div>
{/snippet}

<div class="grid">
  <section class="form" aria-label="조건">
    <div class="ptabs" role="group" aria-label="조건 프로필">
      {#each [{ id: "auto", label: "자동 추출" }, { id: "search", label: "검색" }] as const as p (p.id)}
        <button type="button" class="ptab" aria-pressed={profile === p.id} onclick={() => (profile = p.id)}>
          {p.label}{#if !sameCriteria(edit[p.id], saved[p.id])}<span class="dot" title="저장하지 않은 변경">•</span>{/if}
        </button>
      {/each}
      <span class="sub">{profile === "auto" ? "무인으로 돕니다 — 잘못 뽑는 비용이 큽니다" : "사람이 보면서 고릅니다 — 넓게 봅니다"}</span>
    </div>

    <div class="f">
      {@render head("minMarginRate", "최소 마진율 — 위탁", pct(c.minMarginRate))}
      <input type="range" min="0" max="70" step="1" value={Math.round(c.minMarginRate * 100)} oninput={(e) => update({ minMarginRate: Number(e.currentTarget.value) / 100 })} aria-label="최소 마진율 — 위탁" />
      <p class="hint">위탁(도매매)은 재고·초기자본이 0이라 회전으로 남깁니다. 이 아래로는 팔지 않습니다.</p>
    </div>
    <div class="f">
      {@render head("minMarginRateDome", "최소 마진율 — 사입", pct(c.minMarginRateDome))}
      <input type="range" min="0" max="70" step="1" value={Math.round(c.minMarginRateDome * 100)} oninput={(e) => update({ minMarginRateDome: Number(e.currentTarget.value) / 100 })} aria-label="최소 마진율 — 사입" />
      <p class="hint">사입(도매꾹)은 최소주문×단가만큼 돈과 재고가 묶여 위탁보다 높게 둡니다.</p>
    </div>
    <div class="f">
      {@render head("cost", "매입가 범위", c.cost.min === null && c.cost.max === null ? "제한 없음" : `${won(c.cost.min)} ~ ${won(c.cost.max)}`)}
      <div class="pair">
        <input inputmode="numeric" placeholder="하한 없음" value={costMin ?? (c.cost.min === null ? "" : String(c.cost.min))} oninput={(e) => { costMin = e.currentTarget.value; setLimit(costMin, (v) => update({ cost: { ...c.cost, min: v } })); }} aria-label="매입가 하한" />
        <span>~</span>
        <input inputmode="numeric" placeholder="상한 없음" value={costMax ?? (c.cost.max === null ? "" : String(c.cost.max))} oninput={(e) => { costMax = e.currentTarget.value; setLimit(costMax, (v) => update({ cost: { ...c.cost, max: v } })); }} aria-label="매입가 상한" />
        <span class="sub">원 · 빈칸 = 제한 없음</span>
      </div>
      <p class="hint">상한 = 자본이 감당 못 하는 고가는 마진율이 좋아도 못 삽니다 · 하한 = 매입 200원짜리는 배송비·수수료에 먹힙니다.</p>
    </div>
    <div class="f">
      {@render head("moq", "최소주문(MOQ) 상한 · 초기 발주금 상한", `${c.maxMoq ?? "∞"}개 · ${won(c.maxInitialCapital)}`)}
      <div class="pair">
        <input inputmode="numeric" placeholder="제한 없음" value={moqText ?? (c.maxMoq === null ? "" : String(c.maxMoq))} oninput={(e) => { moqText = e.currentTarget.value; setLimit(moqText, (v) => update({ maxMoq: v })); }} aria-label="최소주문 상한" />
        <span class="sub">개</span>
        <input inputmode="numeric" placeholder="제한 없음" value={capText ?? (c.maxInitialCapital === null ? "" : String(c.maxInitialCapital))} oninput={(e) => { capText = e.currentTarget.value; setLimit(capText, (v) => update({ maxInitialCapital: v })); }} aria-label="초기 발주금 상한" />
        <span class="sub">원</span>
      </div>
      {#if trial && blocked("capital") > 0}<p class="hint">초기 발주금 {blocked("capital")}건 차단{gain("capital") > 0 ? ` · 풀면 +${gain("capital")}` : ""}</p>{/if}
    </div>
    <div class="f">
      {@render head("allow", "매입 경로", [c.allow.consign && "위탁", c.allow.purchase && "사입", c.allow.overseas && "해외"].filter(Boolean).join(" · ") || "없음")}
      <div class="chips">
        {#each [{ k: "consign", label: "위탁(도매매)" }, { k: "purchase", label: "사입(도매꾹)" }, { k: "overseas", label: "해외" }] as const as a (a.k)}
          <button type="button" class="chip" aria-pressed={c.allow[a.k]} onclick={() => update({ allow: { ...c.allow, [a.k]: !c.allow[a.k] } })}>{a.label}</button>
        {/each}
      </div>
    </div>
    <div class="f">
      {@render head("evidence", "근거 수준", EVIDENCE.find((e) => e.id === c.evidence)?.label ?? c.evidence)}
      <div class="chips">
        {#each EVIDENCE as e (e.id)}
          <button type="button" class="chip" aria-pressed={c.evidence === e.id} title={e.hint} onclick={() => update({ evidence: e.id })}>{e.label}</button>
        {/each}
      </div>
      <p class="hint">{EVIDENCE.find((e) => e.id === c.evidence)?.hint}</p>
    </div>
    <div class="f">
      {@render head("minGrade", "최소 등급 · 품절 위험 상한", `${c.minGrade ?? "제한 없음"} · ${c.maxStockRisk}`)}
      <div class="chips">
        {#each GRADES as g (g ?? "none")}
          <button type="button" class="chip" aria-pressed={c.minGrade === g} onclick={() => update({ minGrade: g })}>{g ?? "등급 무관"}</button>
        {/each}
        <span class="sep" aria-hidden="true"></span>
        {#each RISKS as r (r)}
          <button type="button" class="chip" aria-pressed={c.maxStockRisk === r} onclick={() => update({ maxStockRisk: r })}>위험 {r}까지</button>
        {/each}
      </div>
    </div>

    <div class="savebar">
      {#if msg}<p class="msg {msg.tone}" role="status">{msg.text}</p>{/if}
      {#if dirty}<span class="unsaved">저장하지 않은 변경이 있습니다{profile === "auto" ? " — 자동 실행은 저장된 조건으로 돕니다" : ""}</span>{/if}
      <div class="acts">
        <Button kind="quiet" disabled={isDefault} onclick={() => update(defaults[profile])}>기본값으로</Button>
        {#if dirty}<Button kind="quiet" onclick={() => (edit = { ...edit, [profile]: saved[profile] })}>되돌리기</Button>{/if}
        <Button kind="primary" disabled={!dirty} {busy} busyLabel="저장하는 중…" onclick={() => void save()}>{profile === "auto" ? "자동 조건 저장" : "검색 조건 저장"}</Button>
      </div>
    </div>
  </section>

  <section class="trial" aria-label="조건 시험">
    <h4>조건 시험 <span class="sub">키워드 1개 후보에 지금 값을 비춥니다 · 저장 안 함</span></h4>
    {#if samples.length === 0}
      <p class="sub">조건을 시험할 키워드가 없습니다 — 도매 매물이 수집된 키워드가 아직 없습니다. 먼저 소싱 수집을 한 번 돌리십시오. 직접 넣어 볼 수는 있습니다.</p>
    {/if}
    <div class="kw">
      <input list="setup-samples" value={keyword} oninput={(e) => (keyword = e.currentTarget.value)} placeholder="키워드" aria-label="시험할 키워드" />
      <datalist id="setup-samples">{#each samples as s (s)}<option value={s}></option>{/each}</datalist>
    </div>
    {#if samples.length}
      <div class="chips small">{#each samples.slice(0, 8) as s (s)}<button type="button" class="chip" aria-pressed={keyword === s} onclick={() => (keyword = s)}>{s}</button>{/each}</div>
    {/if}
    {#if trialErr}
      <p class="msg danger">시험하지 못했습니다 — {trialErr}</p>
    {:else if trial}
      <div class="result" aria-busy={trialBusy}>
        <p class="big"><b class="num">{trial.passed}</b><span>&nbsp;/ {trial.total}건 통과</span>{#if trial.avgMarginRate !== null}<span class="sub"> · 통과분 평균 마진 {pct(trial.avgMarginRate, 1)}</span>{/if}</p>
        {#if loosen && trial.passed < trial.total}
          <Button kind="secondary" onclick={() => update(loosen.next)}>가장 많이 막는 "{FIELD_LABEL[loosen.field]}" 한 단계 풀기</Button>
        {/if}
        <ul class="rows">
          {#each trial.rows.slice(0, 12) as r (r.id)}
            <li class:pass={r.pass}>
              <span class="verdict" class:ok={r.pass}>{r.pass ? "통과" : "탈락"}</span>
              <span class="t" title={r.title}>{r.title}</span>
              <span class="sub num">{r.mode} · {won(r.cost)} · 마진 {pct(r.marginRate, 1)} · {r.grade ?? "등급 —"}</span>
              {#if r.failures.length}<span class="why">{r.failures.map((f) => f.why).join(" · ")}</span>{/if}
              {#if r.pass && r.unknown.length}<span class="sub">아직 모름 — {r.unknown.map((f) => f.why).join(" · ")}</span>{/if}
            </li>
          {/each}
        </ul>
        {#if trial.rows.length > 12}<p class="sub">외 {trial.rows.length - 12}건</p>{/if}
      </div>
    {:else if trialBusy}
      <p class="sub">후보를 가져오는 중… (처음 한 번은 도매꾹 조회로 몇 초)</p>
    {/if}
  </section>
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
    gap: var(--sp-3);
    align-items: start;
  }
  .form,
  .trial {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
  .trial {
    position: sticky;
    top: calc(var(--head-h, 56px) + 56px);
    padding: 12px 16px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .ptabs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .ptab {
    min-height: 36px;
    padding: 0 14px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink-2);
    font: inherit;
    font-size: 14px;
    cursor: pointer;
  }
  .ptab:hover {
    background: var(--hover);
    color: var(--ink);
    font-weight: 700;
  }
  /* E-1 선택 = 흰 바탕 + 검은 2px 테두리 + 700 */
  .ptab[aria-pressed="true"] {
    border: 2px solid var(--select-line);
    color: var(--ink);
    font-weight: 700;
  }
  .dot {
    margin-left: 4px;
    color: var(--accent);
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 0;
    border-top: var(--line);
  }
  .fhead {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .flab {
    font-size: 14px;
    font-weight: 600;
  }
  .fval {
    margin-left: auto;
    font-size: 14px;
  }
  .bchip {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .bchip.none {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .hint {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  input[type="range"] {
    width: 100%;
    accent-color: var(--accent);
  }
  .pair {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .pair input,
  .kw input {
    width: 140px;
    padding: 6px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  .kw input {
    width: 100%;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .chip {
    min-height: 32px;
    padding: 0 12px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .chip:hover {
    background: var(--hover);
    font-weight: 700;
  }
  /* E-1 켜진 조건 = 검정 채움 */
  .chip[aria-pressed="true"] {
    border-color: var(--ink);
    background: var(--ink);
    color: var(--surface);
  }
  .chips.small .chip {
    min-height: 28px;
    font-size: 12px;
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--rule-strong);
  }
  .savebar {
    position: sticky;
    bottom: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 0;
    border-top: var(--line);
    background: var(--canvas);
  }
  .unsaved {
    color: var(--warn);
    font-size: 13px;
    font-weight: 600;
  }
  .acts {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .msg {
    flex-basis: 100%;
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
  h4 {
    margin: 0;
    font-size: var(--fs-section);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .result[aria-busy="true"] {
    opacity: 0.6;
  }
  .result {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .big {
    margin: 0;
  }
  .big b {
    font-size: 22px;
    font-weight: 700;
  }
  .rows {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .rows li {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 8px;
    padding: 8px 0;
    border-top: var(--line);
    font-size: 13px;
  }
  .verdict {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .verdict.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .t {
    flex: 1 1 200px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .why {
    flex-basis: 100%;
    color: var(--danger);
    font-size: var(--fs-aux);
  }
  @media (max-width: 1023.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .trial {
      position: static;
    }
  }
</style>
