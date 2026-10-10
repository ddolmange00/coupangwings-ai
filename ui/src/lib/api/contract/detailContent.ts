/**
 * 상세페이지 **내용 블록** — 쿠팡 상세페이지에서 구매자가 찾는 것(구성품·사이즈·사용법·관리·주의사항)을 공급사 원문에서 옮긴다.
 *
 * 🔴 왜(대표님 2026-10-10 "자동생성된 상세페이지에서 빠진 내용이 너무 많아서 쓸 수가 없다"): 초안 540건 실측 —
 *    셀링포인트 0건, 사양표 중앙값 4줄, 구성품·사이즈표·옵션 안내·사용법·관리·주의사항·AS 안내는 아예 칸이 없었다.
 * 🔴 지어내지 않는다: 블록의 한 줄마다 **원문 근거(quote)** 가 있어야 하고, 그 근거가 원문(사진 글자 판독·공급사 설명)에
 *    실제로 있어야 싣는다(lib/draftDetailContent.ts). 근거가 없는 블록은 비워 두고 "채울 것"으로 사람에게 넘긴다.
 * 저장은 초안 조각(kind "detail", data.block = 아래 이름) — 셀링포인트는 기존 강조 문구(highlight) 조각을 쓴다.
 */
export type DetailBlock = "composition" | "size" | "options" | "usage" | "care" | "caution";

/** 상세페이지에 실리는 순서 · 화면 말 */
export const DETAIL_BLOCKS: readonly { block: DetailBlock; label: string; hint: string }[] = [
  { block: "composition", label: "구성품", hint: "상자 안에 무엇이 몇 개 들어 있는지" },
  { block: "size", label: "사이즈·규격", hint: "가로·세로·높이·용량 — '항목 · 값' 한 줄씩" },
  { block: "options", label: "옵션 안내", hint: "색상·사이즈 옵션별 차이" },
  { block: "usage", label: "사용 방법", hint: "조립·설치·사용 순서" },
  { block: "care", label: "관리·보관", hint: "세탁·세척·보관 방법" },
  { block: "caution", label: "주의사항", hint: "안전·사용상 주의" },
];

export const DETAIL_BLOCK_LABEL: Record<DetailBlock, string> = Object.fromEntries(DETAIL_BLOCKS.map((b) => [b.block, b.label])) as Record<DetailBlock, string>;
export const isDetailBlock = (v: unknown): v is DetailBlock => typeof v === "string" && v in DETAIL_BLOCK_LABEL;

/** 한 블록의 줄 수 · 한 줄 길이 상한 — 상세페이지가 공급사 원문 전체를 옮겨 적는 곳이 되지 않게 */
export const DETAIL_LINES_MAX = 12;
export const DETAIL_LINE_LEN = 120;
/** 핵심 셀링포인트 — 3~5줄이 목표(쿠팡 상세 상단 요약) */
export const POINTS_MIN = 3;
export const POINTS_MAX = 5;

/** 렌더 입력 — 블록 이름 → 줄들(사이즈는 "항목 · 값") */
export type DetailContent = Partial<Record<DetailBlock, string[]>>;

/**
 * 반품·출고·문의 — 등록 준비(쿠팡 반품지·도매꾹 배송 규칙)에서 온 숫자. 상세페이지 '배송·교환·반품·AS' 블록이 이 숫자로 쓴다.
 * 🔴 실제 보내는 값과 같아야 한다: 무료배송(FREE) · 반품 때 첫 배송비(deliveryChargeOnReturn = initialFee) · 반품 배송비(returnCharge = returnFee) ·
 *    출고 소요일(outboundShippingTimeDay = outboundDays). 등록(create)이 지금 값으로 다시 그려 미리보기 해시와 대조한다.
 */
export interface DetailPolicy {
  initialFee: number;
  returnFee: number;
  outboundDays: number;
  /** 판매자 연락처(쿠팡 반품지 companyContactNumber) — 모르면 null(쿠팡 문의하기로만 안내) */
  phone: string | null;
}

export function parseDetailPolicy(raw: unknown): { ok: true; value: DetailPolicy | undefined } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "policy 는 객체여야 합니다" };
  const p = raw as Record<string, unknown>;
  const int = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1_000_000;
  if (!int(p.initialFee) || !int(p.returnFee) || !int(p.outboundDays)) return { ok: false, reason: "policy 의 initialFee·returnFee·outboundDays 는 0 이상 정수여야 합니다" };
  if (p.phone !== null && p.phone !== undefined && (typeof p.phone !== "string" || p.phone.length > 40)) return { ok: false, reason: "policy.phone 은 40자 이하 글자여야 합니다" };
  return { ok: true, value: { initialFee: p.initialFee as number, returnFee: p.returnFee as number, outboundDays: p.outboundDays as number, phone: typeof p.phone === "string" && p.phone.trim() ? p.phone.trim() : null } };
}
