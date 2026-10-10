/**
 * 사양 값이 **값인가, 자리표시자인가** — 서버(초안 만들기·렌더·등록 게이트)와 화면(등록 게이트)이 같은 규칙을 쓴다.
 *
 * 🔴 왜(2026-10-10 실측, 살아 있는 초안 540건): 공급사가 빈 칸 대신 "," · "." · "1" · "상세정보 별도표기" · "상세참조" ·
 *    "상세정보참고" · "상단 참고" · "옵션참고" · "상세페이지내 표기.." 같은 글을 넣는다. 예전 거름(lib/draftCopy.ts)은 **정확히 같은
 *    글자만** 걸러 "," 와 "상세정보 별도표기" 가 그대로 통과했고, 모델명 16건·제조 42건이 쿠팡 modelNo·고시로 나갈 수 있었다
 *    (등록 게이트는 "비었나"만 봤다).
 * 판정은 글자 모양으로만 한다 — 상품명을 모델명 자리에 쓴 것("여행용 파우치")은 값으로 둔다(사람이 본다).
 */

/** 다른 데 보라는 말·모른다는 말 — 이 말이 들어 있으면 값이 아니다 */
const REFERENCE =
  /(별도\s*(?:표기|표시|기재)|상세\s*(?:정보|설명|페이지|이미지|참[조고])|상품\s*(?:페이지|이미지)|이미지\s*참[조고]|옵션\s*(?:란\s*)?참[조고]|(?:상단|하단|위|아래)\s*참[조고]|참[조고]\s*(?:바랍|하세요|해\s*주)|해당\s*(?:사항\s*)?없음|페이지\s*내\s*표기|문의\s*(?:바랍|하세요|주세요)|판매자\s*연락처|미\s*표기)/;
/** 그것만으로는 값이 아닌 말(전체가 이 말일 때) */
const BARE = /^(?:없음|미정|기타|모름|N\/?A|null|undefined|참조|참고|문의|확인\s*필요|-+)$/i;
/** 글자·숫자가 하나도 없으면 값이 아니다("," "." "··" "-/-") */
const HAS_WORD = /[\p{L}\p{N}]/u;

/** 공통 — 비었거나 자리표시자면 false */
export function isRealSpecValue(value: string | null | undefined): boolean {
  const v = (value ?? "").replace(/\s+/g, " ").trim();
  if (!v || !HAS_WORD.test(v) || BARE.test(v)) return false;
  return !REFERENCE.test(v);
}

/** 글자·숫자만 남긴 길이 */
const wordLength = (v: string) => [...v.replace(/[^\p{L}\p{N}]/gu, "")].length;

/**
 * 모델명 — 공통 규칙 + 글자·숫자 2자 이상("1" 은 모델명이 아니다 — 실측 3건). "L3"·"H9"·"203" 은 모델명이다.
 * 쿠팡 구매옵션 값 한도(30자)는 등록 게이트가 따로 본다.
 */
export function isRealModel(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  return isRealSpecValue(v) && wordLength(v) >= 2;
}

/**
 * 제조자 — 공통 규칙 + 회사가 아닌 것: "OEM"·"협력사"·"OO마켓 협력사"(누가 만들었는지 모른다는 말) · 글자 2자 미만("1").
 * 🔴 쿠팡 고시 '제조자(수입자)' 와 상품 manufacture 칸으로 나가는 값이다 — 모르면 비우고 사람이 채운다.
 */
export function isRealMaker(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  if (!isRealSpecValue(v) || wordLength(v) < 2) return false;
  return !/^(?:OEM|ODM)$/i.test(v) && !/협력\s*(?:사|업체)$/.test(v) && !/수입\s*제품$/.test(v);
}

/** 사양 칸 이름별 판정 — 모델·제조는 더 엄격하다 */
export function isRealSpecFor(key: string, value: string | null | undefined): boolean {
  if (key === "modelNo") return isRealModel(value);
  if (key === "maker") return isRealMaker(value);
  return isRealSpecValue(value);
}

/**
 * 값 다듬기 — 값 뒤에 붙은 괄호 안내("800 X 370 X 160mm (하단 참조)")는 떼고 값만 남긴다. 값 전체가 자리표시자면 null.
 * 🔴 괄호 안내 때문에 실제 치수까지 버리지 않는다(실측: 크기 칸 "… (하단 참조)").
 */
export function cleanSpecValue(key: string, value: string | null | undefined): string | null {
  const raw = (value ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const stripped = raw.replace(/\s*[(\[]([^()\[\]]*)[)\]]/g, (whole, inner: string) => (REFERENCE.test(inner) || BARE.test(inner.trim()) ? "" : whole)).trim();
  const v = stripped || raw;
  return isRealSpecFor(key, v) ? v : null;
}

/** 사양 객체에서 자리표시자 칸을 뺀다(원본을 바꾸지 않는다) — 뺀 칸 이름도 돌려준다 */
export function dropPlaceholderSpec<T extends Record<string, unknown>>(spec: T): { spec: T; dropped: string[] } {
  const out: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(spec)) {
    if (typeof v !== "string") {
      out[k] = v;
      continue;
    }
    const cleaned = cleanSpecValue(k, v);
    if (cleaned !== null) out[k] = cleaned;
    else if (v.trim()) dropped.push(k);
  }
  return { spec: out as T, dropped };
}
