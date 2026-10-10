import type { RegisterPrepare, RegisterReq, SpecKey, SupplyOptions } from "@/ui/src/lib/api/contract/drafts";
import { judgeDraftSale, type ProductDraft } from "../../../../lib/productDraft.ts";
import { isUsableModel } from "../../../../lib/domeggook.ts";
import { draftMarketEvidence, type SideInput } from "./marketEvidence.ts";
import { certificationOptions, type NoticeCategory, type NoticeInput } from "../../../../ui/src/lib/api/contract/productNotices.ts";

/**
 * #33·#35 어댑터 — 옛 등록 라우트(app/api/products/prepare · create)의 응답을 v2 계약 모양으로 옮긴다. 순수 함수(시험 대상).
 * 🔴 판단(게이트)은 옛 라우트가 한다. 여기서는 모양만 바꾼다 — 같은 등록이 두 벌의 규칙으로 갈라지지 않게.
 */

const NOT_REQUIRED = "NOT_REQUIRED";
const SPEC_KEYS: readonly SpecKey[] = ["brand", "modelNo", "kcCert", "material", "color", "power", "size", "weight", "madeIn", "maker"];

/** 쿠팡 메타 certifications(키 구성 미확인 원본) → 고를 것. ProductRegistrar.tsx certOptions 와 같은 규칙 */
export const certOptions = certificationOptions;

/** 초안 사양에 모델명이 없고 도매꾹이 쓸 만한 모델명을 주면 그 값으로 채운다(사람이 등록 화면에서 고칠 수 있다) */
function withApiModel(spec: Partial<Record<SpecKey, string>>, apiModel: string): Partial<Record<SpecKey, string>> {
  return spec.modelNo || !isUsableModel(apiModel) ? spec : { ...spec, modelNo: apiModel.trim() };
}

function pickSpec(raw: unknown): Partial<Record<SpecKey, string>> {
  const out: Partial<Record<SpecKey, string>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of SPEC_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "string" && v.trim()) out[k] = v;
  }
  return out;
}

interface LegacyPrepare {
  no: string;
  market: "supply" | "dome";
  title: string;
  categoryCode: string | null;
  predictedCategory: { id: string; name: string } | null;
  categoryPredictionError: string | null;
  draft: { id: string; price: { mid: number } } | null;
  /** resaleMinimum = 도매꾹 상세 공급사 최소 재판매가 그대로(0 = 미설정) */
  source: { costPrice: number; costNote: string | null; priceSupply: number; priceDome: number; resaleMinimum: number; shippingFee: number; shippingBearer: string; shippingError?: string | null; shippingNote?: string | null; shippingBasis?: RegisterPrepare["source"]["shippingBasis"]; shippingByUnits?: RegisterPrepare["source"]["shippingByUnits"]; inventory: number; domeMoq?: number; apiModel: string; imageReusable: boolean; heroImage: string; categoryPath: string[] };
  vision: { spec?: unknown } | { error: string };
  meta: {
    mandatoryAttributes: { attributeTypeName: string; exposureStandard?: string; dataType?: string; basicUnit?: string; usableUnits?: string[]; inputValues?: string[] }[];
    noticeGroups: string[];
    noticeCategories?: NoticeCategory[];
    certifications: unknown[];
  } | null;
  margin: { margin: number; marginRate: number; grade: string; breakEvenPrice: number } | null;
  blockers: string[];
  /** 매입처 옵션(lib/domeggook.ts parseSupplyOptions 그대로) · 못 읽은 사유 */
  options: SupplyOptions | null;
  optionsError: string | null;
}

/** 옛 prepare 에서 옮기는 몫 — 상품명·법무·대표이미지·이미지 문구 검사는 v2 prepare 라우트가 따로 채운다(외부 조회·DB 읽기) */
export type PreparedCore = Omit<RegisterPrepare, "titleCheck" | "legal" | "hero" | "imageScan" | "shipping">;

/** 시장 근거 패널의 위탁·사입 두 칸 재료 — 라우트가 도매꾹 두 시장 상세를 읽어 넘긴다(한 시장은 옛 prepare 가 이미 읽은 것) */
export interface PrepareMarketInput {
  got: { supply: SideInput; dome: SideInput };
  /** 사입 출고 택배비(설정 lib/settings.ts outboundShippingFee) */
  outboundShippingFee: number;
}

/**
 * @param draft 등록할 초안(v2 라우트가 읽은 것) — 판매가 근거·판정을 지금 도매꾹 원가로 다시 낸다(lib/productDraft.ts judgeDraftSale).
 * @param market 시장 근거 패널의 두 시장 상세·출고 택배비(app/api/v2/_lib/marketEvidence.ts draftMarketEvidence)
 */
export function reshapePrepare(
  draftId: string,
  j: LegacyPrepare,
  draft: Pick<ProductDraft, "supplySource" | "priceBasis" | "price" | "evidence" | "title" | "keyword">,
  market: PrepareMarketInput,
): PreparedCore {
  // 공급사 최소 재판매가는 지금 도매꾹 값으로 판정에 넣는다(0 = 미설정 → null). 등록(create)이 같은 값으로 판매가를 거절한다.
  const resaleMinimum = j.source.resaleMinimum > 0 ? j.source.resaleMinimum : null;
  const decision = judgeDraftSale(draft, {
    cost: !j.source.shippingError && j.source.costPrice > 0 ? j.source.costPrice : null,
    costNote: j.source.shippingError || j.source.costNote,
    shippingFee: j.source.shippingFee,
    shippingBearer: j.source.shippingBearer,
    resaleMinimum,
  });
  // 초안 가격 자체가 판매가 근거가 아닐 때(floor 최소마진가 임시값 · pool 옛 키워드 표본가)만 그 문구 — 그 밖의 판매가 미상은
  // judgeSale 근거 문구가 정확한 사유다(예: "동일상품 …원은 판매 흔적 없음 — 등록가일 뿐"). 시장 근거 패널도 같은 문구를 받는다.
  const basisLabel =
    decision.basis === "unknown" && (draft.priceBasis === "floor" || draft.priceBasis === "pool")
      ? `판매가 미상 — 초안 가격은 판매가 근거가 아닙니다(${draft.priceBasis === "floor" ? "최소마진가 임시값" : "옛 키워드 표본가"}) · 판매가를 직접 정하십시오`
      : decision.basisLabel;
  const hint = (a: NonNullable<LegacyPrepare["meta"]>["mandatoryAttributes"][number]) =>
    [a.exposureStandard, a.dataType, a.basicUnit && `단위 ${a.basicUnit}`].filter(Boolean).join(" · ") || null;
  return {
    draftId,
    no: j.no,
    market: j.market,
    title: j.title,
    categoryCode: j.categoryCode,
    predictedCategory: j.predictedCategory,
    categoryPredictionError: j.categoryPredictionError,
    source: {
      // 🔴 원가는 옛 prepare 가 lib/margin.ts purchaseCost 로 낸 값 그대로 — 여기서 시장별로 다시 고르지 않는다
      costPrice: j.source.costPrice,
      costNote: j.source.costNote,
      shippingFee: j.source.shippingFee,
      shippingBearer: j.source.shippingBearer,
      shippingError: j.source.shippingError ?? null,
      shippingNote: j.source.shippingNote ?? null,
      ...(j.source.shippingBasis ? { shippingBasis: j.source.shippingBasis } : {}),
      ...(j.source.shippingByUnits ? { shippingByUnits: j.source.shippingByUnits } : {}),
      inventory: j.source.inventory,
      // 원가 내역 — 위탁(도매매) 공급가 · 사입(도매꾹) 공급가·최소 주문 수량. 화면이 어느 시장 값으로 원가를 셌는지 보인다
      priceSupply: j.source.priceSupply,
      priceDome: j.source.priceDome,
      domeMoq: j.source.domeMoq ?? null,
      apiModel: j.source.apiModel,
      imageReusable: j.source.imageReusable,
      heroImage: j.source.heroImage,
      categoryPath: j.source.categoryPath ?? [],
    },
    spec: withApiModel("spec" in j.vision ? pickSpec(j.vision.spec) : {}, j.source.apiModel),
    meta: j.meta
      ? {
          mandatoryAttributes: j.meta.mandatoryAttributes.map((a) => ({
            name: a.attributeTypeName,
            hint: hint(a),
            dataType: a.dataType ?? null,
            basicUnit: a.basicUnit && a.basicUnit !== "없음" ? a.basicUnit : null,
            usableUnits: a.usableUnits ?? [],
            inputValues: a.inputValues ?? [],
          })),
          noticeGroups: j.meta.noticeGroups,
          noticeCategories: j.meta.noticeCategories ?? [],
          certifications: certOptions(j.meta.certifications),
        }
      : null,
    margin: j.margin,
    sellPrice: j.draft?.price.mid ?? 0,
    sale: {
      basis: decision.basis,
      basisLabel,
      minMarginPrice: decision.minMarginPrice,
      minMarginRate: decision.minMarginRate,
      // 공급사 최소 재판매가 — 판매가 하한(이 아래는 등록 거절). 미설정·0 이면 null
      resaleMinimum: decision.resaleMinimum,
      judgement: decision.judgement,
      reason: decision.reason,
    },
    blockers: j.blockers ?? [],
    // 옵션은 옛 prepare 가 도매꾹 상세에서 읽은 것 그대로 — 여기서 거르거나 고치지 않는다(판매 가능·숨김·재고 판정은 create 가 다시 본다)
    options: j.options,
    optionsError: j.optionsError,
    // 시장 근거 — 판정은 위 sale 과 같은 결정. 위탁·사입 칸은 라우트가 읽은 두 시장 상세로
    marketEvidence: draftMarketEvidence({
      no: j.no,
      sourceTitle: draft.evidence.sourceTitle ?? draft.title,
      keyword: draft.keyword,
      cost: j.source.costPrice,
      market: j.market,
      evidence: draft.evidence,
      decision,
      basisLabel,
      myPrice: j.draft?.price.mid ?? null,
      supply: market,
      supplyNote: null,
    }),
  };
}

/** #35 본문 검사 — 모양만. 값의 옳고 그름(법무·필수옵션)은 create 라우트가 본다 */
export function parseRegister(body: unknown): { ok: true; req: RegisterReq } | { ok: false; reason: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "JSON 객체 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  const draftId = typeof b.draftId === "string" ? b.draftId.trim() : "";
  if (!draftId) return { ok: false, reason: "draftId 가 필요합니다 — 새 화면 등록은 검수한 초안만 올립니다" };
  if (typeof b.previewDigest !== "string" || !/^[a-f0-9]{64}$/.test(b.previewDigest)) return { ok: false, reason: "현재 등록 입력의 미리보기를 먼저 확인하십시오(previewDigest 필요)" };
  if (!Array.isArray(b.notices) || b.notices.length > 100) return { ok: false, reason: "notices(상품정보고시 값) 배열이 필요합니다" };
  const notices: NoticeInput[] = [];
  for (const raw of b.notices) {
    const n = raw as Record<string, unknown> | null;
    if (!n || typeof n.name !== "string" || typeof n.content !== "string" || n.content.length > 1000 || (n.referenceImage !== undefined && typeof n.referenceImage !== "string")) return { ok: false, reason: "고시 항목은 name·content 글자와 선택 referenceImage URL이어야 합니다(내용 1000자 이하)" };
    notices.push({ name: n.name, content: n.content.trim(), ...(typeof n.referenceImage === "string" ? { referenceImage: n.referenceImage } : {}) });
  }
  const categoryCode = Number(b.categoryCode);
  if (!Number.isInteger(categoryCode) || categoryCode <= 0) return { ok: false, reason: "categoryCode 는 양의 정수여야 합니다" };
  const sellPrice = Number(b.sellPrice);
  if (!Number.isInteger(sellPrice) || sellPrice <= 0 || sellPrice > 100_000_000) return { ok: false, reason: "sellPrice 는 1~100,000,000 원 정수여야 합니다" };
  if (typeof b.noticeGroup !== "string" || !b.noticeGroup.trim()) return { ok: false, reason: "noticeGroup(상품정보고시 그룹)이 필요합니다" };
  if (typeof b.certificationType !== "string") return { ok: false, reason: "certificationType 이 필요합니다(인증대상 아님이면 NOT_REQUIRED)" };
  if (typeof b.requestApproval !== "boolean") return { ok: false, reason: "requestApproval 은 true(승인요청까지)·false(임시저장) 중 하나여야 합니다" };
  const attributes: RegisterReq["attributes"] = [];
  if (b.attributes !== undefined) {
    if (!Array.isArray(b.attributes)) return { ok: false, reason: "attributes 는 배열이어야 합니다" };
    for (const a of b.attributes) {
      const o = a as Record<string, unknown>;
      if (typeof o?.attributeTypeName !== "string" || typeof o.attributeValueName !== "string") return { ok: false, reason: "attributes 항목은 { attributeTypeName, attributeValueName } 글자여야 합니다" };
      attributes.push({ attributeTypeName: o.attributeTypeName, attributeValueName: o.attributeValueName });
    }
  }
  const options = parseOptions(b.options);
  // 묶음(옵션 없는 상품) — { units 1~100, sellPrice 정수 }[] · 개수가 겹치면 안 된다
  let bundles: NonNullable<RegisterReq["bundles"]> | undefined;
  if (b.bundles !== undefined) {
    if (!Array.isArray(b.bundles) || b.bundles.length === 0 || b.bundles.length > MAX_ITEMS) return { ok: false, reason: `bundles 는 1~${MAX_ITEMS}개 배열이어야 합니다` };
    const seenUnits = new Set<number>();
    bundles = [];
    for (const raw of b.bundles) {
      const x = (raw ?? {}) as Record<string, unknown>;
      const units = x.units;
      const sellPrice = x.sellPrice;
      if (typeof units !== "number" || !Number.isInteger(units) || units < 1 || units > 100) return { ok: false, reason: "bundles 의 units(묶음 개수)는 1~100 정수여야 합니다" };
      if (typeof sellPrice !== "number" || !Number.isInteger(sellPrice) || sellPrice < 1 || sellPrice > 100_000_000) return { ok: false, reason: `${units}개 묶음 sellPrice 는 1~100,000,000 원 정수여야 합니다` };
      if (seenUnits.has(units)) return { ok: false, reason: `bundles 에 ${units}개 묶음이 두 번 있습니다` };
      seenUnits.add(units);
      bundles.push({ units, sellPrice });
    }
    if (b.options !== undefined) return { ok: false, reason: "옵션 상품의 묶음은 options.items[].units 로 보냅니다(bundles 와 같이 보낼 수 없습니다)" };
  }
  if (options !== undefined && !options.ok) return { ok: false, reason: options.reason };
  // 상품명은 화면이 늘 보낸다(제안을 채운 입력 칸) — 쿠팡 규칙 검사는 create 가 한다
  const title = typeof b.title === "string" ? b.title.trim() : "";
  if (!title) return { ok: false, reason: "title(쿠팡 상품명)이 필요합니다 — 등록 화면의 상품명 칸을 확인하십시오" };
  if (b.legalAck !== undefined && (!Array.isArray(b.legalAck) || b.legalAck.some((x) => typeof x !== "string"))) {
    return { ok: false, reason: "legalAck 는 확인한 법무 항목 id 글자 배열이어야 합니다" };
  }
  if (b.certExemptReason !== undefined && typeof b.certExemptReason !== "string") return { ok: false, reason: "certExemptReason 은 글자여야 합니다" };
  if (b.claimAck !== undefined && typeof b.claimAck !== "boolean") return { ok: false, reason: "claimAck 는 true·false 여야 합니다" };
  return {
    ok: true,
    req: {
      draftId,
      previewDigest: b.previewDigest,
      notices,
      categoryCode,
      sellPrice,
      spec: pickSpec(b.spec),
      attributes,
      ...(options ? { options: options.value } : {}),
      ...(bundles ? { bundles } : {}),
      certificationType: b.certificationType.trim() || NOT_REQUIRED,
      noticeGroup: b.noticeGroup.trim(),
      requestApproval: b.requestApproval,
      title,
      legalAck: Array.isArray(b.legalAck) ? (b.legalAck as string[]) : [],
      certExemptReason: typeof b.certExemptReason === "string" ? b.certExemptReason.trim() : "",
      claimAck: b.claimAck === true,
    },
  };
}

/** 쿠팡 한 상품의 아이템(옵션) 상한 — 쿠팡 상품 생성 API 문서 items 최대 200개 */
const MAX_ITEMS = 200;

/**
 * 옵션 등록 본문 — 모양만 본다(없으면 undefined = 아이템 1개 옛 방식). 키가 도매꾹에 있는지·판매 가능·재고는 create 가 상세를 다시 읽어 본다.
 */
function parseOptions(raw: unknown): { ok: true; value: NonNullable<RegisterReq["options"]> } | { ok: false; reason: string } | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "options 는 { items, setAttributes } 객체여야 합니다" };
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.items) || o.items.length < 1 || o.items.length > MAX_ITEMS) {
    return { ok: false, reason: `options.items 는 1~${MAX_ITEMS}개 배열이어야 합니다(쿠팡 한 상품 아이템 최대 ${MAX_ITEMS}개)` };
  }
  const items: NonNullable<RegisterReq["options"]>["items"] = [];
  const seen = new Set<string>();
  for (const it of o.items) {
    const x = (it ?? {}) as Record<string, unknown>;
    const key = typeof x.key === "string" ? x.key.trim() : "";
    if (!key) return { ok: false, reason: "options.items 항목마다 key(도매꾹 조합 키) 글자가 필요합니다" };
    // 묶음이면 같은 키가 개수별로 여러 번 온다 — 키·개수 쌍이 겹치면 안 된다
    const units = x.units;
    if (units !== undefined && (typeof units !== "number" || !Number.isInteger(units) || units < 1 || units > 100)) {
      return { ok: false, reason: `옵션 ${key} 의 units(묶음 개수)는 1~100 정수여야 합니다` };
    }
    const id = units === undefined ? key : `${key}@${units}`;
    if (seen.has(id)) return { ok: false, reason: `options.items 에 같은 옵션이 두 번 있습니다 — ${id}` };
    seen.add(id);
    const sellPrice = x.sellPrice;
    if (typeof sellPrice !== "number" || !Number.isInteger(sellPrice) || sellPrice < 1 || sellPrice > 100_000_000) {
      return { ok: false, reason: `옵션 ${key} 의 sellPrice 는 1~100,000,000 원 정수여야 합니다` };
    }
    const label = typeof x.label === "string" ? x.label.trim() : "";
    if (!label) return { ok: false, reason: `옵션 ${key} 의 label(고를 때 본 조합 이름)이 필요합니다 — 서버가 지금 옵션과 대조합니다` };
    items.push(units === undefined ? { key, label, sellPrice } : { key, label, sellPrice, units });
  }
  if (!Array.isArray(o.setAttributes) || o.setAttributes.length === 0) {
    return { ok: false, reason: "options.setAttributes(옵션 단계마다 쿠팡 구매옵션 이름)가 비어 있지 않은 배열이어야 합니다" };
  }
  const setAttributes: string[] = [];
  for (const n of o.setAttributes) {
    if (typeof n !== "string" || !n.trim()) return { ok: false, reason: "options.setAttributes 항목은 비어 있지 않은 글자여야 합니다" };
    setAttributes.push(n.trim());
  }
  return { ok: true, value: { items, setAttributes } };
}

/** create 라우트의 실패 응답 → 거절 결과 */
export function rejection(status: number, j: Record<string, unknown>) {
  return {
    created: false as const,
    reason: typeof j.error === "string" ? j.error : `등록 라우트가 사유 없이 실패했습니다 — HTTP ${status}`,
    field: typeof j.field === "string" ? j.field : null,
    missing: Array.isArray(j.missing) ? j.missing.filter((m): m is string => typeof m === "string") : [],
    payload: j.payload ?? null,
    httpStatus: status,
  };
}
