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

/**
 * 원산지로 쓸 수 있는 나라 이름인가 — 공통 규칙 + 대륙('아시아')·뭉뚱그린 말('수입산')·국내 시군구('강릉시')가 아닌 것.
 * 🔴 쿠팡 원산지는 나라(또는 '국산')다. 대륙·시군구는 값이 있어도 원산지가 아니다(lib/draftCopy.ts isCountry 와 같은 뜻 + 더 엄격).
 */
export function isCountryName(value: string | null | undefined): boolean {
  const v = (value ?? "").replace(/\s+/g, " ").trim();
  if (!isRealSpecValue(v) || wordLength(v) < 2) return false;
  if (/^(아시아|유럽|아프리카|오세아니아|남미|북미|중남미|아메리카|기타\s*국가|수입산|수입|해외|외국)$/.test(v)) return false;
  // 국내 시군구('강릉시'·'포천시'·'서울특별시') — 짧은 한글 + 시·군·구. '방글라데시'처럼 '시'로 끝나는 나라 이름은 통과
  return !/^[가-힣]{1,3}[시군구]$/.test(v) && !/(특별|광역|자치)시|특별자치도/.test(v);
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

/** 도매꾹 모델명이 실제 식별자인지 placeholder 인지 판정(쿠팡 GTIN 의무화 대응 판정용 — lib/domeggook.ts 에서 옮김) */
export function isUsableModel(model: string): boolean {
  const m = model.trim();
  if (!m || m.length < 2) return false;
  return !/참조|별도|해당\s*없음|^[.\-·]+$|없음/.test(m);
}

/**
 * 🔴 제조사 자리에 **제조사가 아닌 것**이 온 것을 버린다.
 *
 * 실측(2026-09-15): 요가매트 53971425 는 표가 '제조국/제조사 · 중국 수입제품' 한 행이라
 * 모델이 `maker:"중국 수입제품"` 을 냈고, 세면기는 'A/S및문의 · 판매자 연락처 참조' 에서
 * `maker:"판매자 연락처 참조"` 를 냈다. 둘 다 회사 이름이 아니다 — 그대로 두면 쿠팡
 * 제조자 고시에 "중국 수입제품"이 올라간다.
 */
export function isNotAMaker(maker: string | undefined): boolean {
  const v = (maker ?? "").trim();
  if (!v) return false;
  // 자리표시자·안내문구
  if (/참조|문의|연락처|상세페이지|별도표기|해당\s*없음/.test(v)) return true;
  // 법인 표지가 하나도 없는데 국가·수입 표현만 있는 값 — '중국 수입제품' 류
  const hasCompanyMark = /\(?주\)?|㈜|회사|컴퍼니|corp|inc|ltd|co\.|company|社|산업|물산|무역|공업/i.test(v);
  return !hasCompanyMark && /수입제품|수입산|국산|중국|대한민국|한국|베트남|미얀마|인도|태국|일본|미국/.test(v);
}
