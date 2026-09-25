<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { draftFromSku } from "$lib/api/drafts";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import type { PageProps } from "./$types";

  /**
   * S8 새 초안 — SKU 하나로 초안을 만들어 검수로 보낸다(S5 [등록 준비]). 옛 /products/new 직행을 대신한다.
   * 러너와 같은 흐름(상세·가격 근거 → 사진 → 사양 판독 → 조각 → AI 검수) — 1~3분. 끝나면 그 초안의 검수 화면으로 간다.
   * 🔴 검수·승인 전에는 쿠팡에 올라가지 않는다. 같은 상품의 초안이 이미 있으면 그것을 연다.
   */
  let { data }: PageProps = $props();
  $effect(() => {
    setPage("새 초안", null, "");
  });
  const via = $derived(data.origin === "dome" ? "사입(도매꾹)" : "위탁(도매매)");
  let busy = $state(false);
  let err = $state<string | null>(null);
  let keyword = $state("");
  $effect(() => {
    keyword = data.keyword;
  });
  const STEPS = ["도매 상세·가격 근거", "상품 사진 고르기", "사양 판독", "상세 조각·문구", "AI 검수"];

  async function make() {
    if (!data.origin || !data.no || !keyword.trim()) return;
    busy = true;
    err = null;
    const r = await draftFromSku({ origin: data.origin, no: data.no, keyword: keyword.trim() });
    busy = false;
    if (!r.ok) {
      err = r.reason;
      return;
    }
    await goto(`${resolve("/review")}/${encodeURIComponent(r.draftId)}${r.existing ? "?from=existing" : ""}`);
  }
</script>

{#if !data.origin || !data.no}
  <EmptyState kind="first-use" title="어느 상품으로 초안을 만들지 모릅니다" body="후보 SKU 나 키워드의 SKU 후보에서 상품을 열고 [등록 준비]를 누르십시오." />
  <p class="back"><Button kind="secondary" href={resolve("/sourcing/skus")}>후보 SKU 로</Button></p>
{:else}
  <div class="new">
    <section class="card">
      <h2 class="title">초안 만들기</h2>
      <dl class="facts">
        <div><dt>상품</dt><dd>{via} {data.no} · <a href="{resolve('/sourcing')}/sku/{data.origin}/{data.no}{keyword ? `?keyword=${encodeURIComponent(keyword)}` : ''}">SKU 상세</a></dd></div>
        <div>
          <dt><label for="kw">발견 키워드</label></dt>
          <dd><input id="kw" bind:value={keyword} maxlength="100" placeholder="시장 표본을 다시 찾는 기준" disabled={busy} /></dd>
        </div>
      </dl>
      {#if data.judgement && data.judgement !== "추천"}
        <p class="warn" role="note">SKU 판정 <b>{data.judgement}</b>{data.judgementReason ? ` — ${data.judgementReason}` : ""}. 그래도 초안을 만들 수 있습니다 — 판정은 초안 검수·등록 화면에 다시 보입니다.</p>
      {:else if data.judgement === "추천"}
        <p class="fine">SKU 판정 추천{data.judgementReason ? ` — ${data.judgementReason}` : ""}</p>
      {/if}
      <ol class="steps" aria-label="만드는 순서">
        {#each STEPS as s, i (s)}<li class:on={busy}><span class="n">{i + 1}</span>{s}</li>{/each}
      </ol>
      <p class="fine">매일 소싱과 같은 순서로 만듭니다 — 1~3분 걸립니다. 만든 초안은 검수 → 승인 → 쿠팡 등록 순서로만 나갑니다(검수 전에는 올라가지 않습니다). 같은 상품의 초안이 이미 있으면 그 초안을 엽니다.</p>
      {#if err}<p class="bad" role="alert">초안을 만들지 못했습니다 — {err}</p>{/if}
      <div class="row">
        <Button kind="primary" {busy} busyLabel="만드는 중… 1~3분" disabled={!keyword.trim()} onclick={() => void make()}>초안 만들기</Button>
        {#if !keyword.trim()}<span class="fine">발견 키워드를 넣어야 만듭니다</span>{/if}
      </div>
    </section>
  </div>
{/if}

<style>
  .new {
    max-width: 720px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px 20px;
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .title {
    margin: 0;
    font-size: var(--fs-title);
  }
  .facts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    font-size: 14px;
  }
  .facts div {
    display: grid;
    grid-template-columns: 96px 1fr;
    align-items: center;
    gap: 8px;
  }
  dt {
    color: var(--ink-3);
  }
  dd {
    margin: 0;
  }
  input {
    width: 100%;
    max-width: 320px;
    padding: 6px 10px;
    border: 1px solid var(--rule-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .steps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .steps li {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border: var(--line);
    border-radius: var(--radius-pill);
    color: var(--ink-2);
  }
  /* E-1 진행 = 보라 */
  .steps li.on {
    border-color: var(--accent-line);
    background: var(--accent-tint);
    color: var(--accent-strong);
  }
  .n {
    font-weight: 700;
  }
  .fine {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .warn {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .bad {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .back {
    margin-top: 12px;
  }
</style>
