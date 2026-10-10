/** 구매자에게 보여 줄 실제 판매 구성. 가격·공급처 전체 옵션 수는 포함하지 않는다. */
export interface SaleCompositionItem {
  /** 선택한 매입처 옵션명. 옵션 없는 상품은 빈 문자열이다. */
  label: string;
  /** 쿠팡 아이템 1건의 구성 수량(unitCount). */
  units: number;
}

export type SaleComposition = SaleCompositionItem[];
export const MAX_SALE_ITEMS = 200;
export const MAX_SALE_LABEL = 150;

/** 미리보기와 최종 검증 결과가 같은 표기·범위를 사용한다. 입력 순서를 보존한다. */
export function parseSaleComposition(raw: unknown): { ok: true; value: SaleComposition } | { ok: false; reason: string } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SALE_ITEMS) {
    return { ok: false, reason: `판매 구성은 1~${MAX_SALE_ITEMS}개여야 합니다 — 판매할 옵션과 수량을 선택하십시오` };
  }
  const value: SaleComposition = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof item.label !== "string" || item.label.length > MAX_SALE_LABEL) {
      return { ok: false, reason: `판매 구성의 옵션명은 ${MAX_SALE_LABEL}자 이하 글자여야 합니다` };
    }
    if (!Number.isSafeInteger(item.units) || item.units < 1) return { ok: false, reason: "판매 구성 수량은 1 이상의 정수여야 합니다" };
    const label = item.label.trim();
    const key = JSON.stringify([label, item.units]);
    if (seen.has(key)) return { ok: false, reason: `판매 구성 '${label || "기본 구성"}' ${item.units}개가 중복되었습니다` };
    seen.add(key);
    value.push({ label, units: item.units });
  }
  return { ok: true, value };
}
