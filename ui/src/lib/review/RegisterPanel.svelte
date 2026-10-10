<script lang="ts">
  import type { Snippet } from "svelte";
  import type { CallFail } from "../api/client";
  import type { AutoMark, DraftRegistration } from "../api/contract/registration";
  import { mergeRegistration } from "../api/contract/registration";
  import { MAX_EXTRA_IMAGES } from "../api/contract/registration";
  import WingSection from "./WingSection.svelte";
  import type { DraftPreview, PreviewReq, PreviewRes, RegisterMarginLine, RegisterMarginReq, RegisterMarginRes, RegisterPrepareRes, RegisterRes } from "../api/contract/drafts";
  import { fetchDraft, imgSrc, prepareRegister, previewDraft, registerDraft, registerMargin, saveDraftEdit, scanDraftImages } from "../api/drafts";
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
    openAutoLeft,
    selectedNoticeCategory,
    optionAttrNames,
    optionBlockReason,
    optionCovered,
    registerGate,
    registrationComposition,
    registrationOf,
    registrationSelection,
    unitsPerSale,
    type GateItem,
    type RegisterForm,
  } from "./register";
  import { pct, won } from "./labels";
  import { SOURCING_MODE_LABEL } from "../api/contract/overseas";
  import { BUNDLE_CHOICES } from "../api/contract/listingRules";
  import { isDetailReference } from "../api/contract/productNotices";
  import { TRADEMARK_ACK_MIN, TRADEMARK_ACK_PRESETS, WHERE_WORD, mergeTrademarkHits } from "../api/contract/trademark";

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
  let { draftId, onregistered, disabled = false, onpreview, canSubmit = true, saved = null, middle, after, extraMissing = [], blockingMissing = [], onscan }: {
    draftId: string;
    onregistered: (summary: string) => Promise<void>;
    disabled?: boolean;
    onpreview?: (preview: DraftPreview | null, pending: boolean, reason: string | null) => void;
    /** 승인된 초안만 쿠팡에 보낸다 — 아니면 칸은 채우고 저장하되 등록 버튼 대신 "승인 후 등록" 안내 */
    canSubmit?: boolean;
    /** 초안에 저장된 등록 입력 — 처음 불러올 때 제안값 위에 덮는다 */
    saved?: DraftRegistration | null;
    /** 4 이미지 · 5 상세설명 · 7 검색어 — 초안 조각을 고치는 칸(검수 화면이 그린다). Wing 순서대로 3 다음·6 앞에 끼운다 */
    middle?: Snippet;
    /** 7 검색어 — 6 고시 다음에 끼운다 */
    after?: Snippet;
    /** 검수 화면 쪽 '채울 것'(상세 내용 블록·대표이미지 …) — 맨 위 목록에 함께 보인다. anchor = 이동할 칸 id */
    extraMissing?: readonly { label: string; why: string; anchor: string }[];
    /** 검수 화면 쪽 등록을 막는 부족(대표이미지·상품 사진·사양표) — 빨간 '채울 것'에 함께 */
    blockingMissing?: readonly { label: string; why: string; anchor: string }[];
    /** 이미지 문구 검사가 끝났다(사진 글자가 새로 읽혔다) — 검수 화면이 상세 내용 채우기를 열 수 있다 */
    onscan?: () => void;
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
    registration: { title: form.title, spec: form.spec, supplier: p.shipping.supplier, saleComposition: composition.value, ...(p.registrationImages ? { images: p.registrationImages } : {}), ...(p.policy ? { policy: p.policy } : {}) },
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
  const ready = $derived(canSubmit && !disabled && gate.length > 0 && canRegister(gate) && previewDigest !== null && (p?.registrationImages?.length ?? 1) > 0 && (!p?.source.shippingBasis || live?.res.ok === true));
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
    // 판매수수료 — 등록 카테고리 경로를 아직 저장하지 않아(registration.category = 코드·이름) 초안의 카테고리 수수료(evidence.pricing.fee)로 본다. 없으면 서버가 상한 10.9%
    const req: RegisterMarginReq = { qty: n, shippingFee: p.source.shippingFee, shippingBearer: p.source.shippingBearer, shippingBasis: p.source.shippingBasis, minMarginRate: p.sale.minMarginRate, lines: m.lines, ...(p.pricing?.fee ? { categoryFeeRate: p.pricing.fee.rate } : {}) };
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
  const marketWord = $derived(p ? (p.overseas ? `${p.overseas.platformLabel} ${SOURCING_MODE_LABEL[p.overseas.mode]}` : p.market === "supply" ? "도매매 위탁" : "도매꾹 사입") : "");
  /** 마진 계산에 쓴 판매수수료(서버 응답 — 옛 서버는 없음) */
  const feeWord = $derived(live?.res.ok && live.res.fee ? ` · 판매수수료 ${(live.res.fee.rate * 100).toFixed(1)}%(${live.res.fee.label})` : "");
  const FIELD_WORD: Record<string, string> = { attributes: "구매옵션", sellPrice: "판매가", legal: "법무", modelNo: "모델명", madeIn: "원산지", kcCert: "인증", certificationType: "인증 유형", inventory: "재고", images: "이미지 사용권", draftStatus: "초안 상태", title: "상품명", legalAck: "법무 확인", certExemptReason: "인증대상 아닌 이유", heroImage: "대표이미지", imageScan: "이미지 문구", trademark: "상표", trademarkAck: "상표 확인" };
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
      // 처음 불러올 때만 저장된 등록 입력을 덮는다 — 다시 불러올 때는 지금 화면 값이 그보다 새것이다
      form = formFromPrepare(fresh, keep ? null : saved);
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
          // 상표 확인 이유도 새 판정에 남은 항목만 지킨다
          trademarkAck: Object.fromEntries(Object.entries(keep.trademarkAck).filter(([id]) => (fresh.trademark?.hits ?? []).some((h) => h.id === id && h.level === "GATE"))),
          claimAck: keep.claimAck,
          imageRightsAck: keep.imageRightsAck,
          bundleUnits: keep.bundleUnits,
          generalProductName: keep.generalProductName,
          extraImages: keep.extraImages.filter((u) => (fresh.extraImageCheck ?? []).some((c) => c.ok && c.url === u)),
          noticeValues: previousCategory === fresh.categoryCode ? keep.noticeValues : {},
          noticeReferences: previousCategory === fresh.categoryCode ? keep.noticeReferences : {},
        };
      }
    }
  }

  // ───── 자동 채우기 출처 표시 — 저장된 표시로 시작하고, 사람이 그 칸을 고치면(값이 달라지면) 그 표시는 다시 붙지 않는다 ─────
  // svelte-ignore state_referenced_locally — 처음 받은 저장값으로만 시작한다(그 뒤로는 이 화면의 저장이 진실)
  let autoMarks = $state<Record<string, AutoMark>>(saved?.auto ?? {});
  // svelte-ignore state_referenced_locally
  let autoLeft = $state(saved?.autoLeft ?? []);
  /** 지금 칸 값이 자동으로 채운 값 그대로면 그 출처 — 화면에 "자동 · 출처"로 보인다 */
  const autoNote = (key: string, current: string | null | undefined): string | null => {
    const m = autoMarks[key];
    return m && (current ?? "") === m.value ? m.source : null;
  };
  /** 자동 채우기가 근거를 못 찾아 비워 둔 칸 중 아직 빈 것 */
  const leftOpen = $derived(p && form ? openAutoLeft(p, form, autoLeft) : []);

  // ───── 등록 입력 저장 — 칸을 고치면 1.2초 뒤 초안에 저장한다(새로고침·다음 날에도 남는다). 승인은 풀지 않는다 ─────
  let saveState = $state<{ at: string | null; error: string | null; pending: boolean; note?: string | null }>({ at: null, error: null, pending: false });
  let lastSaved = "";
  /**
   * 낙관적 동시성 — 이 화면이 마지막으로 읽은·저장한 등록 입력(합치기의 기준)과 그 updatedAt(서버가 저장값과 다르면 409).
   * 🔴 자동 채우기가 그 사이 저장했으면 덮지 않고, 다시 불러와 이 화면에서 바꾼 칸만 얹어 저장한다.
   */
  // svelte-ignore state_referenced_locally
  let baseReg: DraftRegistration | null = saved ?? null;
  // svelte-ignore state_referenced_locally
  let baseAt: string | null = saved?.updatedAt ?? null;
  async function mergeAfterConflict(cur: NonNullable<typeof p>, mine: DraftRegistration) {
    const fresh = await fetchDraft(draftId);
    if (!fresh.ok) {
      saveState = { at: saveState.at, error: `저장이 겹쳐 다시 불러오려 했지만 못 했습니다 — ${fresh.reason}`, pending: false };
      return;
    }
    const theirs = fresh.edit.registration;
    const merged = mergeRegistration(baseReg, mine, theirs);
    const keep = form;
    const next = formFromPrepare(cur, merged);
    // 저장하지 않는 것(법무 확인·문구 확인·승인요청·사진 사용권)은 화면 값 그대로
    form = keep ? { ...next, legalAck: keep.legalAck, claimAck: keep.claimAck, requestApproval: keep.requestApproval, imageRightsAck: keep.imageRightsAck, trademarkAck: keep.trademarkAck } : next;
    autoMarks = merged.auto ?? {};
    autoLeft = merged.autoLeft ?? [];
    baseReg = theirs;
    baseAt = theirs?.updatedAt ?? null;
    lastSaved = theirs ? JSON.stringify({ ...theirs, updatedAt: "" }) : "";
    saveState = { at: saveState.at, error: null, pending: false, note: "다른 곳(자동 채우기 등)에서 먼저 저장된 등록 입력을 불러와, 이 화면에서 고친 칸만 그 위에 얹었습니다 — 곧 다시 저장합니다" };
  }
  const registrationKey = $derived(p && form ? JSON.stringify({ ...registrationOf(p, form, autoMarks, autoLeft), updatedAt: "" }) : "");
  $effect(() => {
    const key = registrationKey;
    const cur = p;
    const f = form;
    if (!key || !cur || !f) return;
    if (!lastSaved) {
      // 처음 불러온 값 — 저장된 것과 같으면 다시 쓰지 않는다(제안값만 있고 저장값이 없으면 한 번 저장해 '미리 채움'을 남긴다)
      const savedKey = saved ? JSON.stringify({ ...saved, updatedAt: "" }) : "";
      lastSaved = savedKey;
    }
    if (key === lastSaved) return;
    saveState = { ...saveState, pending: true };
    const timer = setTimeout(() => {
      const reg = registrationOf(cur, f, autoMarks, autoLeft);
      // 사람이 고친 칸의 출처 표시는 떼어 둔다(같은 값으로 되돌려도 다시 '자동'으로 보이지 않게)
      autoMarks = reg.auto ?? {};
      void saveDraftEdit(draftId, { registration: reg, registrationBase: baseAt }).then((res) => {
        if (res.ok) {
          lastSaved = key;
          baseReg = reg;
          if (res.registrationUpdatedAt !== undefined) baseAt = res.registrationUpdatedAt;
          saveState = { at: new Date().toISOString(), error: null, pending: false, note: saveState.note ?? null };
        } else if ("status" in res && res.status === 409) void mergeAfterConflict(cur, reg);
        else saveState = { at: saveState.at, error: res.reason, pending: false };
      });
    }, 1200);
    return () => clearTimeout(timer);
  });

  /** 게이트 항목 → Wing 칸 — 칸 머리에 '채울 것'을 칸별로 보인다 */
  const SECTION_OF: Record<string, string> = {
    title: "basic", modelNo: "basic", madeIn: "basic",
    category: "category", categoryHow: "category",
    sellPrice: "option", attributes: "option", options: "option", optionAttrs: "option", optionPrices: "option", bundle: "option", shippingCost: "option", singleItem: "option", inventory: "option",
    hero: "image", images: "image", imageScan: "image", imageRights: "docs",
    notice: "notice",
    shipping: "ship",
  };
  const bySection = $derived.by(() => {
    const out: Record<string, { todo: string[]; check: string[] }> = {};
    for (const g of gate as GateItem[]) {
      const s = SECTION_OF[g.id] ?? "docs";
      out[s] ??= { todo: [], check: [] };
      if (!g.ok) out[s].todo.push(`${g.label} — ${g.why}`);
      else if (g.warn) out[s].check.push(`${g.label} — ${g.why}`);
    }
    return out;
  });
  const sec = (id: string) => bySection[id] ?? { todo: [], check: [] };
  const SECTION_ANCHOR: Record<string, string> = { basic: "w-basic", category: "w-category", option: "w-option", image: "w-image", notice: "w-notice", ship: "w-ship", docs: "w-docs" };
  /** 맨 위 '채울 것' — 등록을 막는 칸 전부 + 검수 화면 쪽 빈 칸 */
  const todoAll = $derived([...blockingMissing, ...(gate as GateItem[]).filter((g) => !g.ok).map((g) => ({ label: g.label, why: g.why, anchor: SECTION_ANCHOR[SECTION_OF[g.id] ?? "docs"]! }))]);
  function toggleExtra(url: string, on: boolean) {
    if (!form) return;
    form.extraImages = on ? [...new Set([...form.extraImages, url])].slice(0, MAX_EXTRA_IMAGES) : form.extraImages.filter((u) => u !== url);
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
    // 상표 판정도 검사와 함께 물은 로고로 새로 — 다시 불러오지 않아도 보이게(옛 서버면 그대로)
    prep = { ...prep, prepare: { ...prep.prepare, imageScan: res.scan, ...(res.trademark ? { trademark: res.trademark } : {}) } };
    form.claimAck = false;
    onscan?.();
  }
  function setTmAck(id: string, reason: string) {
    if (!form) return;
    form.trademarkAck = { ...form.trademarkAck, [id]: reason };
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
      ...(p.overseas ? { imageRightsAck: f.imageRightsAck === true } : {}),
      ...(Object.values(f.trademarkAck).some((r) => r.trim())
        ? { trademarkAck: Object.entries(f.trademarkAck).filter(([, r]) => r.trim()).map(([id, reason]) => ({ id, reason: reason.trim() })) }
        : {}),
      ...(f.generalProductName.trim() ? { generalProductName: f.generalProductName.trim() } : {}),
      ...(f.extraImages.length ? { extraImages: f.extraImages } : {}),
      ...(p.policy ? { policy: p.policy } : {}),
    });
    if (!result.ok) return result.reason;
    if (!result.created) {
      // 상표 거절 — 제출한 상품명으로 새로 걸린 항목도 이유 칸이 바로 뜨게 화면 판정에 얹는다(다시 불러오지 않아도 고칠 수 있게)
      const tmHits = result.trademarkHits ?? [];
      if (tmHits.length && prep?.ok) prep = { ...prep, prepare: { ...prep.prepare, trademark: mergeTrademarkHits(prep.prepare.trademark, tmHits) } };
      return `등록되지 않았습니다 — ${result.reason}`;
    }
    const warns = [result.listingWarning, result.costWarning, ...result.notes, result.logReason && `기록 실패 — ${result.logReason}`].filter(Boolean);
    await onregistered(
      `쿠팡 등록됨${o ? ` · 옵션 ${result.itemCount}개` : ""} · 상품ID ${result.sellerProductId ?? "미확인"} · ${result.requested ? "승인요청까지 — 승인되면 판매 노출" : "임시저장"}${warns.length ? ` · ${warns.join(" · ")}` : ""}`,
    );
    return null;
  }
</script>

{#snippet autoTag(source: string | null)}
  {#if source}<span class="auto-note"><span class="auto">자동</span> {source}</span>{/if}
{/snippet}

{#snippet contentTodo()}
  {#if extraMissing.length}
    <div class="todo-all soft" role="note">
      <p class="todo-title"><Icon name="alert" size={16} />상세페이지에 빠진 내용 {extraMissing.length}개 — 등록은 되지만 구매자가 찾는 정보입니다</p>
      <ul>{#each extraMissing as m (m.label + m.why)}<li><a href="#{m.anchor}">{m.label}</a> — {m.why}</li>{/each}</ul>
    </div>
  {/if}
{/snippet}

<section class="reg" aria-labelledby="reg-title">
  <div class="reg-head">
    <h3 id="reg-title">쿠팡 등록 정보 <span class="sub">쿠팡 Wing 상품 등록 칸 순서 · 고친 값은 이 초안에 저장됩니다</span></h3>
    {#if p && form}
      <span class="saved" role="status">
        {#if saveState.pending}저장 중…{:else if saveState.error}<span class="bad">저장 실패 — {saveState.error}</span>{:else if saveState.at}저장됨 {new Date(saveState.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}{:else if saved}저장된 입력을 불러옴{/if}
      </span>
      {#if saveState.note}<span class="saved-note" role="status">{saveState.note}</span>{/if}
    {/if}
  </div>

  {#if !p}
    <p class="fine">카테고리·상품정보제공고시·필수 구매옵션·인증 유형은 쿠팡에서, 재고·옵션·배송비는 도매꾹에서 불러옵니다(조회만 · 쿠팡에 쓰지 않음).{saved?.category ? ` 저장된 카테고리 ${saved.category.name ?? saved.category.code}로 불러옵니다.` : ""}</p>
    <div class="row">
      <Button kind="primary" busy={loading} busyLabel="불러오는 중…" onclick={() => void load(null)}>{saved ? "저장한 등록 정보 이어서 채우기" : "쿠팡 등록 정보 불러오기"}</Button>
    </div>
    {#if prep && !prep.ok}<p class="bad" role="alert">등록 정보를 불러오지 못했습니다 — {prep.reason}</p>{/if}
    {#if blockingMissing.length}
      <div class="todo-all" role="note">
        <p class="todo-title"><Icon name="alert" size={16} />등록을 막는 부족 {blockingMissing.length}개</p>
        <ul>{#each blockingMissing as m (m.why)}<li><a href="#{m.anchor}">{m.label}</a> — {m.why}</li>{/each}</ul>
      </div>
    {/if}
    {@render contentTodo()}
    {@render middle?.()}
    {@render after?.()}
  {:else if form}
    {@const f = form}
    {#if todoAll.length}
      <div class="todo-all" role="note" aria-label="채울 것">
        <p class="todo-title"><Icon name="alert" size={16} />채울 것 {todoAll.length}개 — 다 채우면 {canSubmit ? "등록할 수 있습니다" : "승인 뒤 등록할 수 있습니다"}</p>
        <ul>{#each todoAll as m, i (i)}<li><a href="#{m.anchor}">{m.label}</a> — {m.why}</li>{/each}</ul>
      </div>
    {:else}
      <p class="all-done" role="status"><Icon name="check" size={16} />등록에 필요한 칸을 다 채웠습니다{canSubmit ? "" : " — 승인하면 쿠팡에 보낼 수 있습니다"}</p>
    {/if}
    {#if leftOpen.length}
      <div class="todo-all soft" role="note" aria-label="직접 넣을 것">
        <p class="todo-title"><Icon name="alert" size={16} />직접 넣을 것 {leftOpen.length}개 — 자동 채우기가 근거를 찾지 못해 비워 둔 칸입니다(지어내지 않았습니다)</p>
        <ul>{#each leftOpen as l (l.field)}<li><b>{l.label}</b>{#if l.retry} <span class="retry">다시 시도</span>{/if} — {l.reason}</li>{/each}</ul>
      </div>
    {/if}
    {#if Object.keys(autoMarks).length}
      <p class="fine auto-sum">자동으로 채운 칸 {Object.keys(autoMarks).length}개 — 칸 아래 <span class="auto">자동</span> 표시에 출처가 있습니다. 고치면 표시가 사라집니다.</p>
    {/if}
    {@render contentTodo()}
    {#if disabled}<p class="bad">저장하지 않은 편집이 있습니다 — 편집을 저장하고 다시 승인하십시오</p>{/if}
    {#if previewError}<p class="bad" role="alert">등록 미리보기 실패 — {previewError}</p>{/if}

    <WingSection n={1} id="w-basic" title="기본 정보" hint="쿠팡 노출상품명 · 브랜드 · 제조사 · 모델명 · 원산지" todo={sec("basic").todo} check={sec("basic").check}>
      <div class="grid">
        <label class="f wide">
          <span>노출상품명 <span class="opt">필수 · 도매 원문을 쿠팡 규칙으로 다듬은 제안 — 확인하고 고치십시오</span></span>
          <input bind:value={f.title} maxlength="100" />
          <span class="opt">도매 원문: {p.titleCheck.supplier}{p.titleCheck.removed.length ? ` · 뺀 것: ${p.titleCheck.removed.join(" , ")}` : ""}</span>
        </label>
        <label class="f wide">
          <span>상품군 이름 <span class="opt">선택 · 색상·크기 같은 옵션 말 없이(예: 보스턴백) — 쿠팡 generalProductName</span></span>
          <input bind:value={f.generalProductName} maxlength="100" placeholder="비우면 보내지 않습니다" />
        </label>
        <label class="f"><span>브랜드 <span class="opt">없으면 비움</span></span><input bind:value={f.spec.brand} maxlength="100" /></label>
        <label class="f"><span>제조사 <span class="opt">쿠팡 제조사 칸 · 고시 제조자</span></span><input bind:value={f.spec.maker} maxlength="100" />{@render autoTag(autoNote("spec.maker", f.spec.maker))}</label>
        <label class="f"><span>모델명 <span class="opt">필수</span></span><input bind:value={f.spec.modelNo} maxlength="100" />{@render autoTag(autoNote("spec.modelNo", f.spec.modelNo))}</label>
        <label class="f"><span>원산지 <span class="opt">필수 · 국가 이름</span></span><input bind:value={f.spec.madeIn} maxlength="100" />{@render autoTag(autoNote("spec.madeIn", f.spec.madeIn))}</label>
      </div>
    </WingSection>

    <WingSection n={2} id="w-category" title="카테고리" todo={sec("category").todo} check={sec("category").check}>
      <label class="f">
        <span>카테고리 코드 <span class="opt">{f.categoryName ? `${f.categoryName} · ` : ""}{p.categorySource === "saved" ? "초안에 저장된 카테고리" : p.categorySource === "param" ? "직접 고른 카테고리" : "쿠팡 추천"}</span></span>
        <span class="inline">
          <input inputmode="numeric" bind:value={f.category} />
          <Button kind="secondary" busy={loading} busyLabel="불러오는 중…" disabled={f.category.trim() === (p.categoryCode ?? "")} onclick={() => void load(f.category.trim())}>이 카테고리로 다시 불러오기</Button>
        </span>
      </label>
      {#if f.categoryHow !== "human" && f.category.trim() === (p.categoryCode ?? "")}
        <div class="row">
          <Button kind="quiet" icon="check" onclick={() => (f.categoryHow = "human")}>이 카테고리가 맞습니다</Button>
          <span class="opt">확인하면 다음부터 다시 추천받지 않습니다</span>
        </div>
      {/if}
    </WingSection>

    <WingSection n={3} id="w-option" title="옵션 · 판매가" hint="필수 구매옵션은 쿠팡 단위와 함께(예: 수량 1개) · 값 하나는 30자까지" todo={sec("option").todo} check={sec("option").check}>
      <p class="fine">고객에게 무료배송으로 등록합니다. {p.source.shippingNote ?? "공급처 배송비는 판매 원가에 포함합니다"}{(p.source.shippingBasis?.supplierBearer ?? p.source.shippingBearer) === "C" ? " — 공급처 발주 시 선불 선택 또는 판매자 배송비 정산이 필요합니다" : ""}.</p>
      <div class="grid">
        <label class="f">
          <span>{f.options ? "기본 판매가(원)" : "판매가(원)"} <span class="opt">{p.priceRequired ? `직접 정하십시오 — ${p.priceRequired.why} · 참고 ${won(p.priceRequired.placeholder)}(그대로는 등록되지 않습니다)` : p.pricing?.salePrice ? `추천 판매가 ${won(p.pricing.salePrice)}` : `초안 권장 ${won(p.sellPrice)}`}{f.options ? " · 옵션 판매가 = 기본 판매가 + 추가금" : ""}</span></span>
          <!-- 0 = 아직 안 정함 — 빈 칸으로 보인다(0원이 값처럼 보이지 않게) -->
          <input type="number" min="1" step="10" value={f.sellPrice > 0 ? f.sellPrice : ""} oninput={(e) => (f.sellPrice = Math.max(0, Math.round(Number(e.currentTarget.value) || 0)))} placeholder={p.priceRequired ? "직접 입력" : ""} />
        </label>
        {#each p.meta?.mandatoryAttributes.filter((a) => a.name !== "모델명/품번" && !covered.has(a.name)) ?? [] as a (a.name)}
          <label class="f">
            <span>{a.name} <span class="opt">필수 구매옵션{a.hint ? ` · ${a.hint}` : ""}</span></span>
            <input bind:value={f.attrs[a.name]} maxlength="100" />
            {@render autoTag(autoNote(`attributes.${a.name}`, f.attrs[a.name]))}
            {#if p.options && f.options && a.name !== "수량"}
              <span class="opt">값 하나만 들어갑니다(모든 옵션 공통) — 옵션마다 다른 {a.name}이면 아래 옵션 표에서 단계 이름을 '{a.name}'(으)로 고르십시오</span>
            {/if}
          </label>
        {/each}
      </div>
      {#if p.pricing}
        {@const r = p.pricing}
        <details class="pricing" open={Boolean(r.salePrice)}>
          <summary>추천 판매가 근거 {r.salePrice ? `· ${won(r.salePrice)}` : "· 추천가 없음"}{r.minViablePrice ? ` · 최소 수익가 ${won(r.minViablePrice)}` : ""}</summary>
          <ul class="reasons">{#each r.reasons as x, i (i)}<li>{x}</li>{/each}</ul>
          {#if r.expected}
            <table class="breakdown">
              <tbody>
                {#each r.expected.lines as l (l.label)}<tr><th class="l">{l.label}</th><td class="num">{won(l.amount)}</td></tr>{/each}
                <tr class="sum"><th class="l">개당 이익(광고 전)</th><td class="num">{won(r.expected.margin)} · {pct(r.expected.marginRate)}</td></tr>
              </tbody>
            </table>
          {/if}
          <p class="fine">{r.position.label}</p>
          <p class="fine">정가 — {r.originalPriceNote}</p>
          <p class="fine">{r.ad.note}{r.ad.status === "assumed" && r.ad.marginAfterAd !== null ? ` · 광고 집행 시 개당 ${won(r.ad.marginAfterAd)}${r.ad.marginRateAfterAd !== null ? `(${pct(r.ad.marginRateAfterAd)})` : ""}` : ""}</p>
          <p class="fine">{r.returns.note} · 수수료 {r.fee.label}</p>
        </details>
      {/if}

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
            <p class="fine">{p.sellPrice > 0 ? `서버 판정 — 초안 권장가 ${won(p.sellPrice)} 기준` : "서버 판정 — 판매가 근거 없음(직접 정할 판매가로 다시 판정합니다)"}{f.sellPrice > 0 && p.sellPrice > 0 && f.sellPrice !== p.sellPrice ? ` · 입력 판매가 ${won(f.sellPrice)}는 최소마진가·최소 재판매가 아래가 아니라 판정을 그대로 둡니다` : ""}</p>
          {/if}
          <p class="fine">{p.sale.basisLabel}{sale.badge !== "추천" && gate.find((g) => g.id === "sellPrice")?.ok !== false ? " · 등록은 막지 않습니다 — 판매가를 확인하십시오" : ""}</p>
        </div>
      {/if}
      {#if costWarn}
        <p class="warnline" role="note"><Icon name="alert" size={16} />{costWarn}</p>
      {:else}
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
          <p class="fine">입력 판매가 {won(form.sellPrice)} · 수량 {qty}개 기준 마진 {won(liveOk.margin)} · {pct(liveOk.marginRate)} · 손익분기 {won(liveOk.breakEvenPrice)}{liveOk.minMarginPrice !== null ? ` · 최소마진가 ${won(liveOk.minMarginPrice)}` : ""}{feeWord}</p>
        {:else if p.margin}
          <p class="fine">초안 권장가 기준 마진 {won(p.margin.margin)} · {pct(p.margin.marginRate)} · 손익분기 {won(p.margin.breakEvenPrice)}(1개 기준 · 다시 계산 중)</p>
        {/if}
        {#if qty !== null && qty > 1}
          <p class="warnline" role="note"><Icon name="alert" size={16} />수량 {qty}개 묶음 — 한 주문에 {qty}개를 보냅니다. 시장 판매가 근거는 1개 기준이라 묶음 판매가는 아래 시장 근거의 묶음 원가표(시장 개당가 × N)와 비교하십시오</p>
        {/if}
      {/if}

      <details class="pricing">
        <summary>시장 근거 · 묶음 원가표</summary>
        <MarketEvidence
          evidence={p.marketEvidence}
          myPrice={f.sellPrice > 0 ? f.sellPrice : null}
          bundle={{ market: p.market, blocked: bundleBlocked, apply: applyBundle }}
          googleTitle={p.title}
        />
      </details>

      {#if p.options && f.options}
        {@const o = f.options}
        {@const resale = p.sale.resaleMinimum}
        <section class="opts" aria-labelledby="opt-title">
          <h5 id="opt-title">
            매입처 옵션 {p.options.items.length}개
            <span class="sub">고른 {o.picked.length}개가 쿠팡 한 상품의 아이템으로 올라갑니다(구매자가 상품 페이지에서 고른다 · 최대 {COUPANG_MAX_ITEMS}개)</span>
          </h5>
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
    </WingSection>

    <!-- 4 이미지 중 쿠팡 쪽 칸(대표이미지 규격 · 추가 이미지 · 사진 문구 검사) — 상세 사진 고르기는 검수 화면 칸(middle) -->
    <WingSection n={4} id="w-image" title="이미지 ① 대표·추가 이미지" hint="대표이미지와 추가 이미지(최대 9장)는 정사각형 · 500~5000px · 3MB · JPG/PNG" todo={sec("image").todo} check={sec("image").check}>
      {#if p.hero.warnings.length || p.hero.problems.length}
        <p class="fine"><a href={imgSrc(p.hero.url)} target="_blank" rel="noreferrer">대표이미지 원본 열기</a></p>
      {:else}
        <p class="fine">대표이미지 {p.hero.width ?? "?"}×{p.hero.height ?? "?"}px · 쿠팡 규격 통과</p>
      {/if}
      {#if p.registrationImages?.length === 0}<p class="bad">열리는 상세사진이 없습니다 — 아래 상세 사진을 다시 고르십시오</p>{/if}
      {#each p.imageWarnings ?? [] as warning (warning)}<p class="fine">{warning}</p>{/each}
      {#if (p.extraImageCheck ?? []).length}
        <fieldset class="checks">
          <legend>추가 이미지 <span class="opt">쿠팡 상품 사진 넘기기 칸 · {f.extraImages.length}/{MAX_EXTRA_IMAGES}장 · 규격에 맞는 사진만 고를 수 있습니다</span></legend>
          <ul class="extra">
            {#each p.extraImageCheck ?? [] as c (c.url)}
              <li>
                <label class="pic" class:off={!c.ok}>
                  <input type="checkbox" disabled={!c.ok || (!f.extraImages.includes(c.url) && f.extraImages.length >= MAX_EXTRA_IMAGES)} checked={f.extraImages.includes(c.url)} onchange={(e) => toggleExtra(c.url, e.currentTarget.checked)} />
                  <img src={imgSrc(c.url)} alt="" width="64" height="64" loading="lazy" decoding="async" />
                  {#if !c.ok}<span class="why-img">{c.why}</span>{/if}
                </label>
              </li>
            {/each}
          </ul>
          {#if !(p.extraImageCheck ?? []).some((c) => c.ok)}<p class="fine">규격에 맞는 사진이 없습니다 — 공급사 상세 사진은 세로로 길어 추가 이미지로 쓸 수 없습니다(대표이미지 한 장으로 등록됩니다)</p>{/if}
        </fieldset>
      {/if}
      <fieldset class="checks">
        <legend>사진 글자 읽기 · 문구 검사 <span class="opt">사진 속 "특허·99.9%·1위·타 쇼핑몰 연락처"를 찾고, 읽은 글자는 상세 내용 채우기의 원문이 됩니다</span></legend>
        <div class="row">
          <Button kind="secondary" busy={scanning} busyLabel="사진을 읽는 중… (수십 초~수 분)" onclick={() => void runScan()}>{p.imageScan ? "사진 다시 읽기" : "사진 글자 읽기"}</Button>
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
              <span>확인했습니다 — 증빙(특허번호·시험성적서·인증서)이 있거나, 문제 사진을 상세 사진에서 뺐습니다</span>
            </label>
          {/if}
        {/if}
      </fieldset>
    </WingSection>

    {@render middle?.()}

    <WingSection n={6} id="w-notice" title="상품정보제공고시" hint="카테고리에 맞는 고시 그룹을 고르고 필수 항목을 채웁니다 — 초안 사양에서 확인되는 값만 미리 넣습니다" todo={sec("notice").todo} check={sec("notice").check}>
      <label class="f">
        <span>고시 그룹</span>
        <select bind:value={f.noticeGroup}>
          <option value="">고르십시오</option>
          {#each p.meta?.noticeGroups ?? [] as g (g)}<option value={g}>{g}</option>{/each}
        </select>
        {@render autoTag(autoNote("notice.group", f.noticeGroup))}
      </label>
      {#if f.noticeGroup}
        <div class="grid">
          {#each selectedNoticeCategory(p, f)?.fields ?? [] as field (field.name)}
            {@const value = noticeInputs(p, f).find((entry) => entry.name === field.name)!}
            <label class="f wide">
              <span>{field.name} <span class="opt">{field.required ? "필수" : "선택"}{!value.content.trim() && field.required ? " · 비었음" : ""}</span></span>
              <input value={value.content} maxlength="1000" oninput={(event) => (f.noticeValues[field.name] = event.currentTarget.value)} />
              {@render autoTag(autoNote(`notice.values.${field.name}`, f.noticeValues[field.name]))}
            </label>
            {#if isDetailReference(value.content)}
              <label class="f wide">
                <span>{field.name} 내용이 표시된 사진 <span class="opt">확인 후 선택</span></span>
                {@render autoTag(autoNote(`notice.references.${field.name}`, f.noticeReferences[field.name]))}
                <select bind:value={f.noticeReferences[field.name]}>
                  <option value="">사진에서 내용을 확인하십시오</option>
                  {#each noticeImages(p) as image, i (image)}<option value={image}>사진 {i + 1}{image === p.hero.url ? " · 대표사진" : " · 상세사진"}</option>{/each}
                </select>
              </label>
              {#if value.referenceImage}<a href={imgSrc(value.referenceImage)} target="_blank" rel="noopener noreferrer">선택한 근거 사진 열기</a>{/if}
            {/if}
          {/each}
        </div>
      {/if}
    </WingSection>

    {@render after?.()}

    <WingSection n={8} id="w-ship" title="배송 · 반품 · A/S" hint="쿠팡에 보내는 값 그대로 — 상세페이지 안내 문구도 이 숫자로 씁니다" todo={sec("ship").todo} check={sec("ship").check}>
      <dl class="facts">
        <dt>배송비</dt><dd>무료배송(판매가에 포함)</dd>
        <dt>출고 소요일</dt><dd>{p.shipping.outboundDays}일 <span class="opt">{p.shipping.basis}</span></dd>
        {#if p.policy}
          <dt>반품 배송비</dt><dd>{won(p.policy.returnFee)} <span class="opt">편도</span></dd>
          <dt>반품 때 첫 배송비</dt><dd>{won(p.policy.initialFee)} <span class="opt">무료로 보낸 배송비 — 단순 변심 반품 때 고객 부담</span></dd>
          <dt>A/S·문의 연락처</dt><dd>{p.policy.phone ?? "쿠팡 반품지 연락처를 읽지 못했습니다 — 쿠팡 '판매자에게 문의하기'로만 안내합니다"}</dd>
        {:else}
          <dt>반품 비용</dt><dd class="bad">배송비 계산이 안 돼 숫자 없이 안내합니다</dd>
        {/if}
        <dt>제주 · 도서산간</dt><dd>{p.shipping.extraFee.jeju !== null || p.shipping.extraFee.islands !== null ? `공급사 추가 배송비 제주 ${won(p.shipping.extraFee.jeju)} · 도서산간 ${won(p.shipping.extraFee.islands)}` : "공급사 추가 배송비 정보 없음"}</dd>
        {#if p.overseas?.mode === "overseas_proxy"}
          <dt>개인정보 처리 위탁</dt><dd>{p.shipping.supplier ? `배송대행업체 ${p.shipping.supplier}` : "배송대행업체 이름 없음 — '배송대행업체'로만 적힙니다(SKU 화면에서 넣고 초안 다시 만들기)"}</dd>
        {:else if p.overseas}
          <dt>위탁 고지</dt><dd>없음 — 판매자가 수입해 국내 창고에서 직접 출고</dd>
        {:else}
          <dt>위탁 고지 수탁자</dt><dd>{p.shipping.supplier ?? "공급사 사업자명을 받지 못함 — '공급사'로만 적힙니다"}</dd>
        {/if}
      </dl>
      {#if p.overseas}
        {@const ov = p.overseas}
        <div class="ovs" aria-label="해외 매입 등록 값">
          <p class="ovs-title"><b>{SOURCING_MODE_LABEL[ov.mode]}</b> 등록 값 <span class="opt">{ov.platformLabel} {ov.itemId}</span></p>
          <dl class="facts">
            <dt>배송 방법</dt><dd>{ov.fields.deliveryMethod}{ov.fields.deliveryMethod === "AGENT_BUY" ? " (구매대행)" : " (일반배송)"}</dd>
            <dt>해외구매대행 여부</dt><dd>{ov.fields.overseasPurchased}</dd>
            <dt>개인통관고유부호</dt><dd>{ov.fields.pccNeeded === "true" ? "필수(pccNeeded \"true\") — 고객이 주문 때 입력" : "받지 않음"}</dd>
            <dt>판매자 상품코드</dt><dd>{ov.vendorSku ?? `못 만듦 — ${ov.vendorSkuError}`}</dd>
            <dt>1인 1일 구매 한도</dt><dd>{ov.maximumBuyForPerson === null ? `못 정함 — ${ov.buyLimitError}` : ov.maximumBuyForPerson === 0 ? "제한 없음" : `${ov.maximumBuyForPerson}건(소액면세 한도 안)`}</dd>
          </dl>
          {#if ov.notices.length}
            <p class="fine">상세페이지 안내(미리보기와 같은 문장):</p>
            <ul class="ovs-list">{#each ov.notices as line (line)}<li>{line}</li>{/each}{#if ov.consignment}<li>{ov.consignment}</li>{/if}</ul>
          {/if}
          <p class="fine">쿠팡 실호출로 확인하지 않은 것: {ov.unverified.join(" · ")}</p>
        </div>
      {/if}
    </WingSection>

    <WingSection n={9} id="w-docs" title="인증 · 구비서류 · 확인" todo={sec("docs").todo} check={sec("docs").check}>
      {#if p.overseas}
        <label class="check">
          <input type="checkbox" bind:checked={f.imageRightsAck} />
          <span>해외 상품 사진 사용권을 확인했습니다 — 직접 촬영했거나 판매처({p.overseas.platformLabel})의 허락을 받았습니다</span>
        </label>
      {/if}
      <div class="grid">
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
      </div>
      {#if (p.meta?.requiredDocuments ?? []).length}
        <p class="fine">구비서류(이 카테고리): {(p.meta?.requiredDocuments ?? []).map((d) => `${d.templateName}${d.required === "OPTIONAL" ? "(선택)" : ` (${d.required.replace("MANDATORY_", "").toLowerCase()} 때 필수)`}`).join(" · ")} — 서류 첨부는 아직 보내지 않습니다. 병행수입·배터리·성분 대상이면 Wing 에서 첨부하십시오.</p>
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
      {#if p.trademark}
        {@const tm = p.trademark}
        <fieldset class="checks">
          <legend>상표 <span class="opt">{tm.checked.photoImages ? `상품명·공급사 글·사진 글자 ${tm.checked.photoImages}장을 봤습니다` : "상품명·공급사 글만 봤습니다(사진 글자 미검사)"} · {tm.logo.note} · {tm.kipris.note}</span></legend>
          {#if tm.reason}<p class="bad"><b>판정 불가</b> {tm.reason}</p>{/if}
          {#each tm.hits.filter((h) => h.level) as h (h.id)}
            <div class="tm">
              <p class={h.level === "BLOCK" ? "bad" : h.level === "IP" ? "fine" : ""}><b>{h.level === "BLOCK" ? "차단" : h.level === "GATE" ? "확인 필요" : "호환 표기"} · {h.brand}</b> — {h.why}</p>
              <ul class="tm-ev">
                {#each h.evidence.filter((e) => e.confidence !== "low").slice(0, 4) as e, i (i)}
                  <li><span class="opt">{WHERE_WORD[e.where]}{e.compat ? " · 호환" : ""}</span> {e.snippet}{#if e.url} <a href={e.url} target="_blank" rel="noreferrer">사진 보기</a>{/if}</li>
                {/each}
              </ul>
              {#if h.level === "GATE"}
                <label class="f wide">
                  <span>확인한 이유 <span class="opt">{TRADEMARK_ACK_MIN}자 이상 — 정품 매입 증빙·권리자 허락·상표 아님 중 무엇인지 적으십시오</span></span>
                  <input value={f.trademarkAck[h.id] ?? ""} oninput={(e) => setTmAck(h.id, e.currentTarget.value)} maxlength="300" list="tm-ack-presets" />
                </label>
              {/if}
            </div>
          {/each}
          {#if tm.signals.length}<p class="fine">모조품 표기: {tm.signals.map((s) => `${s.label}(${WHERE_WORD[s.where]})`).join(", ")}</p>{/if}
          {#each tm.notes as n (n)}<p class="fine">{n}</p>{/each}
          {#if !tm.reason && !tm.hits.some((h) => h.level)}<p class="fine">사전에서 브랜드를 못 찾았습니다 — 사전에 없다고 안전하다는 뜻은 아닙니다</p>{/if}
          <datalist id="tm-ack-presets">{#each TRADEMARK_ACK_PRESETS as r (r)}<option value={r}></option>{/each}</datalist>
        </fieldset>
      {/if}
    </WingSection>

    <details class="pricing">
      <summary>등록 점검 전체 {gate.filter((g) => !g.ok).length ? `· 막힘 ${gate.filter((g) => !g.ok).length}` : "· 모두 통과"}</summary>
      <ul class="gate" aria-label="등록 게이트">
        {#each gate as g (g.id)}
          <li class:no={!g.ok} class:warn={g.ok && g.warn}>
            <span class="mark">{g.ok ? (g.warn ? "확인" : "통과") : "막힘"}</span>
            <b>{g.label}</b>
            <span class="why">{g.why}</span>
          </li>
        {/each}
      </ul>
    </details>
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

    {#if canSubmit}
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
    {:else}
      <p class="fine">쿠팡 등록은 승인된 초안만 합니다 — 칸을 다 채우고 위에서 승인하십시오. 고친 값은 저장돼 승인 뒤에도 그대로입니다.</p>
    {/if}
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
  .tm {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: var(--sp-1) 0;
    border-top: var(--line);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .tm p {
    margin: 0;
  }
  .tm-ev {
    margin: 0;
    padding-left: 18px;
    font-size: 12px;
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
  .reg-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px var(--sp-1);
  }
  .saved {
    margin-left: auto;
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
  /* 맨 위 '채울 것' — 등록을 막는 칸 전부를 한 곳에. 줄을 누르면 그 칸으로 간다 */
  .saved-note {
    flex-basis: 100%;
    color: var(--warn);
    font-size: var(--fs-aux);
  }
  .auto-note {
    color: var(--ink-2);
    font-size: var(--fs-aux);
  }
  .auto {
    display: inline-block;
    padding: 0 5px;
    border-radius: var(--radius-sm);
    background: var(--accent-tint);
    color: var(--accent-strong);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .retry {
    color: var(--warn);
    font-size: var(--fs-aux);
    font-weight: 700;
  }
  .auto-sum {
    margin: 0;
  }
  .todo-all {
    padding: 10px 12px;
    border-radius: var(--radius-md);
    background: var(--danger-tint);
    color: var(--danger);
    font-size: 13px;
  }
  .todo-all.soft {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .todo-title {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    margin: 0 0 6px;
    font-weight: 700;
  }
  .todo-all ul {
    margin: 0;
    padding-left: 18px;
  }
  .todo-all li + li {
    margin-top: 2px;
  }
  .todo-all a {
    color: inherit;
    font-weight: 600;
  }
  .all-done {
    display: flex;
    align-items: center;
    gap: var(--sp-icon);
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    background: var(--ok-tint);
    color: var(--ok);
    font-size: 13px;
    font-weight: 600;
  }
  h5 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  .pricing summary {
    min-height: 36px;
    display: flex;
    align-items: center;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .pricing summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .reasons {
    margin: 0 0 6px;
    padding-left: 18px;
    font-size: 13px;
    color: var(--ink-2);
  }
  table.breakdown {
    min-width: 0;
    max-width: 420px;
    margin-bottom: 6px;
  }
  table.breakdown th {
    color: var(--ink-2);
    font-size: 13px;
    font-weight: 400;
    white-space: normal;
  }
  table.breakdown tr.sum th,
  table.breakdown tr.sum td {
    font-weight: 700;
    color: var(--ink);
    border-top: var(--line-strong);
  }
  .ovs {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: var(--sp-1);
    padding: 10px 12px;
    border: var(--line);
    border-radius: var(--radius-sm);
  }
  .ovs-title {
    margin: 0;
    font-size: 13px;
  }
  .ovs-list {
    margin: 0;
    padding-inline-start: 18px;
    font-size: 12px;
    color: var(--ink-2);
  }
  .facts {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px var(--sp-2);
    margin: 0;
    font-size: 13px;
  }
  .facts dt {
    color: var(--ink-2);
  }
  .facts dd {
    margin: 0;
    min-width: 0;
  }
  .extra {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .extra .pic {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 72px;
    font-size: 11px;
    color: var(--ink-3);
    cursor: pointer;
  }
  .extra .pic input {
    position: absolute;
    top: 4px;
    left: 4px;
    width: 18px;
    height: 18px;
  }
  .extra .pic img {
    width: 72px;
    height: 72px;
    border-radius: var(--radius-sm);
    object-fit: cover;
  }
  .extra .pic.off img {
    opacity: 0.45;
  }
  .why-img {
    line-height: 1.3;
  }
  @media (max-width: 767.98px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .facts {
      grid-template-columns: minmax(0, 1fr);
    }
    .facts dd {
      margin-bottom: 4px;
    }
    .gate li {
      grid-template-columns: 40px minmax(0, 1fr);
    }
    .gate li .why {
      grid-column: 1 / -1;
    }
  }
</style>
