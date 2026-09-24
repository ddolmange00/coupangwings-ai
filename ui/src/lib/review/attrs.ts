/**
 * 쿠팡 필수 구매옵션 값 규칙 — 화면(S8 등록)과 서버(app/api/products/create)가 **이 한 파일**을 같이 쓴다(의존성 없음).
 *
 * 실사고(2026-09-24): "유효하지 않은 구매 옵션 값 혹은 단위가 존재합니다"로 등록 거절. 화면이 쿠팡 메타의
 * 단위 목록(usableUnits)·선택지(inputValues)를 받지 않아 "1"(단위 없음)이나 "빨강, 파랑"(여러 값) 같은 값이 그대로 나갔다.
 * 쿠팡 메타 attributes 한 줄의 키: attributeTypeName · dataType(STRING|NUMBER) · inputType(SELECT|INPUT) · inputValues[] ·
 * basicUnit · usableUnits[] · required(MANDATORY) · exposed(EXPOSED = 구매자가 고르는 옵션). 없는 키는 규칙을 느슨하게 둔다(추측해 막지 않는다).
 */

export interface AttrMeta {
  name: string;
  dataType?: string | null;
  inputType?: string | null;
  inputValues?: string[] | null;
  basicUnit?: string | null;
  usableUnits?: string[] | null;
  /** EXPOSED = 구매자가 고르는 옵션(색상·사이즈처럼 상품 단위를 나눈다) */
  exposed?: string | null;
}

/** 여러 값을 한 칸에 몰아 쓴 흔적 — 쉼표·슬래시·세로줄 */
const MULTI = /[,，/|]/;
/** 한 칸에 하나만 들어가야 하는 옵션(이름으로도 본다 — exposed 가 없는 응답 대비) */
const AXIS_NAME = /색상|컬러|사이즈|크기|용량|맛|향|디자인|타입|종류/;

export const isAxis = (a: AttrMeta) => a.exposed === "EXPOSED" || AXIS_NAME.test(a.name);

/** 사람이 읽는 입력 안내 한 줄 */
export function attrGuide(a: AttrMeta): string {
  const values = a.inputValues?.filter(Boolean) ?? [];
  if (values.length) return `쿠팡이 정한 값 중 하나 — ${values.slice(0, 8).join(" · ")}${values.length > 8 ? ` 외 ${values.length - 8}개` : ""}`;
  if (a.dataType === "NUMBER") {
    const units = unitsOf(a);
    return `숫자 + 단위 한 개 — 예: 1${units[0] ?? ""}${units.length > 1 ? ` (단위: ${units.join(" · ")})` : ""}`;
  }
  if (isAxis(a)) return "값 하나만 — 여러 개면 아래 '판매 옵션'에서 줄을 나누십시오(줄마다 쿠팡 옵션 하나)";
  return "글자 — 한 줄";
}

function unitsOf(a: AttrMeta): string[] {
  const list = (a.usableUnits ?? []).map((u) => u.trim()).filter(Boolean);
  if (list.length) return list;
  return a.basicUnit?.trim() ? [a.basicUnit.trim()] : [];
}

/**
 * 값 하나를 쿠팡이 받는 모양으로 — "1" → "1개"(기본 단위), "1 개" → "1개", 선택지는 표기를 쿠팡 것으로 맞춘다.
 * 못 맞추면 사유(쿠팡이 받는 값 예시 포함). 빈 값은 호출자가 따로 본다.
 */
export function normalizeAttr(a: AttrMeta, raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const v = raw.trim().replace(/\s+/g, " ");
  if (!v) return { ok: false, reason: `${a.name} — 비었습니다` };
  const values = a.inputValues?.filter(Boolean) ?? [];
  if (values.length) {
    const hit = values.find((x) => x.trim().toLowerCase() === v.toLowerCase());
    return hit ? { ok: true, value: hit } : { ok: false, reason: `${a.name} — "${v}"는 쿠팡 선택지에 없습니다. ${values.slice(0, 8).join(" · ")} 중 하나를 고르십시오` };
  }
  if (a.dataType === "NUMBER") {
    const m = /^(\d+(?:[.,]\d+)?)\s*([^\d\s][^\s]*)?$/.exec(v);
    if (!m) return { ok: false, reason: `${a.name} — "${v}"는 숫자+단위 하나가 아닙니다. 예: 1${unitsOf(a)[0] ?? ""}` };
    const n = (m[1] ?? "").replace(",", ".");
    const units = unitsOf(a);
    const unit = m[2]?.trim() || units[0] || "";
    if (units.length && !units.includes(unit)) return { ok: false, reason: `${a.name} — 단위 "${unit}"는 쓸 수 없습니다. ${units.join(" · ")} 중 하나` };
    return { ok: true, value: `${n}${unit}` };
  }
  if (isAxis(a) && MULTI.test(v)) {
    return { ok: false, reason: `${a.name} — "${v}"처럼 한 칸에 여러 값을 쓰면 쿠팡이 거절합니다. 값 하나만 넣고, 여러 개면 '판매 옵션'에서 줄을 나누십시오` };
  }
  return { ok: true, value: v };
}

/** 판매 옵션 한 줄 — 쿠팡 아이템(구매자가 고르는 단위) 하나가 된다 */
export interface OptionRow {
  /** 쿠팡 옵션명(itemName) — 보통 색상 이름 */
  name: string;
  /** 나누는 항목(예: 색상)의 이 줄 값 */
  axisValue: string;
  /** 기본 판매가에 더하는 금액(원). 도매 옵션 추가금이 있으면 그만큼 */
  priceDelta: number;
}

/** 옵션 줄 검사 — 이름 중복·빈 값·축 값 규칙 */
export function checkOptions(axis: AttrMeta | null, rows: readonly OptionRow[]): string[] {
  const out: string[] = [];
  if (rows.length > 50) out.push("판매 옵션은 50줄까지입니다");
  const names = new Set<string>();
  rows.forEach((r, i) => {
    const n = r.name.trim();
    if (!n) out.push(`${i + 1}번째 줄 — 옵션 이름이 비었습니다`);
    else if (names.has(n)) out.push(`옵션 이름 "${n}"이 두 번 있습니다`);
    names.add(n);
    if (axis && (r.axisValue.trim() || n)) {
      const c = normalizeAttr(axis, r.axisValue || r.name);
      if (!c.ok) out.push(`${i + 1}번째 줄 · ${c.reason}`);
    }
    if (!Number.isInteger(r.priceDelta) || Math.abs(r.priceDelta) > 10_000_000) out.push(`${i + 1}번째 줄 — 추가금은 원 단위 정수여야 합니다`);
  });
  return out;
}
