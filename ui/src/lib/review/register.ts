import type { RegisterPrepare, SpecKey } from "../api/contract/drafts";

/**
 * S8 등록 게이트 — 화면에서 먼저 막는 체크(ui/README.md S8 "등록 게이트 체크"). 순수 함수(시험 대상).
 * 🔴 서버(create 라우트)가 같은 것을 다시 막는다 — 여기 통과가 등록 보장이 아니다. 화면은 이유를 먼저 보여 줄 뿐.
 * 규칙은 app/products/new/ProductRegistrar.tsx canCreate 와 같다.
 */

export const NOT_REQUIRED = "NOT_REQUIRED";
/** "상세페이지 참조"류 — 인증·원산지에 넣으면 고시 위반(create 라우트 PLACEHOLDER 와 같다) */
export const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;

export interface RegisterForm {
  category: string;
  sellPrice: number;
  noticeGroup: string;
  certType: string;
  spec: Partial<Record<SpecKey, string>>;
  attrs: Record<string, string>;
  requestApproval: boolean;
}

export interface GateItem {
  id: string;
  label: string;
  ok: boolean;
  /** 막힌 이유(ok 면 확인된 사실) */
  why: string;
  /** 막지는 않지만 확인이 필요한 것 */
  warn?: boolean;
}

const filled = (v: string | undefined) => Boolean(v && v.trim());

type MandatoryAttr = NonNullable<RegisterPrepare["meta"]>["mandatoryAttributes"][number];

/**
 * 구매옵션 값 규격 — 서버 lib/coupangAttributes.ts normalizeAttributeValue 와 같은 규칙(최종 판정은 서버 create).
 * 쿠팡 문서: 값은 단위와 함께("200ml", 수량 "1개"). NUMBER 는 숫자만 넣으면 기본 단위를 붙이고, 단위는 usableUnits 중에서.
 * 고르는 칸(inputValues)은 목록 값만, 글자 칸은 값 하나(쉼표로 여러 값 = 옵션 상품이라 단일 상품 등록에 못 싣는다).
 */
export function normalizeAttr(raw: string, a: MandatoryAttr): { ok: true; value: string } | { ok: false; reason: string } {
  const value = raw.trim();
  if (!value) return { ok: false, reason: `${a.name} — 비었습니다` };
  if (a.inputValues.length > 0 && !a.inputValues.includes(value)) return { ok: false, reason: `${a.name} "${value}" — 쿠팡이 정한 값 중에서 고르십시오: ${a.inputValues.join(", ")}` };
  if (a.dataType === "NUMBER") {
    if (/^\d+(?:\.\d+)?$/.test(value)) return { ok: true, value: a.basicUnit ? `${value}${a.basicUnit}` : value };
    const m = /^(\d+(?:\.\d+)?)\s*(\S+)$/.exec(value);
    if (!m) return { ok: false, reason: `${a.name} "${value}" — 숫자와 단위로 넣으십시오(예: 1${a.basicUnit ?? "개"})` };
    const [, amount = "", unit = ""] = m;
    const allowed = a.usableUnits.length > 0 ? a.usableUnits : a.basicUnit ? [a.basicUnit] : [];
    if (allowed.length > 0 && !allowed.includes(unit)) return { ok: false, reason: `${a.name} "${value}" — 단위 '${unit}'는 쓸 수 없습니다. 쓸 수 있는 단위: ${allowed.join(", ")}` };
    return { ok: true, value: `${amount}${unit}` };
  }
  if (/[,，]/.test(value)) {
    return { ok: false, reason: `${a.name} "${value}" — 값이 여러 개입니다. 한 상품에는 ${a.name} 하나만(여러 ${a.name}은 옵션 상품으로 따로 올려야 하는데 이 앱은 아직 단일 상품만 올립니다)` };
  }
  return { ok: true, value };
}

/** 판매 한 건에 보내는 개수 — 구매옵션 수량 "N개" 면 N, 수량 칸이 없으면 1, 박스·세트처럼 개수로 못 바꾸면 null(서버 lib/coupangAttributes.ts unitsPerSale) */
export function unitsPerSale(p: RegisterPrepare, f: RegisterForm): number | null {
  const a = p.meta?.mandatoryAttributes.find((x) => x.name === "수량");
  if (!a) return 1;
  const n = normalizeAttr(f.attrs[a.name] ?? "", a);
  if (!n.ok) return null;
  const m = /^(\d+)개$/.exec(n.value);
  return m && Number(m[1]) >= 1 ? Number(m[1]) : null;
}

/** 등록 재료로 폼 시작값 — 필수옵션은 라벨이 정확히 같은 사양 칸만 미리 채운다(추측하지 않는다) */
const ATTR_PREFILL: Readonly<Record<string, SpecKey>> = { 모델명: "modelNo", "모델명/품번": "modelNo", 브랜드: "brand", 색상: "color", 재질: "material", 크기: "size", 무게: "weight" };

export function formFromPrepare(p: RegisterPrepare): RegisterForm {
  const attrs: Record<string, string> = {};
  for (const a of p.meta?.mandatoryAttributes ?? []) {
    const key = ATTR_PREFILL[a.name];
    const v = key ? p.spec[key] : undefined;
    if (v && v.trim()) attrs[a.name] = v.trim();
    // 수량은 1개 구성이 기본 — 비워 두면 사람이 최소 주문 수량 같은 다른 숫자를 넣기 쉽다(수량 = 한 건에 보내는 개수 · 원가 = 단가 × 수량)
    else if (a.name === "수량" && a.dataType === "NUMBER") attrs[a.name] = `1${a.basicUnit ?? "개"}`;
  }
  return {
    category: p.categoryCode ?? "",
    sellPrice: p.sellPrice,
    noticeGroup: p.meta?.noticeGroups[0] ?? "",
    certType: NOT_REQUIRED,
    spec: { ...p.spec },
    attrs,
    requestApproval: false,
  };
}

export function registerGate(p: RegisterPrepare, f: RegisterForm): GateItem[] {
  const mandatory = p.meta?.mandatoryAttributes ?? [];
  const missingAttrs = mandatory.filter((a) => (a.name === "모델명/품번" ? !filled(f.spec.modelNo) : !filled(f.attrs[a.name]))).map((a) => a.name);
  const badAttrs = mandatory
    .filter((a) => a.name !== "모델명/품번" && filled(f.attrs[a.name]))
    .map((a) => normalizeAttr(f.attrs[a.name]!, a))
    .flatMap((n) => (n.ok ? [] : [n.reason]));
  const sentAttrs = mandatory
    .filter((a) => a.name !== "모델명/품번")
    .map((a) => {
      const n = normalizeAttr(f.attrs[a.name] ?? "", a);
      return n.ok ? `${a.name} ${n.value}` : null;
    })
    .filter(Boolean);
  const kc = f.spec.kcCert?.trim() ?? "";
  const madeIn = f.spec.madeIn?.trim() ?? "";
  const categoryChanged = Boolean(p.categoryCode && f.category.trim() && f.category.trim() !== p.categoryCode);
  const certCount = p.meta?.certifications.length ?? 0;
  // 공급사 최소 재판매가보다 낮으면 create 라우트가 400 으로 거절한다 — 누르기 전에 막는다
  const resale = p.sale.resaleMinimum;
  const underResale = resale !== null && f.sellPrice > 0 && f.sellPrice < resale;
  const items: GateItem[] = [
    {
      id: "modelNo",
      label: "모델명",
      ok: filled(f.spec.modelNo),
      why: filled(f.spec.modelNo) ? f.spec.modelNo!.trim() : "모델명 확보 실패 — 초안·이미지·도매꾹에서 못 찾았습니다. 쿠팡 필수 항목이라 직접 넣으십시오",
    },
    {
      id: "sellPrice",
      label: "판매가",
      ok: Number.isInteger(f.sellPrice) && f.sellPrice > 0 && !underResale,
      why: !(f.sellPrice > 0)
        ? "판매가를 정하십시오"
        : underResale
          ? `공급사 최소 재판매가 ${resale.toLocaleString("ko-KR")}원 미만 — 등록이 거절됩니다`
          : `${f.sellPrice.toLocaleString("ko-KR")}원`,
    },
    {
      id: "category",
      label: "카테고리",
      ok: /^\d+$/.test(f.category.trim()) && !categoryChanged && p.meta !== null,
      why: !/^\d+$/.test(f.category.trim())
        ? (p.categoryPredictionError ?? "카테고리 코드를 넣으십시오")
        : categoryChanged
          ? "카테고리를 바꿨습니다 — 고시·필수옵션·인증을 새 카테고리로 다시 불러오십시오"
          : p.meta === null
            ? "카테고리 메타를 받지 못했습니다"
            : `${f.category}${p.predictedCategory?.id === f.category ? ` · ${p.predictedCategory.name}` : ""}`,
    },
    { id: "notice", label: "상품정보고시", ok: filled(f.noticeGroup), why: filled(f.noticeGroup) ? f.noticeGroup : "고시 그룹을 고르십시오" },
    {
      id: "attributes",
      label: "필수 구매옵션",
      ok: missingAttrs.length === 0 && badAttrs.length === 0,
      why: missingAttrs.length
        ? `비었음: ${missingAttrs.join(", ")} — 비운 채 등록하면 노출제한(MOTA_V2)`
        : badAttrs.length
          ? badAttrs.join(" / ")
          : mandatory.length
            ? `보내는 값: ${sentAttrs.join(" · ") || `${mandatory.length}개 채움`}`
            : "필수 옵션 없음",
    },
    {
      id: "cert",
      label: "인증 표기",
      ok: !PLACEHOLDER.test(kc) && !(kc && f.certType === NOT_REQUIRED) && !(f.certType !== NOT_REQUIRED && !kc),
      why: PLACEHOLDER.test(kc)
        ? "'상세페이지 참조'류는 넣을 수 없습니다 — 실제 인증번호"
        : kc && f.certType === NOT_REQUIRED
          ? "인증번호를 넣었으면 인증 유형을 고르십시오(허위 '인증대상 아님' 방지)"
          : f.certType !== NOT_REQUIRED && !kc
            ? "인증 유형을 골랐으면 KC 인증번호를 넣으십시오"
            : kc
              ? `${f.certType} · ${kc}`
              : certCount > 0
                ? "이 카테고리는 인증 항목이 있습니다 — 인증대상이 아닌지 확인하십시오"
                : "인증대상 아님",
      warn: !kc && certCount > 0,
    },
    { id: "madeIn", label: "원산지", ok: filled(madeIn) && !PLACEHOLDER.test(madeIn), why: !filled(madeIn) ? "원산지 표기 책임은 판매자에게 있습니다 — 반드시 입력" : PLACEHOLDER.test(madeIn) ? "'상세페이지 참조'류는 안 됩니다" : madeIn },
    { id: "inventory", label: "재고", ok: p.source.inventory > 0, why: `도매 재고 ${p.source.inventory.toLocaleString("ko-KR")}개${p.source.inventory > 0 ? "" : " — 품절 상품은 등록하지 않습니다"}` },
    { id: "images", label: "이미지 사용권", ok: p.source.imageReusable, why: p.source.imageReusable ? "공급사가 외부 마켓 사용 허용" : "공급사가 상세이미지 외부 사용을 허용하지 않았습니다 — 자체 이미지 필요" },
  ];
  return items;
}

export const canRegister = (items: readonly GateItem[]) => items.every((i) => i.ok);
