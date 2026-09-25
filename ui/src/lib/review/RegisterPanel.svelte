<script lang="ts">
  import type { CallFail } from "../api/client";
  import type { RegisterMarginRes, RegisterPrepareRes, RegisterRes } from "../api/contract/drafts";
  import { prepareRegister, registerDraft, registerMargin } from "../api/drafts";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import { costWarning, saleJudgeView } from "../sourcing/format";
  import { NOT_REQUIRED, canRegister, formFromPrepare, normalizeAttr, registerGate, unitsPerSale, type RegisterForm } from "./register";
  import { pct, won } from "./labels";

  /**
   * S8 등록 단계(승인된 초안만) — [등록 정보 불러오기](#33, 외부 조회) → 카테고리·필수옵션·고시·인증·원산지·판매가 → 게이트 → [쿠팡에 등록](#35).
   * 🔴 쿠팡 쓰기는 인라인 2단 확인. 서버(옛 create 라우트)가 게이트를 다시 본다 — 여기 통과는 보장이 아니다.
   * 등록되면 onregistered 로 화면이 초안을 다시 읽는다(등록됨).
   * 판정(prepare.sale — 지금 도매꾹 원가로 다시 낸 judgeSale)은 판매가 칸 아래에 보인다. 비추천·판단 보류는 막지 않고 경고로(대표님 2026-09-24).
   * 서버 판정은 초안 권장가 기준이다 — 입력한 판매가가 최소마진가·공급사 최소 재판매가 아래면 입력가로 다시 판정한다(format.ts saleJudgeView).
   * 원가 미확인(costPrice 0 + costNote)이면 마진 숫자 대신 "원가 확인 안 됨 — 마진 계산 불가" 를 보인다(0원 원가로 부풀린 마진을 보이지 않는다).
   */
  let { draftId, onregistered }: { draftId: string; onregistered: (summary: string) => Promise<void> } = $props();

  let prep = $state<RegisterPrepareRes | CallFail | null>(null);
  let loading = $state(false);
  let form = $state<RegisterForm | null>(null);
  let result = $state<RegisterRes | CallFail | null>(null);
  let showPayload = $state(false);

  const p = $derived(prep?.ok ? prep.prepare : null);
  const gate = $derived(p && form ? registerGate(p, form) : []);
  const ready = $derived(gate.length > 0 && canRegister(gate));
  /** 판매 한 건에 보내는 개수(구매옵션 수량) — 원가 = 단가 × 이 개수 + 배송비 */
  const qty = $derived(p && form ? unitsPerSale(p, form) : null);

  /**
   * 입력 판매가·수량 기준 원가·최소마진가·마진 — 서버 lib/margin.ts 식 하나(POST /api/v2/register/margin, 계산만).
   * 수량이 1이 아니면 서버 판정(1개 원가 기준)의 최소마진가가 틀리므로 이 값으로 다시 판정한다.
   */
  let live = $state<RegisterMarginRes | CallFail | null>(null);
  $effect(() => {
    const unitCost = p?.source.costPrice ?? 0;
    const n = qty;
    const price = form?.sellPrice ?? 0;
    if (!p || !(unitCost > 0) || n === null || !(price > 0)) {
      live = null;
      return;
    }
    const ctrl = new AbortController();
    const req = { unitCost, qty: n, shippingFee: p.source.shippingFee, shippingBearer: p.source.shippingBearer, minMarginRate: p.sale.minMarginRate, sellPrice: price };
    const timer = setTimeout(() => {
      void registerMargin(req, ctrl.signal).then((res) => {
        if (!ctrl.signal.aborted) live = res;
      });
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  });
  const liveOk = $derived(live?.ok ? live : null);
  // 지금 입력한 판매가·수량으로 다시 본다(문턱 아래면 입력가 기준 비추천) — 판매가·수량을 고치면 배지·사유·경고가 따라 바뀐다
  const sale = $derived(
    p && form
      ? saleJudgeView({ ...p.sale, minMarginPrice: liveOk ? liveOk.minMarginPrice : p.sale.minMarginPrice }, false, form.sellPrice > 0 ? form.sellPrice : null)
      : null,
  );
  /** 원가를 셀 시장 — 초안 매입처(도매매=위탁·도매꾹=사입) */
  const marketWord = $derived(p ? (p.market === "supply" ? "도매매 위탁" : "도매꾹 사입") : "");
  const FIELD_WORD: Record<string, string> = { attributes: "구매옵션", sellPrice: "판매가", legal: "법무", modelNo: "모델명", madeIn: "원산지", kcCert: "인증", certificationType: "인증 유형", inventory: "재고", images: "이미지 사용권", draftStatus: "초안 상태" };
  // 원가 미확인이면 판정 사유(sale.reason)가 곧 costNote 라 경고 줄에는 다시 싣지 않는다
  const costWarn = $derived(p ? costWarning(p.source.costPrice > 0) : null);

  async function load(category: string | null) {
    loading = true;
    result = null;
    prep = await prepareRegister(draftId, category);
    loading = false;
    if (prep.ok) {
      const keep = form;
      form = formFromPrepare(prep.prepare);
      // 다시 불러와도 사람이 채운 값은 지킨다(카테고리 바꿔 재수집할 때)
      if (keep) form = { ...form, sellPrice: keep.sellPrice, spec: { ...form.spec, ...keep.spec }, requestApproval: keep.requestApproval };
    }
  }

  async function register(): Promise<string | null> {
    if (!p || !form) return "등록 정보가 없습니다";
    const f = form;
    result = await registerDraft({
      draftId,
      categoryCode: Number(f.category),
      sellPrice: f.sellPrice,
      spec: f.spec,
      // 규격대로 맞춘 값("5" → "5개")을 보낸다 — 서버(create)도 같은 규칙으로 다시 맞추고 못 맞추면 칸·이유를 돌려준다
      attributes: (p.meta?.mandatoryAttributes ?? []).map((a) => {
        const n = normalizeAttr(f.attrs[a.name] ?? "", a);
        return { attributeTypeName: a.name, attributeValueName: n.ok ? n.value : (f.attrs[a.name] ?? "") };
      }),
      certificationType: f.certType,
      noticeGroup: f.noticeGroup,
      requestApproval: f.requestApproval,
    });
    if (!result.ok) return result.reason;
    if (!result.created) return `등록되지 않았습니다 — ${result.reason}`;
    const warns = [result.listingWarning, result.costWarning, ...result.notes, result.logReason && `기록 실패 — ${result.logReason}`].filter(Boolean);
    await onregistered(
      `쿠팡 등록됨 · 상품ID ${result.sellerProductId ?? "미확인"} · ${result.requested ? "승인요청까지 — 승인되면 판매 노출" : "임시저장"}${warns.length ? ` · ${warns.join(" · ")}` : ""}`,
    );
    return null;
  }
</script>

<section class="reg" aria-labelledby="reg-title">
  <h3 id="reg-title">쿠팡 등록 <span class="sub">승인된 초안 · 검수본이 그대로 올라갑니다</span></h3>

  {#if !p}
    <p class="fine">도매 재고·이미지 사용권과 쿠팡 카테고리·고시·필수옵션을 불러옵니다(외부 조회 · 쓰기 없음).</p>
    <div class="row">
      <Button kind="primary" busy={loading} busyLabel="불러오는 중…" onclick={() => void load(null)}>등록 정보 불러오기</Button>
    </div>
    {#if prep && !prep.ok}<p class="bad" role="alert">등록 정보를 불러오지 못했습니다 — {prep.reason}</p>{/if}
  {:else if form}
    {@const f = form}
    <div class="grid">
      <label class="f wide">
        <span>카테고리 코드 {#if p.predictedCategory}<span class="opt">추천: {p.predictedCategory.name} ({p.predictedCategory.id})</span>{/if}</span>
        <span class="inline">
          <input inputmode="numeric" bind:value={f.category} />
          <Button kind="secondary" busy={loading} busyLabel="불러오는 중…" disabled={f.category.trim() === (p.categoryCode ?? "")} onclick={() => void load(f.category.trim())}>이 카테고리로 다시 불러오기</Button>
        </span>
      </label>
      <label class="f">
        <span>판매가(원) <span class="opt">초안 권장 {won(p.sellPrice)}</span></span>
        <input type="number" min="1" step="10" bind:value={f.sellPrice} />
      </label>
      <label class="f">
        <span>상품정보고시</span>
        <select bind:value={f.noticeGroup}>
          {#each p.meta?.noticeGroups ?? [] as g (g)}<option value={g}>{g}</option>{/each}
        </select>
      </label>
      <label class="f">
        <span>모델명 <span class="opt">필수</span></span>
        <input bind:value={f.spec.modelNo} maxlength="100" />
      </label>
      <label class="f">
        <span>원산지 <span class="opt">필수</span></span>
        <input bind:value={f.spec.madeIn} maxlength="100" />
      </label>
      <label class="f">
        <span>인증 유형</span>
        <select bind:value={f.certType}>
          <option value={NOT_REQUIRED}>인증대상 아님</option>
          {#each p.meta?.certifications ?? [] as c (c.value)}<option value={c.value}>{c.label}</option>{/each}
        </select>
      </label>
      <label class="f">
        <span>KC 인증번호</span>
        <input bind:value={f.spec.kcCert} maxlength="100" />
      </label>
      {#each p.meta?.mandatoryAttributes.filter((a) => a.name !== "모델명/품번") ?? [] as a (a.name)}
        <label class="f">
          <span>{a.name} <span class="opt">필수 구매옵션{a.hint ? ` · ${a.hint}` : ""}</span></span>
          <input bind:value={f.attrs[a.name]} maxlength="100" />
        </label>
      {/each}
    </div>
    {#if sale?.badge}
      <div class="judge">
        <p class="jline {sale.tone}"><VerdictBadge verdict={sale.badge} /><span>{sale.text}</span></p>
        {#if sale.repriced}
          <p class="fine">입력 판매가 기준으로 다시 판정했습니다 · 서버 판정(초안 권장가 {won(p.sellPrice)} 기준) {p.sale.judgement} — {p.sale.reason}</p>
        {:else}
          <p class="fine">서버 판정 — 초안 권장가 {won(p.sellPrice)} 기준{f.sellPrice > 0 && f.sellPrice !== p.sellPrice ? ` · 입력 판매가 ${won(f.sellPrice)}는 최소마진가·최소 재판매가 아래가 아니라 판정을 그대로 둡니다` : ""}</p>
        {/if}
        <!-- 최소 재판매가 미만은 게이트가 막는다(아래 판매가 줄) — 그때는 "막지 않습니다" 를 붙이지 않는다 -->
        <p class="fine">{p.sale.basisLabel}{sale.badge !== "추천" && gate.find((g) => g.id === "sellPrice")?.ok !== false ? " · 등록은 막지 않습니다 — 판매가를 확인하십시오" : ""}</p>
      </div>
    {/if}
    {#if costWarn}
      <p class="warnline" role="note"><Icon name="alert" size={16} />{costWarn}</p>
    {:else}
      <!-- 원가 산식 — 어느 시장의 어느 값으로 원가를 셌는지(대표님 2026-09-25: 도매매 위탁인데 도매꾹 사입 1,200원·최소 5개로 알았다) -->
      <p class="fine cost">
        원가 산식 · {marketWord} 공급가 {won(p.source.costPrice)} × 수량 {qty ?? "?"}개 + 배송비 {won(p.source.shippingBearer === "P" ? p.source.shippingFee : 0)}({p.source.shippingBearer === "P" ? "판매자 부담 · 한 건에 한 번" : "구매자 부담"})
        = 판매 1건 원가 {qty !== null ? won(p.source.costPrice * qty + (p.source.shippingBearer === "P" ? p.source.shippingFee : 0)) : "—"}
      </p>
      <p class="fine">
        {p.source.costNote ?? ""}{p.market === "supply" && p.source.priceDome > 0 ? ` · 참고: 도매꾹 사입은 ${won(p.source.priceDome)}${p.source.domeMoq ? ` · 최소 ${p.source.domeMoq}개` : ""} — 이 초안은 위탁(도매매)이라 쓰지 않습니다` : ""}{p.market === "dome" && p.source.priceSupply > 0 ? ` · 참고: 도매매 위탁은 ${won(p.source.priceSupply)}` : ""}
      </p>
      {#if qty === null}
        <p class="warnline" role="note"><Icon name="alert" size={16} />수량을 개수(예: 1개)로 넣어야 원가(공급가 × 수량)를 셀 수 있습니다 — 박스·세트는 몇 개인지 "N개"로</p>
      {:else if liveOk}
        <p class="fine">입력 판매가 {won(form.sellPrice)} · 수량 {qty}개 기준 마진 {won(liveOk.margin)} · {pct(liveOk.marginRate)} · 손익분기 {won(liveOk.breakEvenPrice)}{liveOk.minMarginPrice !== null ? ` · 최소마진가 ${won(liveOk.minMarginPrice)}` : ""}</p>
      {:else if live && !live.ok}
        <p class="bad" role="alert">마진을 다시 계산하지 못했습니다 — {live.reason}</p>
      {:else if p.margin}
        <p class="fine">초안 권장가 기준 마진 {won(p.margin.margin)} · {pct(p.margin.marginRate)} · 손익분기 {won(p.margin.breakEvenPrice)}(1개 기준 · 다시 계산 중)</p>
      {/if}
      {#if qty !== null && qty > 1}
        <p class="warnline" role="note"><Icon name="alert" size={16} />수량 {qty}개 묶음 — 한 주문에 {qty}개를 보냅니다. 시장 판매가 근거는 1개 기준이라 묶음 판매가는 직접 확인하십시오</p>
      {/if}
    {/if}

    <ul class="gate" aria-label="등록 게이트">
      {#each gate as g (g.id)}
        <li class:no={!g.ok} class:warn={g.ok && g.warn}>
          <span class="mark">{g.ok ? (g.warn ? "확인" : "통과") : "막힘"}</span>
          <b>{g.label}</b>
          <span class="why">{g.why}</span>
        </li>
      {/each}
    </ul>
    {#if result?.ok && !result.created}
      <!-- 🔴 거절 사유는 등록 버튼 바로 위에 원문 그대로 — 다른 경고에 가려 엉뚱한 칸을 고치지 않게(2026-09-25: 구매옵션 단위 거절이 모델명 경고에 가렸다) -->
      <div class="rejected" role="alert">
        <p><b>등록되지 않았습니다</b>{result.field ? ` · 막힌 칸: ${FIELD_WORD[result.field] ?? result.field}` : ""}</p>
        <p>{result.reason}</p>
        {#if result.missing.length}<p>비었음: {result.missing.join(", ")}</p>{/if}
        {#if result.payload}
          <Button kind="quiet" onclick={() => (showPayload = !showPayload)}>{showPayload ? "보낸 본문 접기" : "보낸 본문 보기"}</Button>
          {#if showPayload}<pre>{JSON.stringify(result.payload, null, 2)}</pre>{/if}
        {/if}
      </div>
    {/if}
    {#if p.blockers.length > 0}
      <ul class="blockers" aria-label="불러올 때 서버가 본 등록 불가 사유">
        {#each p.blockers as b (b)}<li><Icon name="alert" size={16} />{b}</li>{/each}
      </ul>
    {/if}

    <fieldset class="mode">
      <legend>보내는 방식</legend>
      <label><input type="radio" name="mode" checked={!f.requestApproval} onchange={() => (f.requestApproval = false)} /> 임시저장 <span class="opt">쿠팡 Wing 에서 확인 뒤 승인요청</span></label>
      <label><input type="radio" name="mode" checked={f.requestApproval} onchange={() => (f.requestApproval = true)} /> 승인요청까지 <span class="opt">승인되면 바로 판매 노출</span></label>
    </fieldset>

    <InlineConfirm
      kind="primary"
      label="쿠팡에 등록"
      confirmLabel="등록 확정"
      busyLabel="쿠팡에 보내는 중…"
      disabled={!ready}
      message={`${f.requestApproval ? "승인요청까지 보냅니다 — 승인되면 실제 판매에 노출됩니다" : "임시저장으로 보냅니다"}. 판매가 ${won(f.sellPrice)} · 되돌리려면 쿠팡 Wing 에서 삭제해야 합니다.`}
      onconfirm={register}
    />
    {#if !ready}<p class="fine">막힌 항목({gate.filter((g) => !g.ok).map((g) => g.label).join(", ")})을 고치면 등록할 수 있습니다</p>{/if}
  {/if}
</section>

<style>
  .reg {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    padding-top: var(--sp-2);
    border-top: var(--line);
  }
  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .sub,
  .opt,
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .fine {
    margin: 0;
  }
  .bad {
    margin: 0;
    color: var(--danger);
    font-size: 13px;
  }
  .judge {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .jline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .jline.bad {
    color: var(--danger);
  }
  .jline.warn {
    color: var(--warn);
  }
  .warnline {
    display: flex;
    gap: var(--sp-icon);
    align-items: flex-start;
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .row,
  .inline {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    align-items: center;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-1);
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
    font-weight: 600;
    min-width: 0;
  }
  .f.wide {
    grid-column: 1 / -1;
  }
  .inline input {
    flex: 1 1 120px;
  }
  input:not([type="radio"]),
  select {
    min-height: var(--control-h);
    padding: 4px 10px;
    border: var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: var(--fs-table);
    font-weight: 400;
  }
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .gate,
  .blockers {
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
  }
  .gate li {
    display: grid;
    grid-template-columns: 40px 96px minmax(0, 1fr);
    gap: var(--sp-1);
    padding: 5px 8px;
    border-top: var(--line);
  }
  .gate li:first-child {
    border-top: 0;
  }
  .mark {
    color: var(--ok);
    font-weight: 700;
  }
  .gate li.no {
    background: var(--danger-tint);
  }
  .gate li.no .mark {
    color: var(--danger);
  }
  .gate li.warn .mark {
    color: var(--warn);
  }
  .why {
    color: var(--ink-2);
  }
  .blockers li {
    display: flex;
    gap: var(--sp-icon);
    align-items: flex-start;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    background: var(--warn-tint);
    color: var(--warn);
  }
  .blockers li + li {
    margin-top: 4px;
  }
  .mode {
    display: flex;
    flex-wrap: wrap;
    gap: 4px var(--sp-2);
    margin: 0;
    padding: 0;
    border: 0;
    font-size: 13px;
  }
  .mode legend {
    margin-bottom: 4px;
    padding: 0;
    font-weight: 600;
  }
  .mode label {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    min-height: 32px;
  }
  .rejected {
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .rejected p {
    margin: 0 0 4px;
    display: flex;
    gap: var(--sp-icon);
    align-items: center;
    flex-wrap: wrap;
  }
  .rejected {
    background: var(--danger-tint);
    color: var(--danger);
  }
  pre {
    max-height: 320px;
    overflow: auto;
    margin: 4px 0 0;
    padding: 8px;
    background: var(--surface);
    color: var(--ink);
    font-size: 11px;
  }
  @media (max-width: 767.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
