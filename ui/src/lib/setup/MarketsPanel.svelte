<script lang="ts">
  import type { MarketsRes } from "$lib/api/contract/setup";
  import { saveMarkets } from "$lib/api/setup";
  import Button from "$lib/ui/Button.svelte";
  import FilterChip from "$lib/ui/FilterChip.svelte";
  import { limitFrom, parseSeeds, scopeLine } from "./labels";

  /**
   * S6 수집 시장 — 16개 시장 켜기/끄기 · 사용자 시드 · 한 번에 분류할 키워드 수.
   * 🔴 트리를 못 읽어도 라벨로 켜고 끈다(사유 1줄) · 켜진 시장 0 → 경고 1줄 · 저장 뒤 "다음 수집 범위"가 바로 바뀐다(서버 응답으로 갈아 끼움).
   */
  type MarketsOk = Extract<MarketsRes, { ok: true }>;
  let { initial }: { initial: MarketsOk } = $props();

  // 서버 값(저장 뒤 응답으로 바꾼다)과 화면 값
  let saved = $state<MarketsOk | null>(null);
  const cur = $derived(saved ?? initial);
  let focus = $state<string[] | null>(null);
  const on = $derived(focus ?? cur.focus);
  const focusDirty = $derived(focus !== null && (focus.length !== cur.focus.length || focus.some((f) => !cur.focus.includes(f))));
  let seedsText = $state<string | null>(null);
  const seedsNow = $derived(seedsText === null ? cur.seeds : parseSeeds(seedsText));
  const seedsDirty = $derived(seedsText !== null && seedsNow.join("\n") !== cur.seeds.join("\n"));
  let limitText = $state<string | null>(null);
  const limitNow = $derived(limitText === null ? cur.classifyLimit : limitFrom(limitText));
  const limitDirty = $derived(limitText !== null && limitNow !== cur.classifyLimit);
  const limitBad = $derived(limitNow === undefined || limitNow === null || limitNow < 1 || limitNow > cur.classifyMax);

  const info = (label: string) => cur.markets?.find((m) => m.label === label) ?? null;
  // 저장된 범위가 곧 다음 수집 범위다 — 만지는 중이면 "저장하면"을 따로 적는다
  const line = $derived(scopeLine(cur.focus, cur.labels, cur.markets, cur.seeds.length));
  const preview = $derived(focusDirty ? scopeLine(on, cur.labels, cur.markets, cur.seeds.length).replace("다음 수집 범위 — ", "저장하면 → ") : null);

  let busy = $state<"focus" | "seeds" | null>(null);
  let msg = $state<{ tone: "ok" | "danger"; text: string } | null>(null);

  function toggle(label: string, next: boolean) {
    const base = focus ?? [...cur.focus];
    focus = next ? [...base.filter((l) => l !== label), label] : base.filter((l) => l !== label);
  }
  async function save(kind: "focus" | "seeds") {
    busy = kind;
    msg = null;
    const req =
      kind === "focus"
        ? { focus: cur.labels.filter((l) => on.includes(l)) }
        : { ...(seedsDirty ? { seeds: seedsNow } : {}), ...(limitDirty && typeof limitNow === "number" ? { classifyLimit: limitNow } : {}) };
    const r = await saveMarkets(req);
    busy = null;
    if (!r.ok) {
      msg = { tone: "danger", text: `저장하지 못했습니다 — ${r.reason}` };
      return;
    }
    saved = r;
    if (kind === "focus") focus = null;
    else {
      seedsText = null;
      limitText = null;
    }
    msg = { tone: "ok", text: kind === "focus" ? `수집 시장 ${r.focus.length}개를 저장했습니다 — 다음 수집부터 적용됩니다` : "시드·분류 한도를 저장했습니다" };
  }
</script>

<div class="panel">
  <p class="scope" class:warn={cur.focus.length === 0} role="status">{line}</p>
  {#if preview}<p class="sub">{preview}</p>{/if}
  {#if on.length === 0}<p class="msg warn">켜진 시장이 없으면 큐레이션 시드 없이 사용자 시드만 수집합니다.</p>{/if}
  {#if cur.treeReason}<p class="msg warn">시장 구조(중위·하위·시드 수)를 못 읽었습니다 — {cur.treeReason}. 켜고 끄기는 됩니다.</p>{/if}
  {#if cur.treeNote}<p class="sub">{cur.treeNote}</p>{/if}

  <div class="chips" role="group" aria-label="수집 시장 켜기">
    {#each cur.labels as label (label)}
      {@const m = info(label)}
      <FilterChip {label} on={on.includes(label)} count={m ? m.leafCount : null} onchange={(next) => toggle(label, next)} />
    {/each}
  </div>
  <div class="row">
    <span class="sub">숫자 = 하위 카테고리 수 · {on.length}개 켜짐</span>
    <div class="acts">
      {#if focusDirty}<Button kind="quiet" onclick={() => (focus = null)}>되돌리기</Button>{/if}
      <Button kind="primary" disabled={!focusDirty} busy={busy === "focus"} busyLabel="저장하는 중…" onclick={() => void save("focus")}>시장 켜기 저장</Button>
    </div>
  </div>
  {#if msg}<p class="msg {msg.tone}" role="status">{msg.text}</p>{/if}

  {#if cur.markets}
    <details class="fold disclosure">
      <summary>시장별 근거 · 제외 {cur.excluded.length} · 보정 {cur.corrections.length}</summary>
      <ul class="notes">
        {#each cur.markets as m (m.label)}
          <li><b>{m.label}</b> <span class="sub">중위 {m.midCount} · 하위 {m.leafCount} · 시드 {m.seedCount}</span>{#if m.note}<br /><span class="sub">{m.note}</span>{/if}</li>
        {/each}
      </ul>
      {#if cur.excluded.length}
        <h4>제외한 하위 — 전부 사유가 있습니다</h4>
        <ul class="notes">
          {#each cur.excluded as x, i (i)}
            <li><span class="tag" class:policy={x.kind === "policy"}>{x.kind === "policy" ? "팔지 않음" : "구조"}</span> {x.market} · {x.path} <span class="sub">— {x.reason}</span></li>
          {/each}
        </ul>
      {/if}
      {#if cur.corrections.length}
        <h4>규칙표에 걸렸지만 남긴 하위(보정)</h4>
        <ul class="notes">
          {#each cur.corrections as x, i (i)}
            <li>{x.market} · {x.path} <span class="sub">— {x.rules} · {x.reason}</span></li>
          {/each}
        </ul>
      {/if}
    </details>
  {/if}

  <div class="extra">
    <label class="field">
      <span class="lab">사용자 추가 시드 <span class="sub">쉼표·줄바꿈으로 나눔 · 최대 {cur.seedsMax}개 · 지금 {seedsNow.length}개</span></span>
      <textarea rows="3" value={seedsText ?? cur.seeds.join(", ")} oninput={(e) => (seedsText = e.currentTarget.value)} aria-invalid={seedsNow.length > cur.seedsMax}></textarea>
      {#if seedsNow.length > cur.seedsMax}<span class="err">최대 {cur.seedsMax}개입니다 — {seedsNow.length - cur.seedsMax}개를 빼십시오</span>{/if}
    </label>
    <label class="field narrow">
      <span class="lab">한 번에 분류할 키워드 수 <span class="sub">1~{cur.classifyMax.toLocaleString("ko-KR")}</span></span>
      <input inputmode="numeric" value={limitText ?? String(cur.classifyLimit)} oninput={(e) => (limitText = e.currentTarget.value)} aria-invalid={limitBad} />
      {#if limitBad}<span class="err">1~{cur.classifyMax.toLocaleString("ko-KR")} 사이 숫자를 넣으십시오</span>{/if}
    </label>
    <div class="acts end">
      <Button
        disabled={(!seedsDirty && !limitDirty) || seedsNow.length > cur.seedsMax || (limitDirty && limitBad)}
        busy={busy === "seeds"}
        busyLabel="저장하는 중…"
        onclick={() => void save("seeds")}>시드·한도 저장</Button
      >
    </div>
  </div>
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .scope {
    margin: 0;
    padding: 10px 12px;
    border-left: 3px solid var(--accent);
    background: var(--accent-tint);
    font-size: 14px;
    font-weight: 600;
  }
  .scope.warn {
    border-left-color: var(--warn);
    background: var(--warn-tint);
  }
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .msg {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .msg.ok {
    background: var(--ok-tint);
    color: var(--ok);
  }
  .msg.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .msg.danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .acts {
    display: flex;
    gap: 6px;
  }
  .acts.end {
    align-self: flex-end;
  }
  .fold {
    font-size: 13px;
  }
  .fold summary {
    color: var(--ink-2);
    cursor: pointer;
  }
  .fold h4 {
    margin: 12px 0 4px;
    font-size: 13px;
  }
  .notes {
    margin: 6px 0 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .tag {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
  }
  .tag.policy {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .extra {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding-top: var(--sp-1);
    border-top: var(--line);
  }
  .field {
    display: flex;
    flex: 1 1 320px;
    flex-direction: column;
    gap: 4px;
  }
  .field.narrow {
    flex: 0 1 220px;
  }
  .lab {
    font-size: 13px;
    font-weight: 600;
  }
  textarea,
  input {
    padding: 8px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  textarea:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  [aria-invalid="true"] {
    border-color: var(--danger);
  }
  .err {
    color: var(--danger);
    font-size: var(--fs-aux);
  }
</style>
