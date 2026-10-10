<script lang="ts">
  import { PROXY_STAGE_LABEL, type ProxyStage, type ProxyTaskRow } from "../api/contract/operations";
  import { updateProxyTask } from "../api/operations";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import CopyButton from "./CopyButton.svelte";
  import { STAGE_FLOW, localPhone, nextStage, parseKrw, prevStage, splitCustomsWarnings } from "./modes";

  /**
   * 해외 구매 할 일 한 건 — 장면: "알바가 이 주문을 해외에서 사고, 한 일을 적고, 다음 칸으로 넘긴다".
   * 왼쪽 = 살 것(판매처·옵션·수량) + 배대지 신청서에 붙여 넣을 통관 정보 · 오른쪽 = 적을 것(주문번호·배대지 송장·실결제액) + 단계 버튼.
   * 🔴 구매·결제는 사람이 한다. 여기서 바뀌는 것은 이 앱의 진행 기록뿐(쿠팡 쓰기 아님).
   */
  let { row, ondone }: { row: ProxyTaskRow; ondone: (text: string) => Promise<void> } = $props();

  // 입력은 저장된 값에서 시작한다(행이 새로 그려져도 같은 키면 이 칸이 유지된다)
  // svelte-ignore state_referenced_locally
  let orderNo = $state(row.overseasOrderNo ?? "");
  // svelte-ignore state_referenced_locally
  let tracking = $state(row.forwarderTracking ?? "");
  // svelte-ignore state_referenced_locally
  let paid = $state(row.paidKrw === null ? "" : row.paidKrw.toLocaleString("ko-KR"));
  let busy = $state<ProxyStage | "save" | null>(null);
  let failure = $state<string | null>(null);

  const paidCheck = $derived(parseKrw(paid));
  const dirty = $derived(
    orderNo.trim() !== (row.overseasOrderNo ?? "") ||
      tracking.trim() !== (row.forwarderTracking ?? "") ||
      (paidCheck.ok && paidCheck.value !== row.paidKrw),
  );
  const next = $derived(nextStage(row.stage));
  const prev = $derived(prevStage(row.stage));
  const warn = $derived(splitCustomsWarnings(row.warnings));
  const stepAt = $derived(STAGE_FLOW.indexOf(row.stage));
  const cu = $derived(row.customs);
  const phone = $derived(localPhone(cu?.phone ?? null));
  const pcc = $derived(cu?.pcc ?? cu?.oneTimePccc ?? null);
  const allCustoms = $derived(cu ? [cu.recipientName ?? "", pcc ?? "", phone ?? "", cu.postCode ?? "", cu.address ?? ""].join("\t") : null);

  async function save(stage: ProxyStage, what: string): Promise<string | null> {
    if (!paidCheck.ok) return paidCheck.reason;
    busy = stage === row.stage ? "save" : stage;
    failure = null;
    const r = await updateProxyTask({
      key: row.key,
      stage,
      overseasOrderNo: orderNo.trim() || null,
      forwarderTracking: tracking.trim() || null,
      paidKrw: paidCheck.value,
    });
    busy = null;
    if (!r.ok) {
      failure = r.reason;
      return r.reason;
    }
    await ondone(`${row.productName} — ${what}`);
    return null;
  }
</script>

<li class="task" class:over={row.due === "over"} class:closed={row.stage === "shipped" || row.stage === "canceled"}>
  <header class="head">
    <div class="title">
      <b class="name">{row.productName}</b>
      <span class="meta">
        {#if row.optionLabel}<span>옵션 <b>{row.optionLabel}</b></span>{/if}
        <span>해외에서 <b class="num">{row.qty}개</b> <span class="aux">({row.qtyNote})</span></span>
        <span class="aux">주문 {row.orderId || "—"}{row.orderedAt ? ` · ${formatAsOf(row.orderedAt).text}` : ""}</span>
      </span>
    </div>
    {#if row.stage === "canceled"}
      <span class="badge muted">취소</span>
    {:else if row.due === "over"}
      <span class="badge danger" title="출고 기한 {row.deadlineDays}일(기본 출고 소요일 — 가정)">기한 지남 · {row.ageDays}일째</span>
    {:else if row.due === "soon"}
      <span class="badge warn" title="출고 기한 {row.deadlineDays}일(기본 출고 소요일 — 가정)">기한 임박 · {row.ageDays}일째</span>
    {:else}
      <span class="badge" title="출고 기한 {row.deadlineDays}일(기본 출고 소요일 — 가정)">{row.ageDays}일째 · 기한 {row.deadlineDays}일</span>
    {/if}
  </header>

  {#if row.stage !== "canceled"}
    <ol class="steps" aria-label="진행 단계">
      {#each STAGE_FLOW as s, i (s)}
        <li class="step" class:done={i < stepAt} class:now={i === stepAt} aria-current={i === stepAt ? "step" : undefined}>
          <span class="dot" aria-hidden="true"></span>{PROXY_STAGE_LABEL[s]}
        </li>
      {/each}
    </ol>
  {/if}

  <div class="body">
    <section class="buy" aria-label="살 것과 통관 정보">
      <p class="src">
        <span class="k">판매처</span>
        {#if row.url}
          <a href={row.url} target="_blank" rel="noreferrer">{row.platform} 상품 {row.itemId} 열기</a>
        {:else}
          <span>{row.platform} 상품 {row.itemId}</span>
        {/if}
      </p>
      {#if row.urlNote}<p class="bad">{row.urlNote}</p>{/if}
      {#if cu}
        <!-- 배대지 신청(구매 전·구매함)에 쓰는 칸 — 도착 뒤에는 접어 둔다(다시 열 수 있다) -->
        <details class="customs disclosure" open={row.stage === "todo" || row.stage === "bought"}>
          <summary class="customs-head">
            <span class="k">배대지 신청 정보 <span class="aux">수취인 {cu.recipientName ?? "없음"}</span></span>
            <CopyButton value={allCustoms} label="한 줄로 복사" what="통관 정보 전체" />
          </summary>
          <dl>
            <div><dt>수취인</dt><dd>{cu.recipientName ?? "없음"}</dd><CopyButton value={cu.recipientName} what="수취인" /></div>
            <div><dt>통관부호</dt><dd class="mono">{cu.pcc ?? (cu.oneTimePccc ? `일회용 ${cu.oneTimePccc}` : "없음")}</dd><CopyButton value={pcc} what="통관부호" /></div>
            <div><dt>통관용 전화</dt><dd class="num">{phone ?? "없음"}</dd><CopyButton value={phone} what="통관용 전화" /></div>
            <div><dt>우편번호</dt><dd class="num">{cu.postCode ?? "없음"}</dd><CopyButton value={cu.postCode} what="우편번호" /></div>
            <div class="wide"><dt>주소</dt><dd>{cu.address ?? "없음"}</dd><CopyButton value={cu.address} what="주소" /></div>
          </dl>
        </details>
      {/if}
    </section>

    <section class="record" aria-label="한 일 적기">
      <label>
        <span>해외 주문번호</span>
        <input bind:value={orderNo} autocomplete="off" maxlength="80" placeholder="예: TB-20261008-1234" />
      </label>
      <label>
        <span>배대지 송장</span>
        <input bind:value={tracking} autocomplete="off" maxlength="60" placeholder="예: 7712 3390 1" />
      </label>
      <label>
        <span>실결제액(원)</span>
        <input bind:value={paid} inputmode="numeric" autocomplete="off" placeholder="예: 18,400" aria-invalid={!paidCheck.ok} />
      </label>
      {#if !paidCheck.ok}<p class="bad">{paidCheck.reason}</p>{/if}
      <div class="acts">
        {#if next}
          <Button kind="primary" busy={busy === next.stage} busyLabel="적는 중…" disabled={busy !== null || !paidCheck.ok} onclick={() => void save(next.stage, `${PROXY_STAGE_LABEL[next.stage]} 단계로 넘겼습니다`)}>
            {next.label} →
          </Button>
        {/if}
        {#if dirty}
          <Button kind="secondary" busy={busy === "save"} busyLabel="저장하는 중…" disabled={busy !== null || !paidCheck.ok} onclick={() => void save(row.stage, "적은 값을 저장했습니다")}>저장</Button>
        {/if}
        {#if prev}
          <Button kind="quiet" disabled={busy !== null} onclick={() => void save(prev, `${PROXY_STAGE_LABEL[prev]} 단계로 되돌렸습니다`)}>
            {row.stage === "canceled" ? "취소 되돌리기" : `${PROXY_STAGE_LABEL[prev]}으로 되돌리기`}
          </Button>
        {/if}
        {#if row.stage !== "canceled" && row.stage !== "shipped"}
          <InlineConfirm
            label="취소로 표시"
            confirmLabel="취소로 표시"
            busyLabel="적는 중…"
            message="해외 구매 할 일만 접습니다. 쿠팡 주문 취소·해외 판매처 환불은 각 사이트에서 직접 하십시오."
            onconfirm={() => save("canceled", "취소로 표시했습니다")}
          />
        {/if}
      </div>
      {#if row.stage === "shipped"}<p class="aux">발송했으면 송장 입력 탭에서 쿠팡 송장을 등록하십시오.</p>{/if}
      {#if failure}<p class="bad" role="alert">{failure}</p>{/if}
      {#if row.updatedAt}<p class="aux">{row.updatedBy ?? "이름 없음"} · {formatAsOf(row.updatedAt).text} 적음</p>{/if}
    </section>
  </div>

  {#if warn.problems.length}
    <ul class="problems">
      {#each warn.problems as w (w)}<li>{w}</li>{/each}
    </ul>
  {/if}
</li>

<style>
  .task {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px 0;
    border-top: var(--line);
  }
  .task.closed .name {
    color: var(--ink-2);
  }
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .title {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .name {
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    color: var(--ink-2);
    font-size: var(--fs-table);
  }
  .meta b {
    color: var(--ink);
    font-weight: 600;
  }
  .aux {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  .badge {
    flex: none;
    padding: 2px 8px;
    border: var(--line);
    border-radius: var(--radius-sm);
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
    white-space: nowrap;
  }
  .badge.warn {
    border-color: transparent;
    background: var(--warn-tint);
    color: var(--warn);
    font-weight: 600;
  }
  .badge.danger {
    border-color: transparent;
    background: var(--danger-tint);
    color: var(--danger);
    font-weight: 600;
  }
  .badge.muted {
    background: var(--surface-2);
  }

  /* 단계 — 지난 칸은 잉크, 지금 칸은 강조(위치), 남은 칸은 흐림 */
  .steps {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .step {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    padding-top: 10px;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .step::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    right: 4px;
    height: 3px;
    border-radius: 2px;
    background: var(--rule);
  }
  .step.done {
    color: var(--ink-2);
  }
  .step.done::before {
    background: var(--ink);
  }
  .step.now {
    color: var(--accent-strong);
    font-weight: 700;
  }
  .step.now::before {
    background: var(--accent);
  }
  .dot {
    width: 8px;
    height: 8px;
    border: 1.5px solid currentColor;
    border-radius: 50%;
  }
  .step.done .dot,
  .step.now .dot {
    background: currentColor;
  }

  .body {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
    gap: var(--sp-2) var(--sp-3);
  }
  .k {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  .buy {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
  .src {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    font-size: var(--fs-table);
  }
  .customs {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    background: var(--surface-2);
  }
  .customs-head {
    cursor: pointer;
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1);
  }
  .customs-head::-webkit-details-marker {
    display: none;
  }
  .customs[open] .customs-head {
    margin-bottom: 6px;
  }
  .customs[open] .customs-head .aux {
    display: none;
  }
  dl {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px var(--sp-2);
    margin: 0;
  }
  dl > div {
    display: grid;
    grid-template-columns: 72px minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-table);
  }
  dl > .wide {
    grid-column: 1 / -1;
  }
  dt {
    color: var(--ink-2);
    font-size: var(--fs-aux);
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .record {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-content: start;
    gap: 8px var(--sp-1);
  }
  .record > :not(label) {
    grid-column: 1 / -1;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    color: var(--ink-2);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  input {
    width: 100%;
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font-size: var(--fs-table);
    font-variant-numeric: tabular-nums;
  }
  input::placeholder {
    color: var(--ink-3);
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  input[aria-invalid="true"] {
    border-color: var(--danger);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-1);
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .problems {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 8px 12px 8px 28px;
    border-radius: var(--radius-md);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .task:not(.over) .problems {
    background: var(--warn-tint);
    color: var(--warn);
  }

  @media (max-width: 1099.98px) {
    .body {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 767.98px) {
    .task {
      padding: 16px;
      margin: 0 0 12px;
      border: var(--line);
      border-radius: var(--radius-lg);
    }
    .head {
      flex-direction: column-reverse;
      align-items: flex-start;
    }
    .steps {
      font-size: 11px;
    }
    dl {
      grid-template-columns: minmax(0, 1fr);
    }
    dl > div {
      grid-template-columns: 80px minmax(0, 1fr) auto;
    }
    .record {
      grid-template-columns: minmax(0, 1fr);
    }
    input {
      min-height: 44px;
      font-size: 16px;
    }
    .acts > :global(*) {
      flex: 1 1 100%;
    }
    .acts :global(.btn) {
      width: 100%;
      min-height: 48px;
    }
  }
</style>
