<script lang="ts">
  import Chat from "$lib/partner/Chat.svelte";
  import Notes from "$lib/partner/Notes.svelte";
  import Roadmap from "$lib/partner/Roadmap.svelte";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import { invalidate } from "$app/navigation";
  import type { PageProps } from "./$types";

  /**
   * S13 파트너 — 지금 데이터로 보면 무엇부터 해야 하나?(A-5 S13). 상담 입구는 여기 한 곳.
   * 왼쪽 상담 · 오른쪽 로드맵(현재 단계만 펼침)·메모·참고사항(접힘). LLM 이 없어도 로드맵·메모는 동작한다.
   */
  let { data }: PageProps = $props();
  const owner = $derived(data.me.ok && data.me.role === "owner");
  $effect(() => {
    setPage("파트너", data.roadmap.ok ? data.roadmap.asOf : null, data.roadmap.ok ? "" : data.roadmap.reason);
  });
  const retry = () => void invalidate("app:partner");
</script>

<div class="partner">
  <Chat llm={data.llm.ok ? data.llm : null} llmReason={data.llm.ok ? null : data.llm.reason} {owner} />
  <aside class="side">
    {#if data.roadmap.ok}
      <Roadmap initial={data.roadmap} {owner} />
    {:else}
      <EmptyState kind="fetch-failed" title="로드맵을 읽지 못했습니다" reason={data.roadmap.reason} onretry={retry} />
    {/if}
    {#if data.notes.ok}
      <Notes initial={data.notes.notes} />
    {:else}
      <EmptyState kind="fetch-failed" title="메모를 읽지 못했습니다" reason={data.notes.reason} onretry={retry} />
    {/if}
    <details class="playbook disclosure">
      <summary><h3>참고사항 <span class="sub">플레이북{#if data.playbook.ok} · {data.playbook.cards.length}장{/if}</span></h3></summary>
      {#if !data.playbook.ok}
        <p class="err">{data.playbook.reason}</p>
      {:else if data.playbook.reason}
        <p class="err">{data.playbook.reason}</p>
      {:else}
        {#if data.playbook.source}<p class="sub">출처 — {data.playbook.source}</p>{/if}
        {#each data.playbook.cards as c (c.id)}
          <details class="pcard disclosure">
            <summary><b>{c.title}</b>{#if c.tag}<span class="tag">{c.tag}</span>{/if}<br /><span class="sub">{c.summary}</span></summary>
            <ul>{#each c.body as line, i (i)}<li>{line}</li>{/each}</ul>
            {#if c.evidence}<p class="sub">근거 — {c.evidence}</p>{/if}
          </details>
        {/each}
      {/if}
    </details>
  </aside>
</div>

<style>
  .partner {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(320px, 1fr);
    gap: var(--sp-3);
    align-items: start;
    max-width: 1280px;
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    min-width: 0;
  }
  h3 {
    display: inline;
    margin: 0;
    font-size: var(--fs-section);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .playbook > summary {
    cursor: pointer;
  }
  .pcard {
    padding: 8px 0;
    border-top: var(--line);
    font-size: 14px;
  }
  .pcard summary {
    cursor: pointer;
  }
  .pcard ul {
    margin: 6px 0;
    padding-left: 18px;
    font-size: 13px;
  }
  .tag {
    margin-left: 6px;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-size: var(--fs-aux);
  }
  .err {
    margin: 6px 0 0;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  @media (max-width: 1023.98px) {
    .partner {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
