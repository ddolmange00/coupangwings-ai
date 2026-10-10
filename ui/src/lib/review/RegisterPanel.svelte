<script lang="ts">
  import type { CallFail } from "../api/client";
  import type { DraftPreview, PreviewReq, PreviewRes, RegisterMarginLine, RegisterMarginReq, RegisterMarginRes, RegisterPrepareRes, RegisterRes } from "../api/contract/drafts";
  import { imgSrc, prepareRegister, previewDraft, registerDraft, registerMargin, scanDraftImages } from "../api/drafts";
  import Button from "../ui/Button.svelte";
  import Icon from "../ui/Icon.svelte";
  import InlineConfirm from "../ui/InlineConfirm.svelte";
  import VerdictBadge from "../ui/VerdictBadge.svelte";
  import MarketEvidence from "../market/MarketEvidence.svelte";
  import { costWarning, saleJudgeView } from "../sourcing/format";
  import {
    COUPANG_MAX_ITEMS,
    NOT_REQUIRED,
    ackableHits,
    bundleLines,
    isBundle,
    bundleQtyValue,
    canRegister,
    formFromPrepare,
    marginLines,
    normalizeAttr,
    noticeImages,
    noticeInputs,
    selectedNoticeCategory,
    optionAttrNames,
    optionBlockReason,
    optionCovered,
    registerGate,
    registrationComposition,
    registrationSelection,
    unitsPerSale,
    type RegisterForm,
  } from "./register";
  import { pct, won } from "./labels";
  import { BUNDLE_CHOICES } from "../api/contract/listingRules";
  import { isDetailReference } from "../api/contract/productNotices";

  /**
   * S8 등록 단계(승인된 초안만) — [등록 정보 불러오기](#33, 외부 조회) → 카테고리·필수옵션·고시·인증·원산지·판매가 → 게이트 → [쿠팡에 등록](#35).
   * 🔴 쿠팡 쓰기는 인라인 2단 확인. 서버(옛 create 라우트)가 게이트를 다시 본다 — 여기 통과는 보장이 아니다.
   * 등록되면 onregistered 로 화면이 초안을 다시 읽는다(등록됨).
   * 판정(prepare.sale — 지금 도매꾹 원가로 다시 낸 judgeSale)은 판매가 칸 아래에 보인다. 비추천·판단 보류는 막지 않고 경고로(대표님 2026-09-24).
   * 서버 판정은 초안 권장가 기준이다 — 입력한 판매가가 최소마진가·공급사 최소 재판매가 아래면 입력가로 다시 판정한다(format.ts saleJudgeView).
   * 원가 미확인(costPrice 0 + costNote)이면 마진 숫자 대신 "원가 확인 안 됨 — 마진 계산 불가" 를 보인다(0원 원가로 부풀린 마진을 보이지 않는다).
   * 옵션 상품(prepare.options)은 쿠팡 한 상품에 아이템 여러 개로 올린다 — 옵션 표에서 조합을 고르고 조합마다 판매가를 정한다.
   * 품절·숨김·이 시장 불가 조합은 숨기지 않고 이유와 함께 보이되 고를 수 없다. 옵션 원본을 못 읽으면(optionsError) 게이트 경고로 보인다.
   */
  let { draftId, onregistered, disabled = false, onpreview }: {
    draftId: string;
    onregistered: (summary: string) => Promise<void>;
    disabled?: boolean;
    onpreview?: (preview: DraftPreview | null, pending: boolean, reason: string | null) => void;
  } = $props();

  let prep = $state<RegisterPrepareRes | CallFail | null>(null);
  let loading = $state(false);
  let form = $state<RegisterForm | null>(null);
  let result = $state<RegisterRes | CallFail | null>(null);
  let showPayload = $state(false);

  const p = $derived(prep?.ok ? prep.prepare : null);
  const gate = $derived(p && form ? registerGate(p, form) : []);
  const composition = $derived(p && form ? registrationComposition(p, form) : null);
  // 등록 입력과 편집 입력은 빈 값의 의미가 다르다. create와 같은 override를 서버에서 렌더한다.
  const detailRequest = $derived<PreviewReq | null>(p && form && composition?.ok ? {
    draftId,
    registration: { title: form.title, spec: form.spec, supplier: p.shipping.supplier, saleComposition: composition.value, ...(p.registrationImages ? { images: p.registrationImages } : {}) },
  } : null);
  const detailKey = $derived(detailRequest ? JSON.stringify(detailRequest) : "");
  let detailPreview = $state<{ key: string; res: PreviewRes | CallFail } | null>(null);
  const previewDigest = $derived(detailPreview?.key === detailKey && detailPreview.res.ok ? detailPreview.res.preview.htmlDigest ?? null : null);
  const previewError = $derived(composition && !composition.ok ? composition.reason : detailPreview?.key === detailKey && !detailPreview.res.ok ? detailPreview.res.reason : null);
  $effect(() => {
    const key = detailKey;
    if (!key) { onpreview?.(null, false, composition && !composition.ok ? composition.reason : null); return; }
    const ctrl = new AbortController();
    onpreview?.(null, true, null);
    const timer = setTimeout(() => {
      void previewDraft(JSON.parse(key) as PreviewReq, ctrl.signal).then((res) => {
        if (ctrl.signal.aborted) return;
        detailPreview = { key, res };
        onpreview?.(res.ok ? res.preview : null, false, res.ok ? null : res.reason);
      });
    }, 350);
    return () => { clearTimeout(timer); ctrl.abort(); onpreview?.(null, false, null); };
  });
  /** 판매 한 건에 보내는 개수(구매옵션 수량) — 원가 = 단가 × 이 개수 + 배송비 */
  const qty = $derived(p && form ? unitsPerSale(p, form) : null);

  /**
   * 입력 판매가·수량 기준 원가·최소마진가·마진 — 서버 lib/margin.ts 식 하나(POST /api/v2/register/margin, 계산만).
   * 수량이 1이 아니면 서버 판정(1개 원가 기준)의 최소마진가가 틀리므로 이 값으로 다시 판정한다.
   */
  // 옵션 상품은 옵션 줄 전부를 한 번에(lines) — 단일 상품은 1줄. keys = 줄마다 조합 키(단일 상품 "")
  let live = $state<{ keys: string[]; res: RegisterMarginRes | CallFail } | null>(null);
  const ready = $derived(!disabled && gate.length > 0 && canRegister(gate) && previewDigest !== null && (p?.registrationImages?.length ?? 1) > 0 && (!p?.source.shippingBasis || live?.res.ok === true));
  const marginReq = $derived(p && form ? marginLines(p, form, qty) : null);
  $effect(() => {
    const m = marginReq;
    const n = qty;
    if (!p || !m || n === null) {
      live = null;
      return;
    }
    const ctrl = new AbortController();
    live = null;
    const req: RegisterMarginReq = { qty: n, shippingFee: p.source.shippingFee, shippingBearer: p.source.shippingBearer, shippingBasis: p.source.shippingBasis, minMarginRate: p.sale.minMarginRate, lines: m.lines };
    const timer = setTimeout(() => {
      void registerMargin(req, ctrl.signal).then((res) => {
        if (!ctrl.signal.aborted) live = { keys: m.keys, res };
      });
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  });
  /** 응답 줄이 요청 줄과 수가 다르면 줄을 짝지을 수 없다 — 숫자를 버리고 사유를 보인다 */
  const liveFail = $derived(
    !live ? null : !live.res.ok ? live.res.reason : live.res.lines.length !== live.keys.length ? `응답 ${live.res.lines.length}줄 ≠ 요청 ${live.keys.length}줄` : null,
  );
  const lineOf = $derived.by(() => {
    const out = new Map<string, RegisterMarginLine>();
    const cur = live;
    if (cur?.res.ok && cur.res.lines.length === cur.keys.length) cur.res.lines.forEach((l, i) => out.set(cur.keys[i]!, l));
    return out;
  });
  const liveOk = $derived(lineOf.get("") ?? null);
  // 지금 입력한 판매가·수량으로 다시 본다(문턱 아래면 입력가 기준 비추천) — 판매가·수량을 고치면 배지·사유·경고가 따라 바뀐다
  const sale = $derived(
    p && form
      ? saleJudgeView({ ...p.sale, minMarginPrice: liveOk ? liveOk.minMarginPrice : p.sale.minMarginPrice }, false, form.sellPrice > 0 ? form.sellPrice : null)
      : null,
  );
  /** 원가를 셀 시장 — 초안 매입처(도매매=위탁·도매꾹=사입) */
  const marketWord = $derived(p ? (p.market === "supply" ? "도매매 위탁" : "도매꾹 사입") : "");
  const FIELD_WORD: Record<string, string> = { attributes: "구매옵션", sellPrice: "판매가", legal: "법무", modelNo: "모델명", madeIn: "원산지", kcCert: "인증", certificationType: "인증 유형", inventory: "재고", images: "이미지 사용권", draftStatus: "초안 상태", title: "상품명", legalAck: "법무 확인", certExemptReason: "인증대상 아닌 이유", heroImage: "대표이미지", imageScan: "이미지 문구" };
  // 원가 미확인이면 판정 사유(sale.reason)가 곧 costNote 라 경고 줄에는 다시 싣지 않는다
  const costWarn = $derived(p ? costWarning(p.source.costPrice > 0) : null);
  /** 현재 수량으로 계산한 판매자 배송원가(사입은 입고 배분과 고객 출고비 포함) */
  const borne = $derived(live?.res.ok ? live.res.lines[0]?.shippingBorne ?? 0 : p ? (p.source.shippingBearer === "S" ? 0 : p.source.shippingFee) : 0);

  /** 옵션 단계가 채우는 필수 구매옵션 — 공통 입력 칸에서 뺀다 */
  const covered = $derived(p && form ? optionCovered(p, form) : new Set<string>());
  const metaNames = $derived(p ? optionAttrNames(p) : []);

  /** 옵션 표 한 줄 — 원가 = (공급가 + 추가금) × 수량 + 셀러 부담 배송비 · 판정은 마진 줄이 온 뒤 입력 판매가로 */
  const optRows = $derived.by(() => {
    if (!p?.options || !form?.options) return [];
    const o = form.options;
    const resale = p.sale.resaleMinimum;
    const cost = p.source.costPrice;
    return p.options.items.map((it) => {
      const price = o.prices[it.key] ?? 0;
      const line = lineOf.get(it.key) ?? null;
      const underResale = resale !== null && price > 0 && price < resale;
      const underMin = line !== null && line.minMarginPrice !== null && price > 0 && price < line.minMarginPrice;
      return {
        it,
        block: optionBlockReason(p, it, qty ?? 1),
        picked: o.picked.includes(it.key),
        price,
        line,
        unitCost: cost + it.addPrice,
        saleCost: cost > 0 && qty !== null ? (cost + it.addPrice) * qty + borne : null,
        underResale,
        underMin,
        judge: line && price > 0 ? saleJudgeView({ ...p.sale, minMarginPrice: line.minMarginPrice }, false, price) : null,
      };
    });
  });
  /** 고른 옵션 요약 — 상단 판정 배지("옵션 N개 중 M개 최소마진 미달") */
  const optSum = $derived.by(() => {
    const picked = optRows.filter((r) => r.picked);
    const prices = picked.map((r) => r.price).filter((v) => v > 0);
    return {
      n: picked.length,
      pending: picked.filter((r) => !r.line).length,
      underMin: picked.filter((r) => r.underMin).length,
      underResale: picked.filter((r) => r.underResale).length,
      low: prices.length ? Math.min(...prices) : null,
      high: prices.length ? Math.max(...prices) : null,
    };
  });
  const optBad = $derived(optSum.underMin + optSum.underResale > 0);

  /** 단계마다 고를 쿠팡 이름 — 카테고리 필수 구매옵션 + 단계 원래 이름(자유 옵션) + 지금 값 */
  // 수량·모델명/품번은 옵션 이름 선택지에 넣지 않는다(register.ts optionAttrNames) — 단계 원래 이름이 그것이면 게이트가 막고 이유를 보인다
  const nameChoices = (step: string, current: string) => [...new Set([...metaNames, step.trim(), current])].filter(Boolean);

  function togglePick(key: string) {
    if (!form?.options || !p?.options) return;
    const o = form.options;
    const on = !o.picked.includes(key);
    // 매입처 옵션 순서를 지킨다(쿠팡 아이템 순서)
    o.picked = p.options.items.map((it) => it.key).filter((k) => (k === key ? on : o.picked.includes(k)));
  }
  function pickAll(on: boolean) {
    const cur = p;
    if (!form?.options || !cur?.options) return;
    form.options.picked = on ? cur.options.items.filter((it) => optionBlockReason(cur, it) === null).map((it) => it.key) : [];
  }
  function applyBasePrices() {
    if (!form?.options || !p?.options) return;
    const base = form.sellPrice;
    // 추가금은 1개당 — 한 건에 qty 개를 보내면 원가가 추가금 × qty 만큼 오른다(수량을 못 세면 1개로 본다 — 원가 줄이 이유를 보인다)
    const n = qty ?? 1;
    form.options.prices = Object.fromEntries(p.options.items.map((it) => [it.key, base + it.addPrice * n]));
  }

  /**
   * 시장 근거 [이 묶음으로 수량 설정] — 구매옵션 수량을 "N개"로, 판매가를 그 줄의 제안가(최소마진가 이상 · 시장가 × N 근처)로 채운다.
   * 채울 뿐이다 — 사람이 판매가·수량을 고칠 수 있고, 마진·판정은 입력값으로 다시 계산된다(위 marginReq).
   * 옵션 상품은 옵션 판매가도 새 기본 판매가 + 추가금 × N 으로 다시 채운다(추가금은 1개당).
   */
  function applyBundle(units: number, price: number) {
    const cur = p;
    if (!cur || !form) return;
    const q = bundleQtyValue(cur, units);
    if (!q.ok) return;
    if (q.attr) form.attrs[q.attr] = q.value;
    form.sellPrice = price;
    if (form.options && cur.options) form.options.prices = Object.fromEntries(cur.options.items.map((it) => [it.key, price + it.addPrice * units]));
  }
  const bundleBlocked = (units: number) => {
    if (!p) return "등록 정보가 없습니다";
    const q = bundleQtyValue(p, units);
    return q.ok ? null : q.reason;
  };

  async function load(category: string | null) {
    const previousCategory = p?.categoryCode;
    loading = true;
    result = null;
    prep = await prepareRegister(draftId, category);
    loading = false;
    if (prep.ok) {
      const keep = form;
      const fresh = prep.prepare;
      form = formFromPrepare(fresh);
      // 다시 불러와도 사람이 채운 값은 지킨다(카테고리 바꿔 재수집할 때)
      // 옵션은 고른 것·판매가를 지키고 쿠팡 이름은 새 카테고리 메타로 다시 정한다(같은 상품이라 조합 키가 같다)
      if (keep) {
        const options = form.options && keep.options ? { ...form.options, picked: keep.options.picked, prices: keep.options.prices } : form.options;
        form = {
          ...form,
          sellPrice: keep.sellPrice,
          spec: { ...form.spec, ...keep.spec },
          requestApproval: keep.requestApproval,
          options,
          title: keep.title,
          certExemptReason: keep.certExemptReason,
          // 확인 표시는 새 판정에 있는 항목만 지킨다(카테고리를 바꾸면 걸리는 규칙이 달라질 수 있다)
          legalAck: keep.legalAck.filter((id) => ackableHits(fresh).some((h) => h.id === id)),
          claimAck: keep.claimAck,
          bundleUnits: keep.bundleUnits,
          noticeValues: previousCategory === fresh.categoryCode ? keep.noticeValues : {},
          noticeReferences: previousCategory === fresh.categoryCode ? keep.noticeReferences : {},
        };
      }
    }
  }

  let scanning = $state(false);
  let scanFail = $state<string | null>(null);
  /** 이미지 문구 검사 — 끝나면 등록 재료의 검사 결과를 바꾼다(게이트가 다시 판정). 다시 검사하면 확인 표시는 지운다 */
  async function runScan() {
    if (!prep?.ok || !form) return;
    scanning = true;
    scanFail = null;
    const res = await scanDraftImages(draftId);
    scanning = false;
    if (!res.ok) {
      scanFail = res.reason;
      return;
    }
    prep = { ...prep, prepare: { ...prep.prepare, imageScan: res.scan } };
    form.claimAck = false;
  }
  function toggleAck(id: string, on: boolean) {
    if (!form) return;
    form.legalAck = on ? [...new Set([...form.legalAck, id])] : form.legalAck.filter((x) => x !== id);
  }
  const KIND_WORD: Record<string, string> = { claim: "주장·인증", rank: "순위·실적", contact: "타 판매처·연락처", shipping: "배송·혜택 약속", hero: "대표이미지" };

  async function register(): Promise<string | null> {
    if (!p || !form) return "등록 정보가 없습니다";
    if (!ready || !previewDigest) return "현재 입력의 미리보기와 등록 점검이 끝난 뒤 등록하십시오";
    const f = form;
    const skip = optionCovered(p, f);
    const o = f.options;
    result = await registerDraft({
      draftId,
      previewDigest,
      notices: noticeInputs(p, f),
      categoryCode: Number(f.category),
      sellPrice: f.sellPrice,
      spec: f.spec,
      // 규격대로 맞춘 값("5" → "5개")을 보낸다 — 서버(create)도 같은 규칙으로 다시 맞추고 못 맞추면 칸·이유를 돌려준다
      // 옵션 단계가 채우는 구매옵션(setAttributes)은 공통 값에서 뺀다 — 서버가 아이템마다 옵션 값으로 싣는다
      attributes: (p.meta?.mandatoryAttributes ?? [])
        .filter((a) => !skip.has(a.name))
        .map((a) => {
          const n = normalizeAttr(f.attrs[a.name] ?? "", a);
          return { attributeTypeName: a.name, attributeValueName: n.ok ? n.value : (f.attrs[a.name] ?? "") };
        }),
      ...registrationSelection(p, f),
      certificationType: f.certType,
      noticeGroup: f.noticeGroup,
      requestApproval: f.requestApproval,
      title: f.title.trim(),
      legalAck: f.legalAck,
      certExemptReason: f.certExemptReason.trim(),
      claimAck: f.claimAck,
    });
    if (!result.ok) return result.reason;
    if (!result.created) return `등록되지 않았습니다 — ${result.reason}`;
    const warns = [result.listingWarning, result.costWarning, ...result.notes, result.logReason && `기록 실패 — ${result.logReason}`].filter(Boolean);
    await onregistered(
      `쿠팡 등록됨${o ? ` · 옵션 ${result.itemCount}개` : ""} · 상품ID ${result.sellerProductId ?? "미확인"} · ${result.requested ? "승인요청까지 — 승인되면 판매 노출" : "임시저장"}${warns.length ? ` · ${warns.join(" · ")}` : ""}`,
    );
    return null;
  }
</script>

<section class="reg" aria-labelledby="reg-title">
  <h3 id="reg-title">쿠팡 등록 <span class="sub">현재 입력을 반영한 상세페이지를 확인한 뒤 등록합니다</span></h3>

  {#if !p}
    <p class="fine">도매 재고·이미지 사용권과 쿠팡 카테고리·고시·필수옵션을 불러옵니다(외부 조회 · 쓰기 없음).</p>
    <div class="row">
      <Button kind="primary" busy={loading} busyLabel="불러오는 중…" onclick={() => void load(null)}>등록 정보 불러오기</Button>
    </div>
    {#if prep && !prep.ok}<p class="bad" role="alert">등록 정보를 불러오지 못했습니다 — {prep.reason}</p>{/if}
  {:else if form}
    {@const f = form}
    {#if disabled}<p class="bad">저장하지 않은 편집이 있습니다 — 편집을 저장하고 다시 승인하십시오</p>{/if}
    <p class="fine">미리보기의 판매 구성 안내에는 선택한 옵션과 수량이 반영됩니다. 원본 사진·소개·사양에 판매하지 않는 색상이나 구성이 남아 있지 않은지 확인하십시오.</p>
    {#if previewError}<p class="bad" role="alert">등록 미리보기 실패 — {previewError}</p>{/if}
    {#if p.registrationImages?.length === 0}<p class="bad">열리는 상세사진이 없습니다 — 초안의 사진을 수정하십시오</p>{/if}
    {#each p.imageWarnings ?? [] as warning}<p class="fine">{warning}</p>{/each}
    <p class="fine">고객에게 무료배송으로 등록합니다. {p.source.shippingNote ?? "공급처 배송비는 판매 원가에 포함합니다"}{(p.source.shippingBasis?.supplierBearer ?? p.source.shippingBearer) === "C" ? " — 공급처 발주 시 선불 선택 또는 판매자 배송비 정산이 필요합니다" : ""}.</p>
    <div class="grid">
      <label class="f wide">
        <span>쿠팡 상품명 <span class="opt">필수 · 도매 원문을 쿠팡 규칙으로 다듬은 제안입니다 — 확인하고 고치십시오</span></span>
        <input bind:value={f.title} maxlength="100" />
        <span class="opt">도매 원문: {p.titleCheck.supplier}{p.titleCheck.removed.length ? ` · 뺀 것: ${p.titleCheck.removed.join(" , ")}` : ""}</span>
      </label>
      <label class="f wide">
        <span>카테고리 코드 {#if p.predictedCategory}<span class="opt">추천: {p.predictedCategory.name} ({p.predictedCategory.id})</span>{/if}</span>
        <span class="inline">
          <input inputmode="numeric" bind:value={f.category} />
          <Button kind="secondary" busy={loading} busyLabel="불러오는 중…" disabled={f.category.trim() === (p.categoryCode ?? "")} onclick={() => void load(f.category.trim())}>이 카테고리로 다시 불러오기</Button>
        </span>
      </label>
      <label class="f">
        <span>{f.options ? "기본 판매가(원)" : "판매가(원)"} <span class="opt">초안 권장 {won(p.sellPrice)}{f.options ? " · 옵션 판매가 = 기본 판매가 + 추가금" : ""}</span></span>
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
        {#if p.meta?.certifications.find((c) => c.value === f.certType)?.dataType === "NONE"}<span class="opt">선택한 유형은 번호가 필요하지 않습니다(NONE).</span>{/if}
      </label>
      {#each p.meta?.mandatoryAttributes.filter((a) => a.name !== "모델명/품번" && !covered.has(a.name)) ?? [] as a (a.name)}
        <label class="f">
          <span>{a.name} <span class="opt">필수 구매옵션{a.hint ? ` · ${a.hint}` : ""}</span></span>
          <input bind:value={f.attrs[a.name]} maxlength="100" />
          {#if p.options && f.options && a.name !== "수량"}
            <span class="opt">값 하나만 들어갑니다(모든 옵션 공통) — 옵션마다 다른 {a.name}이면 아래 옵션 표에서 단계 이름을 '{a.name}'(으)로 고르십시오</span>
          {/if}
        </label>
      {/each}
      <fieldset class="wide">
        <legend>상품정보고시 · {f.noticeGroup}</legend>
        <p class="fine">초안 사양에서 확인되는 값만 제안합니다. 상세페이지 참조를 입력하면 내용이 표시된 사진을 직접 확인해 고르십시오.</p>
        {#each selectedNoticeCategory(p, f)?.fields ?? [] as field (field.name)}
          {@const value = noticeInputs(p, f).find((entry) => entry.name === field.name)!}
          <label class="f">
            <span>{field.name} <span class="opt">{field.required ? "필수" : "선택"}</span></span>
            <input value={value.content} maxlength="1000" oninput={(event) => (f.noticeValues[field.name] = event.currentTarget.value)} />
          </label>
          {#if isDetailReference(value.content)}
            <label class="f">
              <span>{field.name} 내용이 표시된 사진 <span class="opt">확인 후 선택</span></span>
              <select bind:value={f.noticeReferences[field.name]}>
                <option value="">사진에서 내용을 확인하십시오</option>
                {#each noticeImages(p) as image, i (image)}<option value={image}>사진 {i + 1}{image === p.hero.url ? " · 대표사진" : " · 상세사진"}</option>{/each}
              </select>
            </label>
            {#if value.referenceImage}<a href={imgSrc(value.referenceImage)} target="_blank" rel="noopener noreferrer">선택한 근거 사진 열기</a>{/if}
          {/if}
        {/each}
      </fieldset>
    </div>

    <!-- 무료배송 판매가에 구성 수량별 배송원가를 반영한다. -->
    <fieldset class="checks">
      <legend>묶음 판매 <span class="opt">무료배송 · 여러 개 사는 고객용 세트 — 구성 수량별 배송원가를 반영해 가격을 계산합니다</span></legend>
      <div class="row">
        {#each BUNDLE_CHOICES as n (n)}
          <label class="check">
            <input
              type="checkbox"
              checked={f.bundleUnits.includes(n)}
              onchange={(e) => {
                const on = e.currentTarget.checked;
                const next = on ? [...new Set([...f.bundleUnits, n])] : f.bundleUnits.filter((x) => x !== n);
                f.bundleUnits = next.length ? next.sort((a, b) => a - b) : [1];
              }}
            />
            <span>{n}개</span>
          </label>
        {/each}
      </div>
      {#if isBundle(f)}
        {@const lines = bundleLines(p, f)}
        {@const firstKey = lines[0]?.key}
        <p class="fine">
          {lines.filter((l) => l.key === firstKey).map((l) => `${l.units}개 ${won(l.sellPrice)}(개당 ${won(Math.floor(l.sellPrice / l.units))})`).join(" · ")}
          {f.options ? ` — 옵션 ${f.options.picked.length}개마다 같은 식 · 쿠팡 아이템 ${lines.length}개` : ""}
        </p>
      {/if}
    </fieldset>
    {#if covered.size > 0 && p.options && f.options}
      {@const o = f.options}
      <p class="fine">
        옵션이 채우는 필수 구매옵션 · {p.options.sets.map((s, i) => (covered.has(o.setAttributes[i]?.trim() ?? "") ? `${o.setAttributes[i]?.trim()} ← 옵션 '${s.name}' 값` : null)).filter(Boolean).join(" · ")}
      </p>
    {/if}
    {#if p.options && f.options}
      <!-- 옵션 상품 — 상단 배지는 고른 옵션 줄 판정의 합(줄마다 판정은 옵션 표) -->
      <div class="judge">
        <p class="jline {optBad ? 'bad' : p.sale.judgement === '추천' ? 'ok' : p.sale.judgement === '비추천' ? 'bad' : 'warn'}">
          <VerdictBadge verdict={optBad ? "비추천" : p.sale.judgement} />
          <span>
            {#if optSum.n === 0}
              고른 옵션이 없습니다
            {:else if optBad}
              옵션 {optSum.n}개 중 {optSum.underMin}개 최소마진 미달{optSum.underResale ? ` · ${optSum.underResale}개 공급사 최소 재판매가 미달(등록 거절)` : ""}
            {:else if optSum.pending > 0}
              옵션 {optSum.n}개 중 {optSum.pending}개 마진 계산 전
            {:else}
              옵션 {optSum.n}개 모두 최소마진가 이상
            {/if}
          </span>
        </p>
        <p class="fine">서버 판정(초안 권장가 {won(p.sellPrice)} · 추가금 없는 기본 원가 기준) {p.sale.judgement} — {p.sale.reason}</p>
        <p class="fine">{p.sale.basisLabel}{optBad || p.sale.judgement !== "추천" ? " · 최소마진 미달은 등록을 막지 않습니다 — 옵션 판매가를 확인하십시오" : ""}</p>
      </div>
    {:else if sale?.badge}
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
      {#if p.options && f.options}
        <p class="fine cost">
          원가 산식 · ({marketWord} 공급가 {won(p.source.costPrice)} + 옵션 추가금) × 수량 {qty ?? "?"}개 + 판매자 배송원가 {won(borne)}(고객 무료배송)
          = 판매 1건 원가 — 옵션마다 아래 표
        </p>
      {:else}
        <p class="fine cost">
          원가 산식 · {marketWord} 공급가 {won(p.source.costPrice)} × 수량 {qty ?? "?"}개 + 판매자 배송원가 {won(borne)}(고객 무료배송)
          = 판매 1건 원가 {qty !== null ? won(p.source.costPrice * qty + borne) : "—"}
        </p>
      {/if}
      <p class="fine">
        {p.source.costNote ?? ""}{p.market === "supply" && p.source.priceDome > 0 ? ` · 참고: 도매꾹 사입은 ${won(p.source.priceDome)}${p.source.domeMoq ? ` · 최소 ${p.source.domeMoq}개` : ""} — 이 초안은 위탁(도매매)이라 쓰지 않습니다` : ""}{p.market === "dome" && p.source.priceSupply > 0 ? ` · 참고: 도매매 위탁은 ${won(p.source.priceSupply)}` : ""}
      </p>
      {#if qty === null}
        <p class="warnline" role="note"><Icon name="alert" size={16} />수량을 개수(예: 1개)로 넣어야 원가(공급가 × 수량)를 셀 수 있습니다 — 박스·세트는 몇 개인지 "N개"로</p>
      {:else if liveFail}
        <p class="bad" role="alert">마진을 다시 계산하지 못했습니다 — {liveFail}</p>
      {:else if f.options}
        <p class="fine">옵션 상품 — 마진·최소마진가는 옵션 표에 줄마다 보입니다</p>
      {:else if liveOk}
        <p class="fine">입력 판매가 {won(form.sellPrice)} · 수량 {qty}개 기준 마진 {won(liveOk.margin)} · {pct(liveOk.marginRate)} · 손익분기 {won(liveOk.breakEvenPrice)}{liveOk.minMarginPrice !== null ? ` · 최소마진가 ${won(liveOk.minMarginPrice)}` : ""}</p>
      {:else if p.margin}
        <p class="fine">초안 권장가 기준 마진 {won(p.margin.margin)} · {pct(p.margin.marginRate)} · 손익분기 {won(p.margin.breakEvenPrice)}(1개 기준 · 다시 계산 중)</p>
      {/if}
      {#if qty !== null && qty > 1}
        <p class="warnline" role="note"><Icon name="alert" size={16} />수량 {qty}개 묶음 — 한 주문에 {qty}개를 보냅니다. 시장 판매가 근거는 1개 기준이라 묶음 판매가는 아래 시장 근거의 묶음 원가표(시장 개당가 × N)와 비교하십시오</p>
      {/if}
    {/if}

    <MarketEvidence
      evidence={p.marketEvidence}
      myPrice={f.sellPrice > 0 ? f.sellPrice : null}
      bundle={{ market: p.market, blocked: bundleBlocked, apply: applyBundle }}
      googleTitle={p.title}
    />

    {#if p.options && f.options}
      {@const o = f.options}
      {@const resale = p.sale.resaleMinimum}
      <section class="opts" aria-labelledby="opt-title">
        <h4 id="opt-title">
          매입처 옵션 {p.options.items.length}개
          <span class="sub">고른 {o.picked.length}개가 쿠팡 한 상품의 아이템으로 올라갑니다(구매자가 상품 페이지에서 고른다 · 최대 {COUPANG_MAX_ITEMS}개)</span>
        </h4>
        <div class="grid">
          {#each p.options.sets as s, i (i)}
            <label class="f">
              <span>옵션 '{s.name}' → 쿠팡 구매옵션 이름 <span class="opt">{s.values.length}가지</span></span>
              <select bind:value={o.setAttributes[i]}>
                {#each nameChoices(s.name, o.setAttributes[i] ?? "") as n (n)}
                  <option value={n}>{n}{metaNames.includes(n) ? " · 카테고리 필수 구매옵션" : " · 자유 옵션"}</option>
                {/each}
              </select>
            </label>
          {/each}
        </div>
        <div class="row">
          <Button kind="quiet" onclick={() => pickAll(true)}>팔 수 있는 옵션 전부 선택</Button>
          <Button kind="quiet" onclick={() => pickAll(false)}>전부 해제</Button>
          <Button kind="quiet" disabled={!(f.sellPrice > 0)} onclick={applyBasePrices}>판매가 일괄 적용</Button>
          <span class="opt">기본 판매가 {won(f.sellPrice > 0 ? f.sellPrice : null)} + 추가금</span>
        </div>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th class="c">포함</th>
                <th class="l">옵션</th>
                <th>추가금</th>
                <th>재고</th>
                <th>판매가(원)</th>
                <th>판매 1건 원가</th>
                <th>마진 · 마진율</th>
                <th class="l">판정</th>
              </tr>
            </thead>
            <tbody>
              {#each optRows as r (r.it.key)}
                <tr class:off={!r.picked}>
                  <td class="c">
                    <!-- 팔 수 없는 조합은 새로 고를 수 없다 — 이미 골랐으면(다시 불러와 품절 등) 해제는 된다 -->
                    <input type="checkbox" checked={r.picked} disabled={r.block !== null && !r.picked} onchange={() => togglePick(r.it.key)} aria-label={`${r.it.label} 포함`} />
                  </td>
                  <td class="l">
                    {r.it.label}
                    {#if r.block}<br /><span class="sub bad">{r.block}{r.picked ? " — 골랐지만 팔 수 없습니다. 해제하십시오" : " — 고를 수 없음"}</span>{/if}
                  </td>
                  <td class="num">{r.it.addPrice === 0 ? "0원" : `${r.it.addPrice > 0 ? "+" : ""}${won(r.it.addPrice)}`}</td>
                  <td class="num">{r.it.stock.toLocaleString("ko-KR")}개</td>
                  <td class="num"><input class="price" type="number" min="1" step="10" bind:value={o.prices[r.it.key]} aria-label={`${r.it.label} 판매가`} /></td>
                  <td class="num">
                    {#if r.saleCost !== null}
                      {won(r.saleCost)}<br /><span class="sub">{won(r.unitCost)} × {qty}{borne ? ` + ${won(borne)}` : ""}</span>
                    {:else}
                      —
                    {/if}
                  </td>
                  <td class="num">
                    {#if r.line}
                      {won(r.line.margin)}<br /><span class="sub">{pct(r.line.marginRate)}</span>
                    {:else if !(p.source.costPrice > 0)}
                      <span class="sub">원가 미확인</span>
                    {:else if !(r.price > 0)}
                      <span class="sub">판매가 필요</span>
                    {:else if liveFail}
                      <span class="sub bad">계산 실패</span>
                    {:else if r.block !== null && !r.picked}
                      —
                    {:else}
                      <span class="sub">계산 중</span>
                    {/if}
                  </td>
                  <td class="l">
                    {#if r.underResale && resale !== null}
                      <span class="st no">재판매가 미달</span><br /><span class="sub bad">공급사 최소 {won(resale)} — 등록 거절</span>
                    {:else if r.judge?.badge}
                      <VerdictBadge verdict={r.judge.badge} />
                      {#if r.underMin && r.line?.minMarginPrice != null}<br /><span class="sub bad">최소마진가 {won(r.line.minMarginPrice)} 미달</span>
                      {:else if r.line?.minMarginPrice != null}<br /><span class="sub">최소마진가 {won(r.line.minMarginPrice)}</span>{/if}
                    {:else}
                      <span class="sub">—</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}

    {#if p.legal.hits.length > 0}
      <fieldset class="checks">
        <legend>법무 확인 <span class="opt">규칙표에 걸린 것 — 확인 대상은 항목마다 확인해야 등록됩니다</span></legend>
        {#each p.legal.hits as h (h.id)}
          {#if h.level === "GATE" || h.level === "CERT" || h.level === "AGE"}
            <label class="check">
              <input type="checkbox" checked={f.legalAck.includes(h.id)} onchange={(e) => toggleAck(h.id, e.currentTarget.checked)} />
              <span><b>{h.label}</b> <span class="opt">{h.matchedOn}</span><br /><span class="sub">{h.action}</span></span>
            </label>
          {:else}
            <p class={h.level === "BLOCK" ? "bad" : "fine"}><b>{h.level === "BLOCK" ? "차단" : "참고"} · {h.label}</b> {h.matchedOn} — {h.action}</p>
          {/if}
        {/each}
        {#if p.legal.certNeeded && f.certType === NOT_REQUIRED && !(f.spec.kcCert ?? "").trim()}
          <label class="f wide">
            <span>인증대상이 아닌 이유 <span class="opt">인증 확인 대상인데 인증번호가 없습니다 — 인증번호를 넣거나 이유를 10자 이상(예: USB 5V 전원 — 전기용품 안전관리 대상 아님, 공급사 확인)</span></span>
            <input bind:value={f.certExemptReason} maxlength="200" />
          </label>
        {/if}
      </fieldset>
    {/if}

    <fieldset class="checks">
      <legend>이미지 문구 검사 <span class="opt">사진 속 "특허·99.9%·1위·타 쇼핑몰 연락처"와 대표이미지 글자·로고 — 판매자가 광고주입니다</span></legend>
      {#if p.hero.warnings.length || p.hero.problems.length}
        <p class={p.hero.problems.length ? "bad" : "fine"}>
          <a href={imgSrc(p.hero.url)} target="_blank" rel="noreferrer">대표이미지</a> · {[...p.hero.problems, ...p.hero.warnings].join(" / ")}
        </p>
      {/if}
      <div class="row">
        <Button kind="secondary" busy={scanning} busyLabel="사진을 읽는 중… (수십 초~수 분)" onclick={() => void runScan()}>{p.imageScan ? "이미지 문구 다시 검사" : "이미지 문구 검사"}</Button>
        {#if p.imageScan}<span class="opt">{p.imageScan.scannedAt.slice(0, 16).replace("T", " ")} · {p.imageScan.model ?? "모델 없음"} · 사진 {p.imageScan.urls.length}장</span>{/if}
      </div>
      {#if scanFail}<p class="bad" role="alert">검사하지 못했습니다 — {scanFail}</p>{/if}
      {#if p.imageScan}
        {#if p.imageScan.error}<p class="bad">검사 못 한 부분 — {p.imageScan.error}</p>{/if}
        {#if p.imageScan.findings.length}
          <ul class="findings">
            {#each p.imageScan.findings as x, i (i)}
              <li><b>{KIND_WORD[x.kind] ?? x.kind}</b> “{x.text}” — <span class="sub">{x.label}</span> <a href={imgSrc(x.url)} target="_blank" rel="noreferrer">사진</a></li>
            {/each}
          </ul>
        {:else if !p.imageScan.error}
          <p class="fine">사진 속 문구에서 확인할 것을 찾지 못했습니다(모델이 옮겨 적은 글자 기준)</p>
        {/if}
        {#if p.imageScan.findings.length || p.imageScan.error}
          <label class="check">
            <input type="checkbox" bind:checked={f.claimAck} />
            <span>확인했습니다 — 증빙(특허번호·시험성적서·인증서)이 있거나, 문제 사진을 검수 화면에서 뺐습니다</span>
          </label>
        {/if}
      {/if}
    </fieldset>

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
      message={`${f.requestApproval ? "승인요청까지 보냅니다 — 승인되면 실제 판매에 노출됩니다" : "임시저장으로 보냅니다"}. ${f.options ? `옵션 ${optSum.n}개 · 판매가 ${won(optSum.low)}~${won(optSum.high)}` : `판매가 ${won(f.sellPrice)}`} · 되돌리려면 쿠팡 Wing 에서 삭제해야 합니다.`}
      onconfirm={register}
    />
    {#if !ready}<p class="fine">막힌 항목({gate.filter((g) => !g.ok).map((g) => g.label).join(", ")})을 고치면 등록할 수 있습니다</p>{/if}
  {/if}
</section>

<style>
  .checks {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin: 0;
    padding: var(--sp-1) var(--sp-2);
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .checks legend {
    padding: 0 4px;
    font-size: 13px;
    font-weight: 600;
  }
  .check {
    display: flex;
    gap: var(--sp-1);
    align-items: flex-start;
    font-size: 13px;
    min-height: 32px;
  }
  .check input {
    margin-top: 3px;
  }
  .findings {
    margin: 0;
    padding-left: 18px;
    font-size: 13px;
    color: var(--ink-2);
  }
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
  input:not([type="radio"]):not([type="checkbox"]),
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
  .opts {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
  h4 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  /* 옵션 표 — 좁은 화면에서는 이 상자만 가로로 넘긴다(페이지 전체 가로 스크롤 금지) */
  .scroll {
    max-width: 100%;
    overflow-x: auto;
  }
  table {
    width: 100%;
    min-width: 760px;
    border-collapse: collapse;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    padding: 6px 8px;
    text-align: right;
    vertical-align: top;
  }
  th {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
    white-space: nowrap;
  }
  tbody tr {
    border-top: var(--line);
  }
  tbody tr.off td {
    color: var(--ink-3);
  }
  .l {
    text-align: left;
  }
  .c {
    text-align: center;
  }
  td.c input {
    width: 18px;
    height: 18px;
    margin: 4px 0 0;
  }
  input.price {
    width: 110px;
    text-align: right;
  }
  .sub.bad {
    font-size: var(--fs-aux);
  }
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    font-size: var(--fs-aux);
    font-weight: 600;
    white-space: nowrap;
  }
  .st.no {
    background: var(--danger-tint);
    color: var(--danger);
  }
  @media (max-width: 767.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
