<script lang="ts">
  import Button from "../ui/Button.svelte";

  /**
   * "이 건만 다시 읽기" — 목록 캐시를 거치지 않고 쿠팡에서 이 한 건만 지금 읽어 한 줄로 보인다(쿠팡 쓰기 없음).
   * load 는 보일 한 줄 또는 실패 사유를 준다.
   */
  let { load }: { load: () => Promise<{ ok: true; text: string } | { ok: false; reason: string }> } = $props();
  let busy = $state(false);
  let line = $state<{ ok: boolean; text: string; at: string } | null>(null);

  async function run() {
    busy = true;
    const r = await load();
    line = r.ok ? { ok: true, text: r.text, at: new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) } : { ok: false, text: r.reason, at: "" };
    busy = false;
  }
</script>

<div class="rr">
  <Button kind="quiet" icon="clock" {busy} busyLabel="읽는 중…" onclick={() => void run()}>이 건만 다시 읽기</Button>
  {#if line}<span class={line.ok ? "now" : "bad"} role="status">{line.ok ? `쿠팡 지금(${line.at}) — ` : ""}{line.text}</span>{/if}
</div>

<style>
  .rr {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    font-size: 13px;
  }
  .now {
    color: var(--ink-2);
  }
  .bad {
    color: var(--danger);
  }
</style>
