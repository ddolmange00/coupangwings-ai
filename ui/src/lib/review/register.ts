import type { RegisterPrepare, SpecKey } from "../api/contract/drafts";
import { checkOptions, isAxis, normalizeAttr, type AttrMeta, type OptionRow } from "./attrs.ts";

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
  /** 판매 옵션 줄(줄마다 쿠팡 옵션 하나). 비었거나 1줄이면 단품 */
  options: OptionRow[];
  /** 줄마다 값이 달라지는 필수 구매옵션(예: 색상). 없으면 null */
  axis: string | null;
}

type MandatoryAttr = NonNullable<RegisterPrepare["meta"]>["mandatoryAttributes"][number];
export const attrMetaOf = (a: MandatoryAttr): AttrMeta => ({ name: a.name, dataType: a.dataType, inputType: a.inputType, inputValues: a.inputValues, basicUnit: a.basicUnit, usableUnits: a.usableUnits, exposed: a.exposed });

/** 옵션을 나눌 항목 기본값 — 색상 > 그 밖 구매자가 고르는 항목 */
export function defaultAxis(p: RegisterPrepare): string | null {
  const list = (p.meta?.mandatoryAttributes ?? []).filter((a) => a.name !== "모델명/품번");
  return list.find((a) => /색상|컬러/.test(a.name))?.name ?? list.find((a) => isAxis(attrMetaOf(a)))?.name ?? null;
}

/** 도매꾹 옵션 → 판매 옵션 줄(숨긴 옵션 뺌). 옵션이 1개 이하면 빈 목록(단품) */
export function optionRowsFrom(p: RegisterPrepare): OptionRow[] {
  const opts = (p.source.options ?? []).filter((o) => !o.hidden);
  if (opts.length < 2) return [];
  return opts.map((o) => ({ name: o.name, axisValue: o.name, priceDelta: o.delta }));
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

/** 등록 재료로 폼 시작값 — 필수옵션은 라벨이 정확히 같은 사양 칸만 미리 채운다(추측하지 않는다) */
const ATTR_PREFILL: Readonly<Record<string, SpecKey>> = { 모델명: "modelNo", "모델명/품번": "modelNo", 브랜드: "brand", 색상: "color", 재질: "material", 크기: "size", 무게: "weight" };

export function formFromPrepare(p: RegisterPrepare): RegisterForm {
  const attrs: Record<string, string> = {};
  for (const a of p.meta?.mandatoryAttributes ?? []) {
    const key = ATTR_PREFILL[a.name];
    const v = key ? p.spec[key] : undefined;
    if (v && v.trim()) attrs[a.name] = v.trim();
  }
  return {
    category: p.categoryCode ?? "",
    sellPrice: p.sellPrice,
    noticeGroup: p.meta?.noticeGroups[0] ?? "",
    certType: NOT_REQUIRED,
    spec: { ...p.spec },
    attrs,
    requestApproval: false,
    options: optionRowsFrom(p),
    axis: defaultAxis(p),
  };
}

/** 여러 줄 옵션인가(1줄이면 단품과 같다) */
export const multiOption = (f: RegisterForm) => f.options.length > 1;

export function registerGate(p: RegisterPrepare, f: RegisterForm): GateItem[] {
  const mandatory = p.meta?.mandatoryAttributes ?? [];
  const byRows = (name: string) => multiOption(f) && f.axis === name;
  const missingAttrs = mandatory.filter((a) => (a.name === "모델명/품번" ? !filled(f.spec.modelNo) : !byRows(a.name) && !filled(f.attrs[a.name]))).map((a) => a.name);
  // 값 규칙(단위·선택지·한 칸 한 값) — 서버와 같은 파일(attrs.ts)
  const badAttrs = mandatory
    .filter((a) => a.name !== "모델명/품번" && !byRows(a.name) && filled(f.attrs[a.name]))
    .map((a) => normalizeAttr(attrMetaOf(a), f.attrs[a.name] ?? ""))
    .flatMap((r) => (r.ok ? [] : [r.reason]));
  const axisAttr = mandatory.find((a) => a.name === f.axis);
  const optionProblems = multiOption(f) ? checkOptions(axisAttr ? attrMetaOf(axisAttr) : f.axis ? { name: f.axis } : null, f.options) : [];
  const unreadOptions = p.source.optionCount > 1 && p.source.options === null && !multiOption(f);
  const kc = f.spec.kcCert?.trim() ?? "";
  const madeIn = f.spec.madeIn?.trim() ?? "";
  const categoryChanged = Boolean(p.categoryCode && f.category.trim() && f.category.trim() !== p.categoryCode);
  const certCount = p.meta?.certifications.length ?? 0;
  const items: GateItem[] = [
    { id: "modelNo", label: "모델명", ok: filled(f.spec.modelNo), why: filled(f.spec.modelNo) ? f.spec.modelNo!.trim() : "쿠팡 필수 항목입니다" },
    { id: "sellPrice", label: "판매가", ok: Number.isInteger(f.sellPrice) && f.sellPrice > 0, why: f.sellPrice > 0 ? `${f.sellPrice.toLocaleString("ko-KR")}원` : "판매가를 정하십시오" },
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
            ? `${mandatory.length}개 채움`
            : "필수 옵션 없음",
    },
    {
      id: "options",
      label: "판매 옵션",
      ok: optionProblems.length === 0 && !(multiOption(f) && !f.axis),
      why: multiOption(f)
        ? !f.axis
          ? "줄마다 달라지는 항목(예: 색상)을 고르십시오"
          : optionProblems.length
            ? optionProblems.join(" / ")
            : `${f.options.length}개 옵션 — 줄마다 ${f.axis} 값이 다른 쿠팡 옵션 하나씩`
        : unreadOptions
          ? `도매꾹 옵션 ${p.source.optionCount}개를 읽지 못했습니다 — 한 가지만 팔면 단품 그대로, 여러 개면 줄을 나누십시오`
          : "단품(옵션 하나)",
      warn: unreadOptions,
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
