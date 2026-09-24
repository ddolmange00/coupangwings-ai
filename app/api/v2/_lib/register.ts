import type { RegisterPrepare, RegisterReq, SpecKey } from "@/ui/src/lib/api/contract/drafts";

/**
 * #33·#35 어댑터 — 옛 등록 라우트(app/api/products/prepare · create)의 응답을 v2 계약 모양으로 옮긴다. 순수 함수(시험 대상).
 * 🔴 판단(게이트)은 옛 라우트가 한다. 여기서는 모양만 바꾼다 — 같은 등록이 두 벌의 규칙으로 갈라지지 않게.
 */

const NOT_REQUIRED = "NOT_REQUIRED";
const SPEC_KEYS: readonly SpecKey[] = ["brand", "modelNo", "kcCert", "material", "color", "power", "size", "weight", "madeIn", "maker"];

/** 쿠팡 메타 certifications(키 구성 미확인 원본) → 고를 것. ProductRegistrar.tsx certOptions 와 같은 규칙 */
export function certOptions(raw: unknown[]): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const value = typeof o.certificationType === "string" ? o.certificationType.trim() : "";
    if (!value || value === NOT_REQUIRED) continue;
    const name = typeof o.name === "string" ? o.name : "";
    const required = typeof o.required === "string" ? o.required : "";
    out.push({ value, label: `${name || value}${required ? ` · ${required}` : ""}` });
  }
  return out;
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
  source: { priceSupply: number; priceDome: number; shippingFee: number; shippingBearer: string; inventory: number; apiModel: string; imageReusable: boolean; heroImage: string; categoryPath: string[] };
  vision: { spec?: unknown } | { error: string };
  meta: {
    mandatoryAttributes: { attributeTypeName: string; exposureStandard?: string; dataType?: string; basicUnit?: string }[];
    noticeGroups: string[];
    certifications: unknown[];
  } | null;
  margin: { margin: number; marginRate: number; grade: string; breakEvenPrice: number } | null;
  blockers: string[];
}

export function reshapePrepare(draftId: string, j: LegacyPrepare): RegisterPrepare {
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
      costPrice: j.market === "dome" ? j.source.priceDome : j.source.priceSupply,
      shippingFee: j.source.shippingFee,
      shippingBearer: j.source.shippingBearer,
      inventory: j.source.inventory,
      apiModel: j.source.apiModel,
      imageReusable: j.source.imageReusable,
      heroImage: j.source.heroImage,
      categoryPath: j.source.categoryPath ?? [],
    },
    spec: "spec" in j.vision ? pickSpec(j.vision.spec) : {},
    meta: j.meta
      ? {
          mandatoryAttributes: j.meta.mandatoryAttributes.map((a) => ({ name: a.attributeTypeName, hint: hint(a) })),
          noticeGroups: j.meta.noticeGroups,
          certifications: certOptions(j.meta.certifications),
        }
      : null,
    margin: j.margin,
    sellPrice: j.draft?.price.mid ?? 0,
    blockers: j.blockers ?? [],
  };
}

/** #35 본문 검사 — 모양만. 값의 옳고 그름(법무·필수옵션)은 create 라우트가 본다 */
export function parseRegister(body: unknown): { ok: true; req: RegisterReq } | { ok: false; reason: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "JSON 객체 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  const draftId = typeof b.draftId === "string" ? b.draftId.trim() : "";
  if (!draftId) return { ok: false, reason: "draftId 가 필요합니다 — 새 화면 등록은 검수한 초안만 올립니다" };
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
  return {
    ok: true,
    req: {
      draftId,
      categoryCode,
      sellPrice,
      spec: pickSpec(b.spec),
      attributes,
      certificationType: b.certificationType.trim() || NOT_REQUIRED,
      noticeGroup: b.noticeGroup.trim(),
      requestApproval: b.requestApproval,
    },
  };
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
