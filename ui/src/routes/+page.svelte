<script lang="ts">
  import { resolve } from "$app/paths";
  import type { Pathname } from "$app/types";
  import { invalidate } from "$app/navigation";
  import type { TodayRow } from "$lib/api/contract/today";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import type { PageProps } from "./$types";
  import type { BriefCount } from "./+page";

  let { data }: PageProps = $props();
  const brief = $derived(data.briefing.ok ? data.briefing : null);
  const today = $derived(data.today.ok ? data.today : null);
  $effect(() => {
    setPage("브리핑", brief?.asOf ?? today?.asOf ?? null, data.briefing.ok ? "" : data.briefing.reason);
  });

  const num = (c: BriefCount | undefined) => (c == null || c.value == null ? "모름" : c.value.toLocaleString("ko-KR"));
  const why = (c: BriefCount | undefined) => (c && c.value == null ? c.reason : null);

  function rowCount(id: TodayRow["id"]): { text: string; reason: string | null; href: string } {
    if (!today) return { text: "모름", reason: data.today.ok ? null : data.today.reason, href: "/orders" };
    if (today.vendorMissing && (id === "paid" || id === "invoice" || id === "inquiry" || id === "return")) {
      return { text: "모름", reason: today.vendorMissing, href: "/orders" };
    }
    const row = today.rows.find((r) => r.id === id);
    if (!row) return { text: "모름", reason: "이 칸을 조회하지 않았습니다", href: "/orders" };
    if (row.count == null) return { text: "모름", reason: row.reason, href: row.href };
    return { text: row.count.toLocaleString("ko-KR"), reason: null, href: row.href };
  }

  const orders = $derived(rowCount("paid"));
  const ship = $derived(rowCount("invoice"));
  const cs = $derived(rowCount("inquiry"));
  const returns = $derived(rowCount("return"));
  const sales = $derived(
    !today
      ? { text: "모름", reason: data.today.ok ? null : data.today.reason }
      : today.goal.reason
        ? { text: "모름", reason: today.goal.reason }
        : today.goal.sales == null
          ? { text: "모름", reason: "정산 금액이 없습니다" }
          : { text: `${today.goal.sales.toLocaleString("ko-KR")}원`, reason: null },
  );

  const go = (href: string) => {
    const q = href.indexOf("?");
    const path = (q < 0 ? href : href.slice(0, q)) as Pathname;
    return `${resolve(path)}${q < 0 ? "" : href.slice(q)}`;
  };

  const cards = $derived(
    brief
      ? [
          { label: "승인 대기", value: num(brief.approval), note: why(brief.approval), href: "/sourcing/ai" },
          { label: "승인됨", value: num(brief.approved), note: why(brief.approved), href: "/review?status=approved" },
          { label: "등록됨", value: num(brief.listed), note: why(brief.listed), href: "/products" },
          { label: "오늘 주문", value: orders.text, note: orders.reason, href: orders.href },
          { label: "송장 대기", value: ship.text, note: ship.reason, href: ship.href },
          { label: "CS 대기", value: cs.text, note: cs.reason, href: "/orders?tab=inquiry" },
          { label: "반품 대기", value: returns.text, note: returns.reason, href: "/orders?tab=return" },
          { label: "최근 30일 매출", value: sales.text, note: sales.reason, href: "/results" },
        ]
      : [],
  );
</script>

<div class="brief">
  {#if !data.briefing.ok}
    <EmptyState kind="fetch-failed" title="브리핑을 읽지 못했습니다" reason={data.briefing.reason} onretry={() => void invalidate("app:desk")} />
  {:else if brief}
    <p class="lead">오늘 손볼 일과 숫자만 모았습니다. 상품 목록은 <a href={go("/sourcing/ai")}>AI 소싱</a>에 있습니다.</p>
    <div class="grid">
      {#each cards as card (card.label)}
        <a class="card" href={go(card.href)}>
          <span class="k">{card.label}</span>
          <b class="num">{card.value}</b>
          {#if card.note}<span class="hint">{card.note}</span>{/if}
        </a>
      {/each}
    </div>

    <section>
      <h2>수집 · AI</h2>
      <ul class="facts">
        <li>
          추천 키워드
          <b class="num">{brief.keywords.passed == null ? "모름" : brief.keywords.passed.toLocaleString("ko-KR")}</b>
          {#if brief.keywords.reason}<span class="hint">{brief.keywords.reason}</span>{/if}
          {#if brief.keywords.lastScoredAt}<span class="hint">채점 {formatAsOf(brief.keywords.lastScoredAt).text}</span>{/if}
        </li>
        <li>
          키워드 수집
          {#if brief.collection.reason}
            <b>모름</b> <span class="hint">{brief.collection.reason}</span>
          {:else}
            <b>{brief.collection.finishedAt ? "끝남" : "진행 또는 미종료"}</b>
            {#if brief.collection.error}<span class="hint">{brief.collection.error}</span>{/if}
            {#if brief.collection.startedAt}<span class="hint">시작 {formatAsOf(brief.collection.startedAt).text}</span>{/if}
          {/if}
        </li>
        <li>
          LLM
          <b>{brief.llm.available ? brief.llm.provider : "대기"}</b>
          <span class="hint">에이전트 작업 {brief.llm.pending.toLocaleString("ko-KR")}건{brief.llm.reason ? ` · ${brief.llm.reason}` : ""}</span>
        </li>
        <li>
          탈락 / 보류
          <b class="num">{num(brief.autoDrop)} / {num(brief.held)}</b>
          <span class="hint">승인 대기 밖. 목록은 AI 소싱에서 접혀 있습니다.</span>
        </li>
      </ul>
    </section>

    <section>
      <h2>손볼 것</h2>
      {#if brief.attention.length === 0}
        <p class="hint">보류·탈락으로 빼 둔 상품이 없습니다.</p>
      {:else}
        <ul class="attn">
          {#each brief.attention as item (item.id)}
            <li><b>{item.kind === "auto_drop" ? "탈락" : "보류"}</b> {item.title} <span class="hint">{item.reason}</span></li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</div>

<style>
  .brief { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
  .lead { margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
  .card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 12px;
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: inherit;
    text-decoration: none;
  }
  .card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .k, .hint { color: var(--ink-3); font-size: 0.75rem; }
  .num { font-variant-numeric: tabular-nums; }
  .card b { font-size: 1.4rem; }
  h2 { margin: 0 0 8px; font-size: 1.05rem; }
  .facts, .attn { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 8px; }
  .facts b { margin-left: 6px; }
</style>
