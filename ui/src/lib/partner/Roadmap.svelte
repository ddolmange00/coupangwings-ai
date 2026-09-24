<script lang="ts">
  import { resolve } from "$app/paths";
  import type { RoadmapRes } from "$lib/api/contract/partner";
  import { checkRoadmap } from "$lib/api/partner";
  import { roadmapLink } from "./labels";

  /**
   * S13 성장 로드맵 — 현재 단계만 펼친다(나머지는 접힘 · 완료 수). 체크는 바로 저장(서버 값으로 갈아 끼움).
   * 다음 할 일 = E-1 "행동"(보라 왼쪽 줄). 동업자에게 설정 링크는 주지 않는다.
   */
  type RoadmapOk = Extract<RoadmapRes, { ok: true }>;
  let { initial, owner }: { initial: RoadmapOk; owner: boolean } = $props();
  let saved = $state<RoadmapOk | null>(null);
  const r = $derived(saved ?? initial);
  let busyId = $state<string | null>(null);
  let err = $state<string | null>(null);

  async function toggle(id: string, value: boolean) {
    busyId = id;
    err = null;
    const res = await checkRoadmap({ id, value });
    busyId = null;
    if (!res.ok) err = `저장하지 못했습니다 — ${res.reason}`;
    else saved = res;
  }
</script>

<section class="card" aria-label="성장 로드맵">
  <h3>성장 로드맵</h3>
  {#if err}<p class="err" role="alert">{err}</p>{/if}
  {#each r.stages as s (s.id)}
    <details class="stage disclosure" class:cur={s.id === r.currentId} open={s.id === r.currentId}>
      <summary>
        <span class="t">{s.title}</span>
        <span class="range">{s.range}</span>
        <span class="cnt num" class:full={s.done === s.total}>{s.done}/{s.total}</span>
        {#if s.id === r.currentId}<span class="now">지금 단계</span>{/if}
      </summary>
      <ul>
        {#each s.items as it (it.id)}
          {@const link = roadmapLink(it.href, owner)}
          <li class:next={it.id === r.nextId}>
            <label>
              <input type="checkbox" checked={it.checked} disabled={busyId !== null} onchange={(e) => void toggle(it.id, e.currentTarget.checked)} />
              <span class="lab">{it.label}{#if it.optional}<span class="opt"> (선택)</span>{/if}</span>
            </label>
            <p class="why">{it.why}</p>
            {#if link}
              {#if link.spa}<a class="go" href={`${resolve("/")}${link.href.slice(1)}`}>관련 화면 →</a>{:else}<a class="go" href={link.href} data-sveltekit-reload>관련 화면(이전 화면) →</a>{/if}
            {/if}
          </li>
        {/each}
      </ul>
    </details>
  {/each}
</section>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  h3 {
    margin: 0 0 4px;
    font-size: var(--fs-section);
  }
  .err {
    margin: 0;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .stage {
    border-top: var(--line);
  }
  summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    min-height: 40px;
    cursor: pointer;
    font-size: 14px;
  }
  summary:hover {
    background: var(--hover);
  }
  .t {
    font-weight: 600;
  }
  .range {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .cnt {
    margin-left: auto;
    color: var(--ink-2);
    font-size: 13px;
  }
  .cnt.full {
    color: var(--ok);
    font-weight: 700;
  }
  .now {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 0 8px;
    padding: 0;
    list-style: none;
  }
  li {
    padding: 6px 8px;
    border-left: 3px solid transparent;
  }
  /* E-1 행동 = 보라 — 다음 할 일 */
  li.next {
    border-left-color: var(--accent);
    background: var(--accent-tint);
  }
  label {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    font-size: 14px;
    cursor: pointer;
  }
  input {
    width: 18px;
    height: 18px;
    margin-top: 2px;
    accent-color: var(--accent);
  }
  .opt {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .why {
    margin: 2px 0 0 26px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .go {
    margin-left: 26px;
    color: var(--accent-strong);
    font-size: var(--fs-aux);
  }
</style>
