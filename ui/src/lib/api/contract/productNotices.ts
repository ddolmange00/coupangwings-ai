/** 카테고리 메타를 보존하는 고시·인증 계약. 서버와 화면이 같은 필수값 규칙을 사용한다. */
export interface NoticeCategory {
  name: string;
  fields: { name: string; required: boolean }[];
}
export interface NoticeInput { name: string; content: string; referenceImage?: string }
export interface CertificationOption { value: string; label: string; dataType?: string | null; required?: string | null }

export function certificationOptions(raw: readonly unknown[]): CertificationOption[] {
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Record<string, unknown>;
    const type = typeof value.certificationType === "string" ? value.certificationType.trim() : "";
    if (!type || type === "NOT_REQUIRED") return [];
    const name = typeof value.name === "string" ? value.name.trim() || type : type;
    const required = typeof value.required === "string" ? value.required : null;
    return [{ value: type, label: `${name}${required ? ` · ${required}` : ""}`, dataType: typeof value.dataType === "string" ? value.dataType : null, required }];
  });
}

export function noticeSuggestion(name: string, input: {
  title: string;
  spec: { modelNo?: string; madeIn?: string; maker?: string; power?: string; size?: string; weight?: string; material?: string; color?: string };
  certification: string;
  contact?: string;
  /**
   * 모델명 칸 값의 정체 — "판매자 품번"이면 실제 모델명이 아니라 판매자가 붙인 품번(sellerModelCode)이다.
   * 고시에 "(모델명 …)" 이라고 적으면 거짓이 되므로 "(판매자 품번 …)" 으로 적는다. 없으면 모델명.
   */
  modelLabel?: "모델명" | "판매자 품번";
}): string {
  const key = name.replace(/\s+/g, "");
  const { spec } = input;
  const model = spec.modelNo?.trim();
  const values: Record<string, string | undefined> = {
    "품명및모델명": model ? `${input.title} (${input.modelLabel ?? "모델명"} ${model})` : undefined,
    // '품명'(가구 고시 등) — 쿠팡 상품명 그대로. 저장하지 않고 그때그때 만든다(상품명을 고치면 따라간다)
    "품명": input.title.trim() || undefined,
    "인증/허가사항": input.certification, "인증사항": input.certification, "KC인증정보": input.certification, "KC인증필유무": input.certification,
    "제조국(원산지)": spec.madeIn, "제조국": spec.madeIn, "제조자(수입자)": spec.maker,
    "소비자상담관련전화번호": input.contact, "A/S책임자와전화번호": input.contact,
    "정격전압,소비전력": spec.power, "크기,용량,형태": spec.size, "크기": spec.size, "무게": spec.weight,
    "재질": spec.material, "제품소재": spec.material, "색상": spec.color,
  };
  const value = values[key]?.trim() ?? "";
  return /상세.*참조|별도.*표기|^미정$/.test(value) ? "" : value;
}

export const isDetailReference = (value: string): boolean => /상세\s*(?:페이지|설명|정보).*참[조고]/.test(value);

export function noticeProblems(category: NoticeCategory | undefined, values: readonly NoticeInput[], images: readonly string[]): string[] {
  if (!category?.fields.length) return ["고시 상세 항목을 받지 못했습니다 — 카테고리 정보를 다시 불러오십시오"];
  const problems: string[] = [];
  const known = new Set(category.fields.map((field) => field.name));
  const seen = new Set<string>();
  for (const value of values) {
    if (!known.has(value.name)) problems.push(`이 고시 그룹에 없는 항목: ${value.name}`);
    if (seen.has(value.name)) problems.push(`고시 항목 중복: ${value.name}`);
    seen.add(value.name);
  }
  for (const field of category.fields) {
    const value = values.find((entry) => entry.name === field.name);
    const content = value?.content.trim() ?? "";
    if (!content && field.required) problems.push(`필수 고시 누락: ${field.name}`);
    if (content && isDetailReference(content) && (!value?.referenceImage || !images.includes(value.referenceImage))) {
      problems.push(`${field.name}: 내용이 표시된 상세사진을 골라 확인하십시오`);
    }
  }
  return problems;
}

export function certificationProblem(type: string, code: string, options: readonly CertificationOption[]): string | null {
  if (type === "NOT_REQUIRED") return code.trim() ? "인증번호를 넣었으면 인증 유형을 고르십시오" : null;
  const selected = options.find((option) => option.value === type);
  if (!selected) return "이 카테고리에서 허용하지 않는 인증 유형입니다";
  if (selected.dataType !== "CODE" && selected.dataType !== "NONE") return "인증 유형의 번호 필요 여부를 확인하지 못했습니다 — 카테고리를 다시 불러오십시오";
  return selected.dataType === "CODE" && !code.trim() ? "이 인증 유형은 실제 인증번호가 필요합니다" : null;
}
