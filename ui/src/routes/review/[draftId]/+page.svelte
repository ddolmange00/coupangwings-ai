<script lang="ts">
  import { untrack } from "svelte";
  import { goto, invalidate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { Fail } from "$lib/api/contract/common";
  import type { Decision, DraftEditReq, DraftPreview, DraftRes } from "$lib/api/contract/drafts";
  import { DETAIL_BLOCKS } from "$lib/api/contract/detailContent";
  type DraftOk = Extract<DraftRes, { ok: true }>;
  import { decideDraft, fillDraftContent, imgSrc, previewDraft, rebuildDraft, restoreDraft, saveDraftEdit, trashDraft } from "$lib/api/drafts";
  import WingSection from "$lib/review/WingSection.svelte";
  import { FROM_WORD, contentDiff, contentFormFrom, contentMissing, previewBlocking, tagProblems, tagsDiff, type ContentForm } from "$lib/review/detailEditor";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import { formatAsOf } from "$lib/shell/time";
  import {
    AGENT_VERDICT_LABEL,
    BASIS_LABEL,
    LEVEL_LABEL,
    afterDecision,
    editDiff,
    evidenceLines,
    formFrom,
    pct,
    statusLabel,
    toggleImage,
    won,
    type EditForm,
  } from "$lib/review/labels";
  import Button from "$lib/ui/Button.svelte";
  import EmptyState from "$lib/ui/EmptyState.svelte";
  import RegisterPanel from "$lib/review/RegisterPanel.svelte";
  import OverseasDraftPanel from "$lib/review/OverseasDraftPanel.svelte";
  import { SOURCING_MODE_LABEL } from "$lib/api/contract/overseas";
  import InlineConfirm from "$lib/ui/InlineConfirm.svelte";
  import MarketEvidence from "$lib/market/MarketEvidence.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import { onEscape } from "$lib/ui/keys";
  import VerdictBadge from "$lib/ui/VerdictBadge.svelte";
  import { saleJudgeView, skuSpaPath } from "$lib/sourcing/format";
  import type { PageProps } from "./$types";

  /**
   * S8 검수 — 미리보기(전송 HTML 과 같은 함수) + 검수 열(근거 · AI 재검증 · 판정 · 편집 · 등록).
   * 판정 뒤에는 같은 상태 목록의 다음 초안으로 간다(S8 완료 조건 ④). J/K = 다음/이전.
   * 승인 전 등록 불가 — 승인 후 RegisterPanel에서 현재 입력의 미리보기와 등록을 연결한다.
   */
  let { data }: PageProps = $props();

  const ok = $derived(data.res.ok ? data.res : null);
  const d = $derived(ok?.draft ?? null);
  $effect(() => {
    setPage("검수", ok ? ok.asOf : null, data.res.ok ? "" : data.res.reason);
  });

  const listHref = $derived(`${resolve("/review")}${d && d.status !== "ai_reviewed" ? `?status=${d.status}` : ""}`);
  const draftHref = (id: string) => `${resolve("/review")}/${encodeURIComponent(id)}`;
  const reviewable = $derived(d !== null && (d.status === "ai_reviewed" || d.status === "draft"));
  const editable = $derived(d !== null && d.status !== "listed" && d.status !== "dropped" && d.status !== "trashed");
  // 판정(서버 lib/margin.ts judgeSale — SKU 목록·상세·등록 준비와 같은 함수). 비추천·보류는 막지 않고 보인다
  const sale = $derived(d ? saleJudgeView(d.sale) : null);
  // 판매가 미상(근거 pool·floor) 초안의 가격·마진율은 최소마진가 임시값 — 제목 줄에 판매가·마진으로 내세우지 않는다(판정 줄과 모순 방지)
  const saleUnknown = $derived(d?.sale.basis === "unknown");

  // ───── 편집 ─────
  let base = $state<EditForm>({ summary: "", highlights: "", spec: {}, hero: null, images: [] });
  let form = $state<EditForm>({ summary: "", highlights: "", spec: {}, hero: null, images: [] });
  // 상세 내용 블록(구성품·사이즈·옵션 안내·사용법·관리·주의) · 검색어 — 같은 저장(#32)으로 간다
  const emptyContent = () => Object.fromEntries(DETAIL_BLOCKS.map((b) => [b.block, ""])) as ContentForm;
  let contentBase = $state<ContentForm>(emptyContent());
  let contentForm = $state<ContentForm>(emptyContent());
  let tagsText = $state("");
  $effect(() => {
    const e = ok?.edit;
    if (!e) return;
    untrack(() => {
      base = formFrom(e);
      form = formFrom(e);
      contentBase = contentFormFrom(e.content);
      contentForm = contentFormFrom(e.content);
      tagsText = e.searchTags.join(", ");
      live = null;
      saveMsg = null;
    });
  });
  /** 저장할 것 — 요약·셀링포인트·사진(검수 편집) + 내용 블록 + 검색어. 하나도 안 바뀌면 null */
  const diff = $derived.by((): Omit<DraftEditReq, "registration"> | null => {
    const e = editDiff(base, form);
    const c = contentDiff(contentBase, contentForm);
    const t = tagsDiff(ok?.edit.searchTags ?? [], tagsText);
    if (!e && !c && !t) return null;
    return { ...(e ?? {}), ...(c ? { detail: c } : {}), ...(t ? { searchTags: t } : {}) };
  });
  const tagIssues = $derived(tagProblems(tagsText));

  /** 고치는 중 미리보기(#34, 저장 없이) — 입력이 멈추고 0.5초 뒤 */
  let live = $state<DraftPreview | Fail | null>(null);
  let liveCtrl: AbortController | null = null;
  $effect(() => {
    const change = diff;
    const id = d?.id;
    if (!id) return;
    liveCtrl?.abort();
    if (change === null) {
      live = null;
      return;
    }
    const ctrl = new AbortController();
    liveCtrl = ctrl;
    const timer = setTimeout(() => {
      void previewDraft({ draftId: id, ...change }, ctrl.signal).then((res) => {
        if (!ctrl.signal.aborted) live = res.ok ? res.preview : res;
      });
    }, 500);
    return () => clearTimeout(timer);
  });
  let registrationPreview = $state<DraftPreview | null>(null);
  let registrationPending = $state(false);
  let registrationError = $state<string | null>(null);
  const preview = $derived(live && "html" in live ? live : (!diff && registrationPreview ? registrationPreview : (ok?.preview ?? null)));
  const liveFail = $derived(live && "ok" in live && !live.ok ? live.reason : null);

  let saving = $state(false);
  let saveMsg = $state<{ bad: boolean; text: string } | null>(null);
  /** @returns 저장했거나 저장할 것이 없으면 true */
  async function save(): Promise<boolean> {
    if (!d || !diff) return true;
    saving = true;
    const res = await saveDraftEdit(d.id, diff);
    saving = false;
    if (!res.ok) {
      saveMsg = { bad: true, text: `저장하지 못했습니다 — ${res.reason}` };
      return false;
    }
    await invalidate("app:draft");
    saveMsg = {
      bad: res.reopened,
      text: `${res.changed.join(", ") || "바뀐 것 없음"} 저장${res.reopened ? " · 승인이 풀렸습니다 — 다시 승인하십시오" : ""}${res.logReason ? ` · 기록 실패: ${res.logReason}` : ""}`,
    };
    return true;
  }

  // ───── 판정 ─────
  let busy = $state<Decision | "rebuild" | "trash" | "restore" | null>(null);
  let actMsg = $state<{ bad: boolean; text: string } | null>(null);
  let rejecting = $state(false);
  let rejectNote = $state("");
  let rejectInput = $state<HTMLInputElement | null>(null);

  async function decide(decision: Decision, note = "") {
    if (!d || !ok) return;
    busy = decision;
    actMsg = null;
    // 🔴 저장 안 한 편집(모델명 등 사양)을 두고 승인하면 그 입력이 버려지고 등록 단계에서 다시 비어 보인다 — 승인이 먼저 저장한다
    if (decision === "approve" && diff) {
      if (!(await save())) {
        busy = null;
        actMsg = { bad: true, text: "편집을 저장하지 못해 승인하지 않았습니다 — 편집 칸 아래 사유를 확인하십시오" };
        return;
      }
    }
    const res = await decideDraft(d.id, decision, note);
    busy = null;
    if (!res.ok) {
      actMsg = { bad: true, text: res.reason };
      return;
    }
    rejecting = false;
    rejectNote = "";
    const next = decision === "reopen" ? null : afterDecision(ok.neighbors);
    if (next) await goto(draftHref(next));
    else await invalidate("app:draft");
    actMsg = { bad: false, text: `${d.title.slice(0, 24)} → ${statusLabel(res.status)}${res.logReason ? ` · 기록 실패: ${res.logReason}` : ""}` };
  }

  /** 상세 내용 채우기 — 사진 글자(이미지 문구 검사 결과)에서 근거 있는 줄만. 사람이 고친 블록은 덮지 않는다 */
  let filling = $state(false);
  let fillMsg = $state<{ bad: boolean; text: string; rejected: string[] } | null>(null);
  async function fillContent() {
    if (!d) return;
    if (diff && !(await save())) return;
    filling = true;
    fillMsg = null;
    const res = await fillDraftContent(d.id);
    filling = false;
    if (!res.ok) {
      fillMsg = { bad: true, text: res.reason, rejected: [] };
      return;
    }
    await invalidate("app:draft");
    fillMsg = {
      bad: res.reopened,
      text: `${res.filled.length ? `채움: ${res.filled.join(", ")}` : "새로 채운 블록 없음"}${res.missing.length ? ` · 근거 없음: ${res.missing.map((m) => m.split(" — ")[0]).join(", ")}` : ""}${res.reopened ? " · 승인이 풀렸습니다 — 다시 승인하십시오" : ""}`,
      rejected: res.rejected,
    };
  }
  /** 사진 글자를 막 읽었다 — 내용 채우기를 권한다 */
  let scanned = $state(false);

  async function rebuild() {
    if (!d) return;
    busy = "rebuild";
    actMsg = null;
    const res = await rebuildDraft(d.id);
    busy = null;
    actMsg = res.ok
      ? { bad: res.failures.length > 0, text: `다시 읽음 — ${res.note}${res.failures.length ? ` · ${res.failures.join(" | ")}` : ""}` }
      : { bad: true, text: res.reason };
    await invalidate("app:draft");
  }

  async function moveTrash(restore = false): Promise<string | null> {
    if (!d) return "초안을 찾지 못했습니다";
    busy = restore ? "restore" : "trash";
    const res = restore ? await restoreDraft(d.id) : await trashDraft(d.id);
    busy = null;
    if (!res.ok) return res.reason;
    await invalidate("app:draft");
    actMsg = { bad: false, text: `${restore ? "초안을 복원했습니다 — 다시 승인하십시오" : "휴지통으로 옮겼습니다 — 내용과 기록은 보관됩니다"}${res.logReason ? ` · 기록 실패: ${res.logReason}` : ""}` };
    return null;
  }

  function onKey(event: KeyboardEvent) {
    if (!ok || event.ctrlKey || event.metaKey || event.altKey) return;
    const t = event.target as HTMLElement | null;
    if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
    const target = event.key === "j" ? ok.neighbors.next : event.key === "k" ? ok.neighbors.prev : undefined;
    if (target === undefined) return;
    event.preventDefault();
    if (target) void goto(draftHref(target));
  }

  const srcdoc = (html: string) =>
    `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><body style="margin:0;background:#fff">${html}</body>`;
</script>

<svelte:window onkeydown={onKey} />

{#snippet middleSections(o: DraftOk)}
  <WingSection n={4} id="w-photos" title="이미지 ② 상세페이지 사진" hint="누른 순서대로 상세페이지에 실립니다 · ◎ = 대표이미지" check={o.preview.heroImage ? [] : ["대표이미지가 없습니다"]}>
    <ul class="pool">
      {#each o.edit.pool as url (url)}
        {@const at = form.images.indexOf(url)}
        <li class:picked={at >= 0}>
          <button type="button" class="pic" aria-pressed={at >= 0} onclick={() => (form.images = toggleImage(form.images, url))} title={at >= 0 ? "상세에서 빼기" : "상세에 넣기"}>
            <img src={imgSrc(url)} alt="" width="72" height="72" loading="lazy" decoding="async" />
            {#if at >= 0}<span class="order num">{at + 1}</span>{/if}
          </button>
          <button type="button" class="hero" class:on={form.hero === url} aria-pressed={form.hero === url} aria-label="대표이미지로" onclick={() => (form.hero = url)} title="대표이미지로">◎</button>
        </li>
      {/each}
    </ul>
  </WingSection>

  <WingSection
    n={5}
    id="w-detail"
    title="상세설명"
    hint={d?.status === "approved" ? "상세페이지 본문 — 고쳐서 저장하면 승인이 풀려 다시 승인해야 합니다" : "상세페이지 본문 — 줄마다 한 항목. 빈 블록은 상세페이지에 싣지 않습니다"}
    check={o.edit.content.filter((c) => !c.lines.length).map((c) => `${c.label} 비었음`)}
  >
    <label class="f">
      <span>한 줄 소개 <span class="opt">300자</span></span>
      <textarea rows="2" maxlength="300" bind:value={form.summary}></textarea>
    </label>
    <label class="f">
      <span>핵심 셀링포인트 <span class="opt">줄마다 1개 · 3~5줄 · 줄당 80자 {o.edit.content[0]?.from ? `· ${FROM_WORD[o.edit.content[0].from] ?? o.edit.content[0].from}` : ""}</span></span>
      <textarea rows="4" bind:value={form.highlights}></textarea>
    </label>
    {#each DETAIL_BLOCKS as b (b.block)}
      {@const cur = o.edit.content.find((c) => c.block === b.block)}
      <label class="f">
        <span>{b.label} <span class="opt">{b.hint}{cur?.from ? ` · ${FROM_WORD[cur.from] ?? cur.from}` : ""}</span></span>
        <textarea rows={b.block === "size" ? 3 : 2} bind:value={contentForm[b.block]} placeholder={b.block === "size" ? "예: 가로 · 39cm (한 줄에 항목 하나)" : "비어 있음 — 공급사 원문에 근거가 있으면 자동으로 채워집니다"}></textarea>
      </label>
      {#if cur?.quotes.length}
        <details class="quotes">
          <summary>원문 근거 {cur.quotes.length}줄 <span class="opt">{cur.source ?? ""}</span></summary>
          <ul>{#each cur.quotes as q, i (i)}<li>“{q}”</li>{/each}</ul>
        </details>
      {/if}
    {/each}
    <div class="fill">
      <Button kind="secondary" busy={filling} busyLabel="원문에서 채우는 중… (수십 초)" disabled={busy !== null} onclick={() => void fillContent()}>사진 글자로 빈 내용 채우기</Button>
      <span class="opt">{scanned ? "사진 글자를 방금 읽었습니다 — 채울 수 있습니다 · " : ""}사진 글자는 아래 쿠팡 등록 정보 4번 [사진 글자 읽기]가 옮겨 적습니다 · 원문에 없는 내용은 쓰지 않습니다</span>
    </div>
    {#if fillMsg}
      <p class="msg" class:bad={fillMsg.bad} role="status">{fillMsg.text}</p>
      {#if fillMsg.rejected.length}
        <details class="quotes">
          <summary>버린 줄 {fillMsg.rejected.length}개 <span class="opt">원문에 근거가 없거나 광고 규칙에 걸림</span></summary>
          <ul>{#each fillMsg.rejected as r, i (i)}<li>{r}</li>{/each}</ul>
        </details>
      {/if}
    {/if}
  </WingSection>



  {@render saveBar(o)}
{/snippet}

{#snippet saveBar(o: DraftOk)}
  <div class="save">
    <Button kind="secondary" disabled={!diff || saving || tagIssues.length > 0} busy={saving} busyLabel="저장 중…" onclick={() => void save()}>상세설명·사진·검색어 저장</Button>
    {#if diff}
      <Button kind="quiet" onclick={() => { form = formFrom(o.edit); contentForm = contentFormFrom(o.edit.content); tagsText = o.edit.searchTags.join(", "); }}>되돌리기</Button>
      <span class="fine">저장 전 · 미리보기에는 반영 중</span>
    {/if}
  </div>
  {#if liveFail}<p class="msg bad">{liveFail}</p>{/if}
  {#if saveMsg}<p class="msg" class:bad={saveMsg.bad} role="status">{saveMsg.text}</p>{/if}
{/snippet}

{#snippet tagsSection(o: DraftOk)}
  <WingSection n={7} id="w-tags" title="검색어" hint="쿠팡 검색어 — 쉼표로 나눔 · 한 개 20자 · 20개까지 · 상세페이지 본문에는 싣지 않습니다" todo={tagIssues.map((t) => `규칙에 안 맞음: ${t}`)} check={o.edit.searchTags.length ? [] : ["검색어가 없습니다"]}>
    <label class="f">
      <span>검색어 <span class="opt">{o.edit.searchTags.length}개 저장됨</span></span>
      <textarea rows="2" bind:value={tagsText}></textarea>
    </label>
  </WingSection>
  {@render saveBar(o)}
{/snippet}



{#if !data.res.ok}
  {#if "status" in data.res && data.res.status === 404}
    <EmptyState kind="needs-setup" title="초안을 찾지 못했습니다" body={data.res.reason} href={resolve("/review")} linkLabel="목록으로" />
  {:else}
    <EmptyState kind="fetch-failed" title="초안을 읽지 못했습니다" reason={data.res.reason} onretry={() => void invalidate("app:draft")} />
  {/if}
{:else if ok && d}
  <div class="s8">
    <div class="nav">
      <Button kind="quiet" icon="chevron-left" href={listHref}>{statusLabel(d.status)} 목록</Button>
      <span class="pos num">{ok.neighbors.index >= 0 ? `${ok.neighbors.index + 1} / ${ok.neighbors.total}` : ""}</span>
      <Button kind="quiet" icon="chevron-left" disabled={!ok.neighbors.prev} href={ok.neighbors.prev ? draftHref(ok.neighbors.prev) : undefined} title="이전 초안 (K)">이전</Button>
      <Button kind="quiet" iconEnd="chevron-right" disabled={!ok.neighbors.next} href={ok.neighbors.next ? draftHref(ok.neighbors.next) : undefined} title="다음 초안 (J)">다음</Button>
    </div>

    <div class="grid">
      <section class="col" aria-label="검수">
        <header class="head">
          <p class="meta"><span class="st st-{d.status}">{statusLabel(d.status)}</span>{#if d.sourcingMode && d.sourcingMode !== "domestic"} <span class="st">{SOURCING_MODE_LABEL[d.sourcingMode]}</span>{/if} {d.keyword} · {d.supplySource} {d.supplyNo} · 만든 때 {formatAsOf(d.createdAt).text}</p>
          <h2 class="title">{d.title}</h2>
          {#if saleUnknown}
            <p class="money"><span class="lbl">마진</span><span class="key">판매가 미상</span></p>
            <p class="money-sub">매입 <b class="num">{won(d.supplyCost)}</b> → 판매가 미상 <span class="range">— 초안 가격 {won(d.price.mid)}는 판매가 근거가 아닌 임시값입니다</span></p>
          {:else}
            <p class="money"><span class="lbl">마진</span><span class="key num">{pct(d.marginRate)}</span></p>
            <p class="money-sub">매입 <b class="num">{won(d.supplyCost)}</b> → 판매 <b class="num">{won(d.price.mid)}</b>
              <span class="range num">({won(d.price.low)}~{won(d.price.high)} · 하한 {won(d.price.floor)})</span></p>
          {/if}
          <p class="basis">가격 근거 <b>{BASIS_LABEL[d.priceBasis]}</b></p>
          {#if sale?.badge}<p class="judge {sale.tone}"><VerdictBadge verdict={sale.badge} /><span>{sale.text}</span></p>{/if}
          <p class="basis">
            {d.sale.basisLabel} ·
            {#if d.sale.costUnit !== null}{d.supplySource === "도매매" ? "도매매 위탁" : d.supplySource === "도매꾹" ? "도매꾹 사입" : `${d.supplySource} ${d.sourcingMode === "overseas_proxy" ? "구매대행" : "사입"}`} {d.sourcingMode === "overseas_proxy" ? "주문 1건 원가" : "공급가(1개)"} <span class="num">{won(d.sale.costUnit)}</span> + 셀러 부담 배송 <span class="num">{won(d.sale.shipBorne)}</span> = 실질원가 <span class="num">{won(d.sale.realCost)}</span>{:else}실질원가 <span class="num">{won(d.sale.realCost)}</span>(옛 초안 — 원가 분해 없음){/if}
          </p>
          {#if ok.handled}<p class="handled">마지막 처리 {ok.handled.action} · <b>{ok.handled.name}</b> · {formatAsOf(ok.handled.at).text}</p>{/if}
        </header>

        <div class="actions" role="group" aria-label="판정">
          {#if reviewable}
            <Button kind="primary" icon="check" busy={busy === "approve"} busyLabel="승인 중…" disabled={busy !== null} onclick={() => void decide("approve")}>{diff ? "편집 저장 후 승인" : "승인"}</Button>
          {/if}
          {#if d.status !== "dropped" && d.status !== "listed" && d.status !== "trashed"}
            <Button
              kind="secondary"
              disabled={busy !== null}
              aria-expanded={rejecting}
              onclick={() => {
                rejecting = !rejecting;
                if (rejecting) queueMicrotask(() => rejectInput?.focus());
              }}>반려</Button>
          {/if}
          {#if d.status === "dropped"}
            <Button kind="secondary" busy={busy === "reopen"} busyLabel="여는 중…" disabled={busy !== null} onclick={() => void decide("reopen")}>다시 열기</Button>
          {/if}
          {#if reviewable && (d.sourcingMode ?? "domestic") === "domestic"}
            <Button kind="quiet" busy={busy === "rebuild"} busyLabel="다시 읽는 중… 수 분" disabled={busy !== null} onclick={() => void rebuild()} title="사진·사양 판독·문장·AI 재검증을 다시 만듭니다(가격·근거는 그대로)">사진·사양 다시 읽기</Button>
          {/if}
          {#if d.status === "trashed"}
            <Button kind="secondary" busy={busy === "restore"} disabled={busy !== null} onclick={() => void moveTrash(true).then((reason) => { if (reason) actMsg = { bad: true, text: reason }; })}>초안 복원</Button>
          {:else if d.status !== "listed"}
            <InlineConfirm kind="secondary" label="초안 삭제" confirmLabel="휴지통으로 이동" busyLabel="옮기는 중…" disabled={busy !== null} message="초안과 근거를 휴지통에 보관합니다. 복원할 수 있으며, 복원 뒤에는 다시 승인해야 합니다." onconfirm={() => moveTrash()} />
          {/if}
        </div>
        {#if rejecting}
          <form
            class="reject"
            onsubmit={(e) => {
              e.preventDefault();
              void decide("reject", rejectNote);
            }}
            {@attach onEscape(() => (rejecting = false))}
          >
            <label for="reject-note">반려 사유 <span class="opt">(비워도 됩니다 · 500자)</span></label>
            <input id="reject-note" bind:this={rejectInput} bind:value={rejectNote} maxlength="500" placeholder="예: 모델명 불일치 · 시세보다 비쌈" />
            <div class="reject-actions">
              <Button kind="primary" type="submit" busy={busy === "reject"} busyLabel="반려 중…">반려 확정</Button>
              <Button kind="quiet" onclick={() => (rejecting = false)}>취소</Button>
            </div>
          </form>
        {/if}
        {#if actMsg}<p class="msg" class:bad={actMsg.bad} role="status">{actMsg.text}</p>{/if}
        <!-- 해외 초안(CP-28) — 방식·매입처·국내 동일상품·원가 분해·법무 경로(읽기 전용, 초안에 굳힌 값) -->
        {#if d.overseas}<OverseasDraftPanel o={d.overseas} keyword={d.keyword} />{/if}
        {#if editable}
          <!-- 쿠팡 Wing 등록 칸 순서(1 기본정보 · 2 카테고리 · 3 옵션 · 4 이미지 · 5 상세설명 · 6 고시 · 7 검색어 · 8 배송·반품 · 9 인증·구비서류) -->
          {#key d.id}
            <RegisterPanel
              draftId={d.id}
              canSubmit={d.status === "approved"}
              saved={ok.edit.registration}
              disabled={diff !== null}
              extraMissing={contentMissing(ok.edit.content)}
              blockingMissing={previewBlocking(preview)}
              onscan={() => (scanned = true)}
              onpreview={(value, pending, reason) => { registrationPreview = value; registrationPending = pending; registrationError = reason; }}
              onregistered={async (summary) => {
                actMsg = { bad: false, text: summary };
                await invalidate("app:draft");
              }}
            >
              {#snippet middle()}{@render middleSections(ok)}{/snippet}
              {#snippet after()}{@render tagsSection(ok)}{/snippet}
            </RegisterPanel>
          {/key}
        {/if}

        <section class="block" aria-labelledby="agent-title">
          <h3 id="agent-title">외부 에이전트 검수 <span class="sub">조언 · 승인·판매가·등록은 바꾸지 않음</span></h3>
          {#if (ok.agentReviews ?? []).length === 0}
            <p class="fine">외부 검수 기록이 없습니다.</p>
          {:else}
            {#each ok.agentReviews ?? [] as rev (rev.id)}
              <article class="agent">
                <p class="agent-head">
                  <span class="verdict verdict-{rev.verdict}">{AGENT_VERDICT_LABEL[rev.verdict]}</span>
                  <b>{rev.reviewer}</b>
                  <time datetime={rev.createdAt}>{formatAsOf(rev.createdAt).text}</time>
                </p>
                <p class="agent-notes">{rev.notes}</p>
                {#if rev.suggestedPrice !== null}
                  <p class="fine">제안 판매가 {won(rev.suggestedPrice)} · 지금 초안 {won(d.price.mid)} — 판매가에 반영하지 않았습니다{rev.priceRationale ? ` · ${rev.priceRationale}` : ""}</p>
                {:else if rev.priceRationale}
                  <p class="fine">판매가 제안 없음 · {rev.priceRationale}</p>
                {/if}
                {#if rev.margin}
                  <p class="fine">마진 재계산 · {rev.margin.summary}{rev.margin.supplyCost !== null ? ` · 매입 ${won(rev.margin.supplyCost)}` : ""}{rev.margin.salePrice !== null ? ` · 판매 ${won(rev.margin.salePrice)}` : ""}{rev.margin.marginRate !== null ? ` · 마진 ${pct(rev.margin.marginRate)}` : ""}</p>
                {/if}
                {#if rev.blockers.length}
                  <ul class="lines">
                    {#each rev.blockers as blocker, i (i)}
                      <li class="lv-block"><span class="lv">막힘</span><span>{blocker}</span></li>
                    {/each}
                  </ul>
                {/if}
                {#if rev.evidence.length}
                  <ul class="ev">
                    {#each rev.evidence as ev, i (`${rev.id}-${i}`)}
                      <li>
                        <a href={ev.url} target="_blank" rel="noopener noreferrer">{ev.url}</a>{ev.price !== null ? ` · 관측 ${won(ev.price)}` : ""}{ev.note ? ` · ${ev.note}` : ""}
                      </li>
                    {/each}
                  </ul>
                {/if}
              </article>
            {/each}
          {/if}
        </section>

        <section class="block" aria-labelledby="ai-title">
          <h3 id="ai-title">AI 재검증</h3>
          {#if d.review.filter((l) => l.level !== "decision").length === 0}
            <p class="fine">재검증 기록이 없습니다{d.status === "draft" ? " — 아직 AI 재검증 전입니다" : ""}</p>
          {:else}
            <ul class="lines">
              {#each d.review.filter((l) => l.level !== "decision") as l, i (i)}
                <li class="lv-{l.level}"><span class="lv">{LEVEL_LABEL[l.level]}</span><span>{l.text}</span></li>
              {/each}
            </ul>
          {/if}
        </section>

        <details class="fold block disclosure">
          <summary><Icon name="chevron-right" size={16} />소싱·가격 근거 <span class="sub">{formatAsOf(d.evidence.collectedAt).text}</span></summary>
          <ul class="ev">
            {#each evidenceLines(d.evidence) as line (line)}<li>{line}</li>{/each}
          </ul>
          <p class="links">
            <a href={d.supplyUrl} target="_blank" rel="noopener noreferrer">매입 원문 열기</a>
          </p>
          <!-- 시장 근거 패널(읽기 전용) — 판매처 링크는 광고·중계 주소를 거른 것, 표본은 저장된 전부(SKU 상세·등록 화면과 같은 컴포넌트) -->
          <MarketEvidence
            evidence={d.marketEvidence}
            rematchHref={d.supplySource === "도매꾹" || d.supplySource === "도매매"
              ? `${resolve("/")}${skuSpaPath({ origin: d.supplySource === "도매꾹" ? "dome" : "supply", no: d.supplyNo }, d.keyword).slice(1)}`
              : null}
          />
        </details>

        {#if !editable && d.searchTags.length > 0}
          <details class="fold block disclosure">
            <summary><Icon name="chevron-right" size={16} />검색어 <span class="sub">{d.searchTags.length}개 · 쿠팡 검색어로 보냄</span></summary>
            <p class="tags">{d.searchTags.join(" · ")}</p>
          </details>
        {/if}

        {#if ok.history.length > 0}
          <details class="fold block disclosure">
            <summary><Icon name="chevron-right" size={16} />처리 기록 <span class="sub">{ok.history.length}건</span></summary>
            <ul class="hist">
              {#each ok.history as h, i (i)}
                <li><time datetime={h.at}>{formatAsOf(h.at).text}</time> <b>{h.name}</b> {h.action}{h.detail ? ` — ${h.detail}` : ""}</li>
              {/each}
            </ul>
          </details>
        {/if}
      </section>

      <section class="pv" aria-label="상세페이지 미리보기">
        <div class="pv-head">
          <h3>미리보기 <span class="sub">{diff ? "저장 전 편집 반영" : registrationPending ? "등록 입력 반영 중…" : registrationPreview ? "현재 등록 입력 반영 · 최종 전송 전 동일성 확인" : "저장한 초안"}</span></h3>
        </div>
        {#if registrationError}<p class="msg bad">등록 미리보기를 만들지 못했습니다 — {registrationError}</p>{/if}
        {#if preview}
          {#if preview.missing.length > 0}
            <ul class="missing" role="status">
              {#each preview.missing as m (m)}<li><Icon name="alert" size={16} />{m}</li>{/each}
            </ul>
          {/if}
          <iframe title="{d.title} 상세페이지 미리보기" sandbox="allow-popups" srcdoc={srcdoc(preview.html)}></iframe>
        {/if}
      </section>
    </div>
  </div>
{/if}

<style>
  .s8 {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .nav {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: -8px;
  }
  .pos {
    margin-left: auto;
    color: var(--ink-3);
    font-size: 13px;
  }
  .grid {
    display: grid;
    /* 쿠팡 Wing 처럼 칸을 채우는 쪽이 넓고, 미리보기는 오른쪽에 붙어 따라온다(디자인 시안 docs/design-lab/editor — 가운데 편집 · 오른쪽 미리보기) */
    grid-template-columns: minmax(0, 1fr) minmax(360px, 480px);
    grid-template-areas: "col pv";
    gap: var(--sp-3);
    align-items: start;
  }
  .col {
    grid-area: col;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-width: 0;
  }
  .pv {
    grid-area: pv;
    position: sticky;
    top: calc(var(--head-h, var(--topbar-h)) + var(--sp-2));
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
  iframe {
    width: 100%;
    max-width: 860px;
    height: calc(100dvh - var(--head-h, var(--topbar-h)) - 120px);
    min-height: 420px;
    border: var(--line-strong);
    border-radius: var(--radius-md);
    background: #fff;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .meta,
  .basis,
  .handled {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .st {
    display: inline-block;
    margin-right: 4px;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    border: var(--line-strong);
    color: var(--ink);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st-approved {
    border-color: transparent;
    background: var(--ok-tint);
    color: var(--ok);
  }
  .st-dropped {
    border-color: transparent;
    background: var(--danger-tint);
    color: var(--danger);
  }
  .title {
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
    font-weight: 700;
  }
  /* 판정 줄 — 배지 + 사유(SKU 화면과 같은 판정) */
  .judge {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    margin: 4px 0 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .judge.bad {
    color: var(--danger);
  }
  .judge.warn {
    color: var(--warn);
  }
  .money {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px var(--sp-1);
    margin: 4px 0 0;
  }
  /* 역할 "핵심 숫자": 화면당 1곳 — 마진율 */
  .key {
    color: var(--ink);
    font-size: 22px;
    font-weight: 700;
  }
  .lbl {
    color: var(--ink-2);
    font-size: 13px;
  }
  .money-sub {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .range {
    color: var(--ink-3);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .reject {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border-radius: var(--radius-md);
    box-shadow: inset 0 0 0 1px var(--rule-strong);
  }
  .reject label {
    font-size: 13px;
    font-weight: 600;
  }
  .reject input,
  .f textarea {
    width: 100%;
    min-height: var(--control-h);
    padding: 6px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
  }
  .reject input:focus-visible,
  .f textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .reject-actions,
  .save {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .opt,
  .sub,
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .fine {
    margin: 0;
  }
  .agent {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .agent-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 8px;
    margin: 0;
    font-size: 13px;
  }
  .agent-notes {
    margin: 0;
    white-space: pre-wrap;
    font-size: 13px;
  }
  .verdict {
    font-weight: 700;
  }
  .verdict-recommend_approve {
    color: var(--ok);
  }
  .verdict-recommend_reject {
    color: var(--danger);
  }
  .verdict-needs_fix {
    color: var(--warn);
  }
  .msg {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .msg.bad {
    color: var(--danger);
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-2);
    border-top: var(--line);
  }
  h3 {
    margin: 0;
    font-size: 16px;
    line-height: var(--lh-section);
    font-weight: 600;
  }
  .lines,
  .ev,
  .hist,
  .missing,
  .pool {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .lines li {
    display: grid;
    grid-template-columns: 72px minmax(0, 1fr);
    gap: var(--sp-1);
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .lines li + li {
    margin-top: 4px;
  }
  .lv {
    font-weight: 700;
  }
  .lv-block {
    background: var(--danger-tint);
  }
  .lv-block .lv {
    color: var(--danger);
  }
  .lv-warn {
    background: var(--warn-tint);
  }
  .lv-warn .lv {
    color: var(--warn);
  }
  .lv-note .lv,
  .lv-unknown .lv,
  .lv-text .lv {
    color: var(--ink-3);
  }
  .lv-price .lv {
    color: var(--ink);
  }
  .ev li,
  .hist li {
    padding: 4px 0;
    border-top: var(--line);
    font-size: 13px;
  }
  .ev li:first-child,
  .hist li:first-child {
    border-top: 0;
  }
  .links {
    margin: 0;
    font-size: 13px;
  }
  .fold summary {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    min-height: 36px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    font-size: 13px;
    font-weight: 600;
    list-style: none;
    cursor: pointer;
  }
  .fold summary::-webkit-details-marker {
    display: none;
  }
  .fold summary:hover {
    background: var(--hover);
    font-weight: 700;
  }
  .fold summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .fold[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 600;
  }
  .f textarea {
    resize: vertical;
    font-weight: 400;
    line-height: 1.5;
  }
  .fill {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
  }
  .quotes {
    margin: -2px 0 0;
    font-size: var(--fs-aux);
    color: var(--ink-3);
  }
  .quotes summary {
    min-height: 28px;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }
  .quotes summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .quotes ul {
    margin: 0;
    padding-left: 18px;
    color: var(--ink-2);
  }
  .pool {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .pool li {
    position: relative;
  }
  .pic {
    position: relative;
    display: block;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    cursor: pointer;
    opacity: 0.45;
    transition: opacity var(--dur-fast) var(--ease-out-quart);
  }
  .pic img {
    display: block;
    width: 72px;
    height: 72px;
    border-radius: var(--radius-sm);
    object-fit: cover;
  }
  .pic:hover {
    opacity: 0.8;
  }
  /* 역할 "선택": 고른 사진 = 검정 2px 테두리 */
  .picked .pic {
    opacity: 1;
    box-shadow: 0 0 0 2px var(--select-line);
  }
  .pic:focus-visible,
  .hero:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .order {
    position: absolute;
    top: 2px;
    left: 2px;
    min-width: 18px;
    padding: 0 4px;
    border-radius: var(--radius-sm);
    background: var(--ink);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
    text-align: center;
  }
  .hero {
    position: absolute;
    right: 2px;
    bottom: 2px;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: rgb(255 255 255 / 0.9);
    color: var(--ink-3);
    font-size: 13px;
    line-height: 22px;
    cursor: pointer;
  }
  .hero.on {
    background: var(--ink);
    color: #fff;
  }
  .tags {
    margin: 0;
    font-size: 13px;
    color: var(--ink-2);
  }
  .hist time {
    color: var(--ink-3);
  }
  .missing li {
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .missing li + li {
    margin-top: 4px;
  }
  @media (max-width: 1099.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas: "col" "pv";
    }
    .pv {
      position: static;
    }
    iframe {
      height: 70dvh;
    }
  }
  @media (max-width: 767.98px) {
    /* 폰: 판정 버튼은 화면 아래에 붙인다(C-14) */
    .s8 {
      padding-bottom: 72px;
    }
    .actions {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: var(--z-sticky);
      padding: 8px 16px calc(8px + env(safe-area-inset-bottom));
      background: var(--canvas);
      border-top: var(--line);
    }
  }
  @media (max-width: 479.98px) {
    .nav {
      display: grid;
      grid-template-columns: 1fr auto auto;
    }
    .nav > :global(a:first-child) {
      grid-column: 1 / -1;
      justify-self: start;
    }
    .pos {
      margin-left: 8px;
      white-space: nowrap;
    }
  }
</style>
