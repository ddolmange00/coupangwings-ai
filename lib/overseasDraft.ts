import type { GateHit } from "./legalGateView.ts";
import type { FeeChoice } from "./margin.ts";
import { SOURCE_LABEL, type SourceItem } from "./multiSource.ts";
import { FX_SOURCE_LABEL } from "./importCost.ts";
import { overseasLegalPath, type OverseasLegalBook, type OverseasLegalPath } from "./overseasLegal.ts";
import { assessOverseasOpportunity, type OverseasModeAssessment } from "./overseasOpportunity.ts";
import { draftFromOverseas, type DraftSection, type ProductDraft } from "./productDraft.ts";
import {
  SOURCING_MODE_LABEL,
  overseasVendorSku,
  type OverseasDraftInputs,
  type OverseasDraftSource,
  type OverseasLegalView,
  type OverseasMode,
  type OverseasSameInput,
} from "../ui/src/lib/api/contract/overseas.ts";

/**
 * 해외 초안 조립(CP-28 2단계) — 순수 함수(시험 대상). I/O(스냅샷·환율·수수료·법무 규칙표 읽기)는 라우트가 한다.
 * 흐름: 법무 경로(lib/overseasLegal.ts) → 방식별 원가·판정·추천가(lib/overseasOpportunity.ts) → 해외 매입 원문(overseas_json) → 초안(lib/productDraft.ts draftFromOverseas)
 *       → 사실 조각(대표이미지·상품 사진·검색어 — 지어내지 않는다) → 검수 메모.
 * 🔴 AI 문장 생성·이미지 판독·AI 검수는 돌리지 않는다(해외 상품 상세 수집이 없다) — 사람이 검수 화면에서 사양(모델명·원산지)과 문구를 채운다.
 */

/** 법무 판정 입력 상품명 — 국내 동일상품명(한국어)을 함께 넣는다(해외 원문은 중국어·영어라 한국어 규칙어에 안 걸린다).
 *  🔴 "구매대행" 단어는 뺀다 — gate-food-import 규칙이 그 단어에 걸린다(lib/overseasLegal.ts 머리말) */
export function overseasLegalName(sourceTitle: string, sameTitle: string | null | undefined, title?: string | null): string {
  return [title, sameTitle, sourceTitle].filter((x): x is string => Boolean(x && x.trim())).join(" ").replace(/구매\s*대행/g, " ").replace(/\s+/g, " ").trim();
}

export function legalView(p: OverseasLegalPath): OverseasLegalView {
  return {
    status: p.status,
    steps: p.steps,
    notice: p.notice,
    exemptRows: p.exemptRows,
    classificationNeeded: p.classificationNeeded,
    requiresCertNumber: p.requiresCertNumber,
    listClearanceExcluded: p.listClearanceExcluded,
  };
}

/**
 * 초안 단계에서 막을 법무 단계 — 막힘(blocked) 전부. 단 사입의 '인증번호 없음'(CERT 적중)은 초안에서는 막지 않는다:
 * 번호는 검수 화면 사양(KC 칸)에서 넣고, 등록(create)이 그 번호로 다시 판정해 없으면 막는다.
 */
export function draftBlockingSteps(mode: OverseasMode, path: OverseasLegalPath, hits: readonly GateHit[]): OverseasLegalPath["steps"] {
  const certIds = new Set(hits.filter((h) => h.level === "CERT").map((h) => h.id));
  return path.steps.filter((s) => s.status === "blocked" && !(mode === "overseas_stock" && certIds.has(s.hitId)));
}

export interface OverseasDraftInput {
  item: SourceItem;
  keyword: string;
  mode: OverseasMode;
  same: OverseasSameInput;
  inputs: OverseasDraftInputs;
  /** 카테고리 판매수수료(lib/fees.ts keywordCategoryFee) — 없으면 상한 */
  fee: FeeChoice | null;
  usdKrw: number | null;
  fxAsOf: string | null;
  /** 기존 합법성 게이트(lib/legalGate.ts judge) 결과 — 라우트가 overseasLegalName 으로 판정해 넘긴다 */
  verdict: { hits: GateHit[]; reason: string | null };
  /** 해외 법무 규칙표(lib/overseasLegalBook.ts) — null 이면 판정 불가로 막는다 */
  book: OverseasLegalBook | null;
  now?: () => Date;
}

export type OverseasDraftBuilt =
  | { ok: true; draft: ProductDraft; source: OverseasDraftSource; assessment: OverseasModeAssessment; sku: string; reviewNote: string }
  | { ok: false; reason: string; status: 400 | 422 };

const KNOWN_PLATFORMS = new Set(["1688", "temu", "aliexpress"]);

export function buildOverseasDraft(input: OverseasDraftInput): OverseasDraftBuilt {
  const { item, mode, same, inputs } = input;
  const platform = item.platform.toLowerCase();
  if (!KNOWN_PLATFORMS.has(platform)) return { ok: false, status: 400, reason: `해외 매입처는 1688 · temu · aliexpress 중 하나입니다 — ${item.platform}` };
  const code = overseasVendorSku(mode, platform, item.id);
  if (!code.ok) return { ok: false, status: 422, reason: code.reason };
  if (!item.image) return { ok: false, status: 422, reason: "상품 사진이 없는 스냅샷입니다 — 대표이미지 없이 등록할 수 없습니다" };

  // ① 법무 — 판정을 못 하면 막는다(모르면 통과가 아니다)
  if (input.verdict.reason) return { ok: false, status: 422, reason: `법무 판정 불가 — ${input.verdict.reason}` };
  if (!input.book) return { ok: false, status: 422, reason: "해외 법무 규칙표(legal_gates.json overseas)를 읽지 못했습니다 — 판정 전에는 초안을 만들지 않습니다" };
  const name = overseasLegalName(item.title, same.title);
  const path = overseasLegalPath(mode, input.verdict.hits, {
    name,
    categoryPath: item.category ? [item.category] : [],
    book: input.book,
    certNumbers: [],
    kcMarked: inputs.kcMarked,
    kcClassConfirmed: inputs.kcClass,
  });
  const blocking = draftBlockingSteps(mode, path, input.verdict.hits);
  if (blocking.length) return { ok: false, status: 422, reason: `법무 차단(${SOURCING_MODE_LABEL[mode]}) — ${blocking.map((s) => s.text).join(" / ")}` };

  // ② 방식별 원가·판정·추천가 — 운영자 입력 배송비가 있으면 스냅샷 값을 덮는다
  const priced: SourceItem = inputs.platformShipping != null ? { ...item, shippingPrice: inputs.platformShipping } : item;
  const opp = assessOverseasOpportunity(item, [], {
    platformShipping: inputs.platformShipping,
    fee: input.fee,
    same: { url: same.url, price: same.price, reviewCount: same.reviewCount, shippingFee: same.shippingFee, title: same.title },
    usdKrw: input.usdKrw,
    fxAsOf: input.fxAsOf,
    proxy: {
      forwarderKrw: inputs.forwarderKrw,
      unitsPerOrder: inputs.unitsPerOrder,
      shipFrom: "CN",
      listClearanceExcluded: path.listClearanceExcluded,
      taxBearer: inputs.taxBearer,
      vatBasis: inputs.vatBasis,
    },
    stock: {
      orderQty: inputs.orderQty,
      freightKrw: inputs.freightKrw,
      customsFeeKrw: inputs.customsFeeKrw,
      inboundKrw: inputs.inboundKrw,
      outboundShipKrw: inputs.outboundShipKrw,
    },
  });
  const a = opp.modes[mode];
  if (a.costKrw == null || !(a.costKrw > 0)) return { ok: false, status: 422, reason: `원가를 계산하지 못했습니다 — ${a.warnings[0] ?? "환율·상품가 없음"}` };
  if (mode === "overseas_proxy" && a.customerPaysTax) {
    return {
      ok: false,
      status: 422,
      reason: `주문 1건 상품가가 소액면세 한도(USD ${a.deMinimis?.limitUsd})를 넘어 구매자가 관·부가세를 따로 냅니다 — 주문 1건 개수를 줄이거나 '관부가세 포함 판매'로 바꾸거나 사입으로 만드십시오`,
    };
  }

  const fxRate = priced.fxRate ?? (priced.priceKrw && priced.priceMin > 0 ? priced.priceKrw / priced.priceMin : null);
  const source: OverseasDraftSource = {
    mode,
    platform,
    platformLabel: SOURCE_LABEL[item.platform] ?? item.platform,
    itemId: item.id,
    url: item.url || null,
    title: item.title,
    image: item.image || null,
    currency: item.currency,
    unitPrice: item.priceMin,
    platformShippingSnapshot: item.shippingPrice,
    moq: item.minOrderQty,
    seller: item.seller,
    shipFrom: "CN",
    fx: { rate: item.currency === "KRW" ? 1 : (fxRate ?? 0), usdKrw: input.usdKrw, source: FX_SOURCE_LABEL, asOf: input.fxAsOf ?? item.collectedAt ?? null },
    same,
    inputs,
    cost: {
      perSaleKrw: a.costKrw,
      shipBorneKrw: mode === "overseas_stock" ? Math.round(inputs.outboundShipKrw ?? 0) : 0,
      shippingMissing: a.breakdown.some((l) => l.inCost && l.tag === "미확인") || (mode === "overseas_stock" && inputs.outboundShipKrw == null),
      lines: a.breakdown,
      warnings: a.warnings,
      ...(a.deMinimis ? { deMinimis: a.deMinimis } : {}),
      ...(a.customerPaysTax !== undefined ? { customerPaysTax: a.customerPaysTax } : {}),
      ...(a.lot ? { lot: a.lot } : {}),
    },
    legal: legalView(path),
    collectedAt: (input.now ?? (() => new Date()))().toISOString(),
  };
  const draft = draftFromOverseas(source, input.keyword, { judge: a.judge, pricing: a.pricing }, input.now);
  if (!draft) return { ok: false, status: 422, reason: "초안 불가 — 판매가도 최소마진가도 정할 수 없습니다(원가 확인)" };
  draft.sections = overseasSections(source, input.keyword);
  return { ok: true, draft, source, assessment: a, sku: code.sku, reviewNote: overseasReviewNote(source, a, path) };
}

/**
 * 사실 조각만 — 대표이미지·상품 사진(스냅샷 사진 1장)·검색어(발견 키워드). 🔴 사양(모델명·원산지)은 지어내지 않는다:
 * 해외 판매처는 원산지·모델명을 주지 않고 출발국(CN)은 원산지가 아니다 — 렌더가 "상품 사양 없음"을 부족으로 올리고 사람이 채운다.
 */
export function overseasSections(source: OverseasDraftSource, keyword: string): DraftSection[] {
  const img = source.image ?? "";
  return [
    { kind: "image", heading: "대표이미지", body: img, from: "supply" },
    { kind: "image", heading: "상품 사진", body: img, from: "supply" },
    { kind: "seo", heading: "검색어", body: keyword, from: "generated" },
  ];
}

/** 검수 메모(review_notes) — 표식은 app/api/v2/_lib/drafts.ts reviewLines 규칙(🔴 막힘 · ⚠️ 경고 · · 참고) */
export function overseasReviewNote(source: OverseasDraftSource, a: OverseasModeAssessment, path: OverseasLegalPath): string {
  const lines: string[] = [];
  lines.push(`· 해외 ${SOURCING_MODE_LABEL[source.mode]} 초안 — 운영자가 붙인 국내 동일상품 기준 · AI 문장·판독·검수 없이 사람 검토로 보냄`);
  lines.push(`· 판정 ${a.judge.judgement} — ${a.judge.reason}`);
  if (a.pricing?.salePrice != null) lines.push(`→ 추천 판매가 ${a.pricing.salePrice.toLocaleString("ko-KR")}원`);
  else lines.push("⚠️ 추천 판매가 없음 — 판매가를 직접 정해야 등록됩니다");
  for (const s of path.steps) {
    if (s.status === "blocked") lines.push(`🔴 ${s.text}`);
    else if (s.status === "gate" || s.status === "notice") lines.push(`⚠️ ${s.text}`);
  }
  if (source.cost.shippingMissing) lines.push("🔴 원가 미입력 항목이 있어 원가가 하한입니다 — SKU 화면에서 입력하고 초안을 다시 만들어야 등록됩니다");
  if (source.mode === "overseas_stock" && !(source.inputs.stockQty && source.inputs.stockQty > 0)) lines.push("🔴 입고 수량 0 — 국내 창고에 들어온 재고가 있어야 등록합니다");
  if (source.mode === "overseas_proxy" && !source.inputs.forwarderName) lines.push("⚠️ 배송대행업체 이름이 없어 개인정보 처리 위탁 고지에 '배송대행업체'로만 적힙니다");
  lines.push("⚠️ 모델명·원산지·KC 를 사양에 직접 넣으십시오(해외 판매처는 주지 않습니다) · 사진 사용권을 확인하십시오");
  for (const w of a.warnings) lines.push(`· ${w}`);
  return lines.join("\n");
}
