/**
 * 쿠팡 구매옵션(attributes) 값 규격 — 등록(app/api/products/create)이 보내기 전에 맞추고, 못 맞추면 정확한 사유로 거절한다.
 * 화면 게이트(ui/src/lib/review/register.ts attributeProblem)가 같은 규칙으로 먼저 보여 준다 — 최종 판정은 여기다.
 *
 * 근거(쿠팡 상품 생성 API 문서 items[].attributes[].attributeValueName): "옵션타입명에 해당하는 Value를 단위와 함께 입력 (예시 : "200ml")",
 *    예시 `{ "attributeTypeName": "수량", "attributeValueName": "1개" }`.
 * 실측(2026-09-25, 카테고리 79995 메타): 수량 = NUMBER · basicUnit 개 · usableUnits [개, 박스, 세트] / 색상 = STRING · basicUnit "없음".
 *    수량 "5"(단위 없음)로 보낸 등록이 "유효하지 않은 구매 옵션 값 혹은 단위가 존재합니다." 로 거절됐다.
 */

export interface AttributeMeta {
  attributeTypeName: string;
  dataType?: string;
  basicUnit?: string;
  usableUnits?: string[];
  inputType?: string;
  inputValues?: string[];
}

/** 쿠팡이 "단위 없음"을 이 글자로 준다 */
const NO_UNIT = "없음";

/**
 * 값 하나를 쿠팡 규격으로 맞춘다.
 * - NUMBER: 숫자만 넣었으면 기본 단위를 붙인다("5" → "5개"). 단위를 붙였으면 쓸 수 있는 단위인지 본다.
 * - STRING: 쉼표로 여러 값을 넣었으면 거절 — 한 아이템에는 값 하나다(여러 색상은 옵션 상품 = 아이템 여러 개로 올려야 한다).
 * - 고르는 칸(inputValues 가 있음): 목록에 있는 값만.
 */
export function normalizeAttributeValue(raw: string, meta: AttributeMeta): { ok: true; value: string } | { ok: false; reason: string } {
  const name = meta.attributeTypeName;
  const value = raw.trim();
  if (!value) return { ok: false, reason: `${name} — 비었습니다` };
  const choices = (meta.inputValues ?? []).filter((v) => v.trim());
  if (choices.length > 0 && !choices.includes(value)) {
    return { ok: false, reason: `${name} "${value}" — 쿠팡이 정한 값 중에서 골라야 합니다: ${choices.join(", ")}` };
  }
  if (meta.dataType === "NUMBER") {
    const basic = meta.basicUnit && meta.basicUnit !== NO_UNIT ? meta.basicUnit : null;
    const units = (meta.usableUnits ?? []).filter((u) => u.trim());
    const bare = /^\d+(?:\.\d+)?$/.exec(value);
    if (bare) return { ok: true, value: basic ? `${value}${basic}` : value };
    const withUnit = /^(\d+(?:\.\d+)?)\s*(\S+)$/.exec(value);
    if (!withUnit) return { ok: false, reason: `${name} "${value}" — 숫자와 단위로 넣으십시오(예: 1${basic ?? "개"})` };
    const unit = withUnit[2];
    const allowed = units.length > 0 ? units : basic ? [basic] : [];
    if (allowed.length > 0 && !allowed.includes(unit)) {
      return { ok: false, reason: `${name} "${value}" — 단위 '${unit}'는 쓸 수 없습니다. 쓸 수 있는 단위: ${allowed.join(", ")}` };
    }
    return { ok: true, value: `${withUnit[1]}${unit}` };
  }
  if (/[,，]/.test(value)) {
    return {
      ok: false,
      reason: `${name} "${value}" — 값이 여러 개입니다. 한 상품에는 ${name} 하나만 넣습니다(여러 ${name}은 옵션 상품으로 따로 올려야 하는데 이 앱은 아직 단일 상품만 올립니다)`,
    };
  }
  return { ok: true, value };
}

/**
 * 판매 한 건에 들어가는 개수 — 구매옵션 "수량"이 "N개"면 N. 없으면 1(쿠팡 기본 1개 구성).
 * 🔴 박스·세트처럼 개수로 바꿀 수 없는 단위면 null — 원가(단가 × 개수)를 셀 수 없어 호출자가 사유로 알린다.
 */
export function unitsPerSale(attributes: readonly { attributeTypeName: string; attributeValueName: string }[]): number | null {
  const qty = attributes.find((a) => a.attributeTypeName === "수량");
  if (!qty) return 1;
  const m = /^(\d+)\s*개$/.exec(qty.attributeValueName.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}
