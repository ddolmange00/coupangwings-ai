<script lang="ts">
  import type { CallFail } from "../api/client";
  import type { CsDraftRes, InquiryRow } from "../api/contract/orders";
  import { draftReply, sendReply } from "../api/orders";
  import { formatAsOf } from "../shell/time";
  import Button from "../ui/Button.svelte";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import { REPLY_MAX, checkReply } from "./labels";

  /**
   * 문의 한 줄 — 원문 · [AI 초안](제안일 뿐) · 편집 · [쿠팡에 전송](2단 확인, 1회 · 되돌릴 수 없음).
   * AI 가 "사실 확인 필요"로 표시하면 확인 체크를 해야 전송된다. 실패하면 쿠팡 사유 원문, 쓴 문장은 그대로.
   */
  let { row, ondone }: { row: InquiryRow; ondone: (text: string) => Promise<void> } = $props();
  let text = $state("");
  let draft = $state<CsDraftRes | CallFail | null>(null);
  let drafting = $state(false);
  let acked = $state(false);
  const check = $derived(checkReply(text));
  const needsAck = $derived(draft?.ok === true && draft.needsReview);

  async function makeDraft() {
    drafting = true;
    draft = await draftReply(row.inquiryId ?? 0, { productName: row.productName, inquiryText: row.content });
    drafting = false;
    if (draft.ok) {
      text = draft.draft;
      acked = false;
    }
  }

  async function send(): Promise<string | null> {
    if (row.inquiryId === null) return "문의 번호가 없습니다";
    const r = await sendReply(row.inquiryId, text.trim());
    if (!r.ok) return r.reason;
    await ondone(`문의 ${row.inquiryId} — ${r.done}`);
    return null;
  }
</script>

<li class="row">
  <div class="what">
    <b>{row.productName || "(상품명 없음)"}</b>
    <span class="sub">문의 {row.inquiryId ?? "—"}{row.inquiryAt ? ` · ${formatAsOf(row.inquiryAt).text}` : ""}</span>
  </div>
  <blockquote>{row.content}</blockquote>
  <div class="acts">
    <Button kind="secondary" busy={drafting} busyLabel="초안 만드는 중…" onclick={() => void makeDraft()}>{draft?.ok ? "AI 초안 다시" : "AI 초안"}</Button>
    <span class="sub">초안은 제안입니다 — 고쳐서 보내십시오</span>
  </div>
  {#if draft && !draft.ok}<p class="bad">초안을 만들지 못했습니다 — {draft.reason}</p>{/if}
  {#if draft?.ok && draft.warnings.length}<ul class="warns">{#each draft.warnings as w (w)}<li>{w}</li>{/each}</ul>{/if}
  <label class="reply">
    <span>답변 <span class="sub">{text.trim().length.toLocaleString("ko-KR")} / {REPLY_MAX.toLocaleString("ko-KR")}자</span></span>
    <textarea rows="4" bind:value={text} maxlength={REPLY_MAX + 200}></textarea>
  </label>
  {#if needsAck}
    <label class="ack"><input type="checkbox" bind:checked={acked} /> AI 가 '사실 확인 필요'로 표시했습니다 — 재고·배송일·환불 여부를 직접 확인했습니다</label>
  {/if}
  <InlineConfirm
    kind="primary"
    label="쿠팡에 전송"
    confirmLabel="전송 확정"
    busyLabel="보내는 중…"
    disabled={!check.ok || (needsAck && !acked) || row.inquiryId === null}
    message="이 문장을 쿠팡 고객문의 답변으로 보냅니다. 한 번 보내면 되돌릴 수 없습니다."
    onconfirm={send}
  />
</li>

<style>
  .row {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 0;
    border-top: var(--line);
  }
  .what {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-1);
    align-items: baseline;
  }
  .sub {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  blockquote {
    margin: 0;
    padding: 8px 12px;
    border-left: 0;
    border-radius: var(--radius-sm);
    box-shadow: inset 0 0 0 1px var(--rule);
    white-space: pre-wrap;
    font-size: var(--fs-table);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .reply {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
    font-weight: 600;
  }
  textarea {
    width: 100%;
    padding: 8px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--fs-table);
    font-weight: 400;
    line-height: 1.5;
    resize: vertical;
  }
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .ack {
    display: flex;
    gap: 6px;
    align-items: center;
    color: var(--warn);
    font-size: 13px;
    font-weight: 600;
  }
  .warns {
    margin: 0;
    padding-left: 18px;
    color: var(--warn);
    font-size: 13px;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
</style>
