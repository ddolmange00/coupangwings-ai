<script lang="ts">
  import { resolve } from "$app/paths";
  import type { CallFail } from "$lib/api/client";
  import type { FunnelChip, FunnelRes, FunnelStage } from "$lib/api/contract/funnel";
  import { formatAsOf } from "$lib/shell/time";
  import Icon from "$lib/ui/Icon.svelte";
  import Skeleton from "$lib/ui/Skeleton.svelte";
  import TweenedNumber from "$lib/ui/TweenedNumber.svelte";
  import { STAGE_SKELETON, pctText, stageAria } from "./funnel";

  /**
   * 판매 퍼널(홈) — "키워드에서 판매까지 어디에 몇 개가 머물러 있고, 어디서 막혔나"를 한눈에, 막힌 곳으로 바로.
   *   넓은 화면: 여섯 단계를 이은 가로 띠. 단계마다 큰 숫자(머문 수) · 앞 단계에서 넘어온 비율(단계 이름 줄의 괘선에 걸친 이음표) · 나눔 · 막힘 칩.
   *              가장 많이 빠지는 단계는 이음표를 경고색으로. 단계 이름·숫자를 누르면 그 단계 일하는 곳(걸러진 목록)으로, 칩은 그 막힘으로.
   *   좁은 화면: 세로 단계표 — 한 줄 = 한 단계(점·잇는 선 · 이름 · 넘어온 비율 · 첫 막힘 · 숫자), 줄 전체가 링크.
   * 저장분만(GET /api/v2/funnel — 쿠팡 호출 없음). 모르는 값은 "모름" + 사유, 0 으로 그리지 않는다.
   * 모션: 새로고침으로 숫자가 바뀌면 200ms 에 흐른다(TweenedNumber). 그 밖의 움직임은 없다.
   */
  let { promise }: { promise: Promise<FunnelRes | CallFail> } = $props();

  let res = $state<FunnelRes | CallFail | null>(null);
  $effect(() => {
    const p = promise;
    let live = true;
    void p.then((r) => {
      if (live) res = r;
    });
    return () => {
      live = false;
    };
  });

  const ok = $derived(res?.ok ? res : null);
  const failed = $derived(res !== null && !res.ok ? res.reason : null);
  const to = (href: string) => `${resolve("/")}${href.replace(/^\//, "")}`;
  const count = (v: number) => v.toLocaleString("ko-KR");
  const CHIP_ICON = { block: "alert", human: "people", info: null } as const;
</script>

{#snippet chip(c: FunnelChip)}
  {@const icon = CHIP_ICON[c.tone]}
  {#if c.href}
    <a class="chip {c.tone}" href={to(c.href)}>{#if icon}<Icon name={icon} size={12} />{/if}<span class="cl">{c.label}</span><b class="num">{c.count === null ? "모름" : count(c.count)}</b></a>
  {:else}
    <span class="chip {c.tone}">{#if icon}<Icon name={icon} size={12} />{/if}<span class="cl">{c.label}</span><b class="num">{c.count === null ? "모름" : count(c.count)}</b></span>
  {/if}
{/snippet}

{#snippet bigCount(s: FunnelStage)}
  {#if s.count === null}<span class="unk">모름</span>{:else}<TweenedNumber value={s.count} format={count} />{/if}
{/snippet}

<section class="funnel" aria-labelledby="funnel-title" aria-busy={res === null}>
  <div class="ph">
    <h2 id="funnel-title">판매 퍼널</h2>
    <span class="sub">키워드에서 판매까지 · 단계마다 지금 머문 수 · 이름을 누르면 그 단계 일하는 곳으로</span>
    <span class="legend" aria-label="칩 뜻">
      <span class="lg block"><Icon name="alert" size={12} />자료 필요</span>
      <span class="lg human"><Icon name="people" size={12} />사람 확인</span>
      <span class="lg info">참고</span>
    </span>
  </div>
  {#if failed}
    <p class="bad" role="status"><Icon name="alert" size={14} />{failed.startsWith("판매 퍼널") ? failed : `판매 퍼널을 읽지 못했습니다 — ${failed}`} · 새로고침으로 다시 부릅니다</p>
  {:else}

  <!-- 넓은 화면: 이은 가로 띠 -->
  <ol class="band wide" role="list">
    {#if ok}
      {#each ok.stages as s, i (s.id)}
        {@const worst = ok.bottleneck === s.id}
        <li class="step" class:worst aria-label={stageAria(s, worst)}>
          {#if i > 0}
            <span class="conv" class:low={worst} class:none={!s.conversion} title={s.conversion?.label ?? "앞 단계와 같은 단위로 셀 수 없어 비율을 싣지 않았습니다"} aria-hidden="true">
              <Icon name="chevron-right" size={12} />{s.conversion ? pctText(s.conversion.pct) : "—"}
            </span>
          {/if}
          <a class="head" href={to(s.href)}>
            <span class="name">{s.label}</span>
            <span class="big num">{@render bigCount(s)}<small>{s.count === null ? "" : s.unit}</small></span>
            <span class="what">{s.countLabel}{#if worst}<span class="flag">가장 많이 빠짐</span>{/if}</span>
          </a>
          {#if s.reason}<p class="why">{s.reason}</p>{/if}
          {#if s.parts.length}
            <dl class="parts">
              {#each s.parts as p (p.label)}<div><dt>{p.label}</dt><dd class="num" class:unk={p.count === null}>{p.count === null ? "모름" : count(p.count)}</dd></div>{/each}
            </dl>
          {/if}
          {#if s.blockers.length}
            <div class="chips">{#each s.blockers.slice(0, 3) as c (c.label)}{@render chip(c)}{/each}</div>
          {/if}
          <p class="foot" title={[s.source, s.note].filter(Boolean).join("\n")}>
            {s.asOf ? `${formatAsOf(s.asOf).text} 기준` : "기준 시각 모름"}{#if s.note} · {s.note}{/if}
          </p>
        </li>
      {/each}
    {:else}
      {#each STAGE_SKELETON as label (label)}
        <li class="step">
          <span class="head"><span class="name">{label}</span><Skeleton width="56px" height="30px" /><Skeleton width="88px" height="14px" /></span>
          <Skeleton width="80%" height="14px" />
        </li>
      {/each}
    {/if}
  </ol>

  <!-- 좁은 화면: 세로 단계표 — 줄 전체가 링크 -->
  <ol class="stepper narrow" role="list">
    {#if ok}
      {#each ok.stages as s, i (s.id)}
        {@const worst = ok.bottleneck === s.id}
        {@const first = s.blockers[0]}
        <li class:worst>
          <a class="srow" href={to(s.href)} aria-label={stageAria(s, worst)}>
            <span class="rail" aria-hidden="true"><span class="node"></span></span>
            <span class="sbody">
              <span class="sname">{s.label}{#if worst}<span class="flag">가장 많이 빠짐</span>{/if}</span>
              <span class="smeta">
                {#if i > 0}<span class="sconv" class:low={worst}>{s.conversion ? `넘어온 비율 ${pctText(s.conversion.pct)}` : "비율 없음"}</span>{/if}
                {#if s.reason}<span class="swhy">{s.reason}</span>
                {:else if first}<span class="sblock {first.tone}">{first.label} {first.count === null ? "모름" : count(first.count)}{s.blockers.length > 1 ? ` 외 ${s.blockers.length - 1}` : ""}</span>{/if}
              </span>
            </span>
            <span class="sn num">{@render bigCount(s)}</span>
            <Icon name="chevron-right" size={18} />
          </a>
        </li>
      {/each}
    {:else}
      {#each STAGE_SKELETON as label (label)}
        <li><span class="srow"><span class="rail" aria-hidden="true"><span class="node"></span></span><span class="sbody"><span class="sname">{label}</span><Skeleton width="120px" height="12px" /></span><Skeleton width="36px" height="22px" /></span></li>
      {/each}
    {/if}
  </ol>
  {/if}
</section>

<style>
  .funnel {
    min-width: 0;
  }
  .ph {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px var(--sp-1);
    margin-bottom: var(--sp-1);
  }
  h2 {
    font-size: var(--fs-section);
    font-weight: 600;
    line-height: var(--lh-section);
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .legend {
    display: inline-flex;
    gap: var(--sp-1);
    margin-left: auto;
    font-size: var(--fs-aux);
  }
  .lg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .bad {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    padding: 10px 12px;
    border: var(--line);
    border-radius: var(--radius-md);
    color: var(--danger);
    font-size: 13px;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .unk {
    color: var(--ink-3);
    font-size: 18px;
    font-weight: 500;
  }

  /* ── 넓은 화면: 한 패널, 여섯 칸을 세로 괘선으로 잇고 괘선 위에 넘어온 비율(이음표) ── */
  .band,
  .stepper {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .band {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    border: var(--line);
    border-radius: var(--radius-md);
  }
  .step {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 12px 14px 12px;
  }
  .step + .step {
    border-left: var(--line);
  }
  /* 이음표 — 앞 칸에서 이 칸으로 넘어온 비율. 괘선 한가운데(숫자 높이)에 걸친다 */
  .conv {
    position: absolute;
    top: 11px;
    left: 0;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 1px;
    padding: 1px 6px 1px 3px;
    border: var(--line-strong);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 18px;
    white-space: nowrap;
    transform: translateX(-50%);
  }
  .conv :global(svg) {
    color: var(--ink-3);
  }
  .conv.none {
    color: var(--ink-3);
    font-weight: 400;
  }
  .conv.low {
    border-color: var(--warn);
    background: var(--warn-tint);
    color: var(--warn);
  }
  .conv.low :global(svg) {
    color: var(--warn);
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: -4px -6px 0;
    padding: 4px 6px 6px;
    border-radius: var(--radius-sm);
    color: var(--ink);
    text-decoration: none;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  a.head:hover {
    background: var(--hover);
  }
  a.head:hover .name {
    font-weight: 700;
  }
  a.head:focus-visible,
  .chip:focus-visible,
  .srow:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .name {
    color: var(--ink-2);
    font-size: 13px;
    font-weight: 600;
  }
  .step:not(:first-child) .name {
    padding-left: 30px; /* 이음표 자리(괘선에 걸친 오른쪽 반) */
  }
  .step:not(:last-child) .name {
    padding-right: 24px; /* 다음 칸 이음표의 왼쪽 반 */
  }
  .big {
    display: flex;
    align-items: baseline;
    gap: 3px;
    min-height: 34px;
    font-size: 28px;
    font-weight: 600;
    line-height: 1.2;
  }
  .big small {
    color: var(--ink-3);
    font-size: 13px;
    font-weight: 500;
  }
  .what {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 6px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .flag {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: var(--fs-aux);
    font-weight: 600;
    line-height: 18px;
    white-space: nowrap;
  }
  .why {
    color: var(--ink-2);
    font-size: var(--fs-aux);
    line-height: var(--lh-aux);
  }
  .parts {
    display: grid;
    gap: 1px;
    margin: 0;
    padding-top: 6px;
    border-top: var(--line);
    font-size: 13px;
  }
  .parts div {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .parts dt {
    color: var(--ink-2);
  }
  .parts dd {
    margin: 0;
    font-weight: 600;
    text-align: right;
  }
  .parts dd.unk {
    font-size: 13px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    max-width: 100%;
    min-height: 22px;
    padding: 1px 6px;
    line-height: 1.35;
    border: var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    text-decoration: none;
    transition: background-color var(--dur-hover) var(--ease-out-quart);
  }
  .chip .cl {
    min-width: 0;
  }
  .chip b {
    color: var(--ink);
    font-weight: 700;
  }
  .chip.block {
    border-color: transparent;
    background: var(--warn-tint);
    color: var(--warn);
  }
  .chip.block b {
    color: var(--warn);
  }
  .chip.human {
    border-color: var(--rule-strong);
    color: var(--ink);
  }
  .chip.info {
    border-color: transparent;
    background: var(--surface-2);
    color: var(--ink-3);
  }
  a.chip:hover {
    background: var(--hover);
  }
  a.chip.block:hover {
    background: var(--warn-tint);
    text-decoration: underline;
  }
  .lg.block {
    color: var(--warn);
  }
  .lg.human {
    color: var(--ink);
  }
  .lg.info {
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--ink-3);
  }
  .foot {
    display: -webkit-box;
    margin-top: auto;
    overflow: hidden;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    line-height: var(--lh-aux);
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 4;
    line-clamp: 4;
  }
  .narrow {
    display: none;
  }

  /* 넓은 화면 사이(768~1099px): 세 칸 두 줄 — 줄 머리 칸(4번째)은 이음표를 칸 안 왼쪽 위에 */
  @media (max-width: 1099.98px) {
    .band {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .step:nth-child(4) {
      border-left: 0;
    }
    .step:nth-child(n + 4) {
      border-top: var(--line);
    }
    .step:nth-child(4) .conv {
      left: 14px;
      transform: none;
    }
    .step:nth-child(4) .name {
      padding-left: 64px;
    }
  }

  /* ── 좁은 화면(<768px): 세로 단계표 ── */
  @media (max-width: 767.98px) {
    .legend {
      margin-left: 0;
    }
    .wide {
      display: none;
    }
    .narrow {
      display: block;
    }
    .stepper li {
      position: relative;
    }
    .srow {
      display: grid;
      grid-template-columns: 20px minmax(0, 1fr) auto 18px;
      align-items: center;
      gap: 10px;
      min-height: 56px;
      padding: 6px 4px 6px 0;
      color: var(--ink);
      text-decoration: none;
      -webkit-tap-highlight-color: transparent;
      transition:
        background-color var(--dur-hover) var(--ease-out-quart),
        transform var(--dur-press) var(--ease-out-quart);
    }
    a.srow:active {
      transform: scale(0.98);
      background: var(--hover);
    }
    .srow :global(svg) {
      color: var(--ink-3);
    }
    /* 점과 잇는 선 — 선은 줄 사이를 잇는다(마지막 줄은 아래로 잇지 않는다) */
    .rail {
      position: relative;
      align-self: stretch;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .rail::before {
      content: "";
      position: absolute;
      top: -6px;
      bottom: -6px;
      left: 50%;
      width: 2px;
      background: var(--rule);
      transform: translateX(-50%);
    }
    .stepper li:first-child .rail::before {
      top: 50%;
    }
    .stepper li:last-child .rail::before {
      bottom: 50%;
    }
    .node {
      position: relative;
      width: 10px;
      height: 10px;
      border: 2px solid var(--ink);
      border-radius: 50%;
      background: var(--surface);
    }
    li.worst .node {
      border-color: var(--warn);
      background: var(--warn);
    }
    .sbody {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .sname {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px 6px;
      font-size: 15px;
      font-weight: 600;
    }
    .smeta {
      display: flex;
      flex-wrap: wrap;
      gap: 0 8px;
      color: var(--ink-3);
      font-size: var(--fs-aux);
    }
    .sconv {
      font-variant-numeric: tabular-nums;
    }
    .sconv.low {
      color: var(--warn);
      font-weight: 600;
    }
    .swhy {
      color: var(--ink-2);
    }
    .sblock.block {
      color: var(--warn);
      font-weight: 600;
    }
    .sblock.human {
      color: var(--ink-2);
      font-weight: 600;
    }
    .sn {
      font-size: 20px;
      font-weight: 700;
      text-align: right;
    }
    .sn .unk {
      font-size: 15px;
    }
    .stepper li + li .srow {
      border-top: var(--line);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .head,
    .chip,
    .srow {
      transition: none;
    }
    a.srow:active {
      transform: none;
    }
  }
</style>
