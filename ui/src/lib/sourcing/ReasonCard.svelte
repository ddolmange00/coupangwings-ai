<script lang="ts">
  import type { KeywordReason } from "../api/contract/keywords";
  import { NO_REASONS, REASON_TONE, reasonAsOf } from "./format";

  /**
   * 사유 카드 — "이 키워드가 왜 좋은가 · 왜 지금 추천하나"(keywords.ts KeywordReason, 수집 끝 채점이 굳힌 값).
   * 서버가 정한 순서 그대로 좋은 점(✓) → 주의(!) → 미확인(?). 줄마다 문장 + 기준 날짜("9/25 기준" — 재료가 오래되면 날짜로 보인다).
   * 빈 배열 = "사유 기록 없음"(옛 채점·채점 전 — 빈칸으로 두지 않는다).
   * note = 기존 판정 사유(근거 비율 문장) — 카드 아래 작은 글씨로 남긴다.
   * 좁은 화면: 날짜가 문장 밑으로 내려간다(가로 스크롤 없음).
   */
  let { reasons, note = null }: { reasons: readonly KeywordReason[]; note?: string | null } = $props();
</script>

<div class="rc">
  {#if reasons.length === 0}
    <p class="none">{NO_REASONS}</p>
  {:else}
    <ul class="lines" aria-label="추천 사유">
      {#each reasons as r, i (i)}
        {@const at = reasonAsOf(r.asOf)}
        <li class={r.tone}>
          <span class="mark" aria-hidden="true">{REASON_TONE[r.tone].mark}</span>
          <span class="text"><span class="visually-hidden">{REASON_TONE[r.tone].label}: </span>{r.text}</span>
          {#if at}<span class="at">{at}</span>{/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if note}<p class="note">{note}</p>{/if}
</div>

<style>
  .rc {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    text-align: start;
  }
  .lines {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
    line-height: 1.5;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 6px;
    min-width: 0;
  }
  .mark {
    flex: none;
    width: 1em;
    font-weight: 700;
    text-align: center;
  }
  .good .mark {
    color: var(--ok);
  }
  .caution .mark {
    color: var(--warn);
  }
  .unknown .mark,
  .unknown .text {
    color: var(--ink-3);
  }
  .text {
    flex: 1 1 14em;
    min-width: 0;
    color: var(--ink);
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .at {
    flex: none;
    margin-left: auto;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .none {
    margin: 0;
    color: var(--ink-3);
    font-size: 13px;
  }
  .note {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    white-space: normal;
  }
</style>
