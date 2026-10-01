/**
 * 쿠팡 상품명 규칙 — **서버(등록 create·prepare)와 화면(등록 폼)이 같이 쓰는 한 벌**. 순수 함수(시험 대상).
 *
 * 근거(2026-10-01 확인): 쿠팡 상품명 정책 — 최대 120자 · 구조 [브랜드]+[모델]+[상품유형]+[핵심특징]+[옵션] ·
 *   꾸밈 기호(! $ ? * @ # ~ < > [ ] | 등) 금지, 쓸 수 있는 기호는 - + / 뿐 · 단어 반복 금지 ·
 *   '무료배송·할인·최저가·한정수량' 같은 구매 유도 문구, 판매자 정보(상점명·ID), 배송/기간 한정 문구('당일출고' 등) 금지 ·
 *   위반 시 노출 중지 ~ 영구 이용 제한(전자신문 2025-10-23 · 셀러 안내 정리본).
 *   등록 API(sellerProductName)는 100자까지라 여기 상한은 100자다.
 *
 * 🔴 도매 원문 제목을 그대로 올리던 것이 문제였다(실측 2026-10-01, 살아 있는 초안 340건 중 꾸밈 기호 84 · 대괄호 60 ·
 *    "[도매라인]최저가*여행용…" "[ABC0231] …/당일발송" "[큰손할인]" "도매 … 공장 직판").
 *    suggestTitle 은 **제안**이고, 등록은 사람이 확인·수정한 제목을 titleProblems 로 다시 본다(남은 문제가 있으면 거절).
 */

/** 등록 API 상한 */
export const TITLE_MAX = 100;

/** 쿠팡이 막는 꾸밈 기호 — 허용은 - + / 와 수치 표기에 쓰는 . , % ( ) & x */
const FORBIDDEN_CHARS = /[!$?*@#~<>[\]|{}^=;:"'`\\★☆♥♡❤◆◇■□●○◎※▶▷◀◁►◄▲△▼▽♣♠♧♤☞☜♪♬【】「」『』〈〉《》〔〕…·•♀♂✔✓✅❗❕⭐🔥]/gu;

/** 어디에 있어도 구매 유도·판매자·배송 문구다(글자 포함으로 판정) */
const PROMO_ANYWHERE = [
  "무료배송", "무배", "최저가", "초특가", "특가할인", "한정수량", "한정판매", "당일발송", "당일출고", "당일배송", "오늘출발", "오늘발송",
  "빠른배송", "국내배송", "품절임박", "주문폭주", "공장직판", "공장직영", "도매가", "도매라인", "핫딜", "꿀템", "신상꿀템", "인기최고",
  "큰손할인", "무료증정", "사은품", "파격세일",
];

/** 단어 하나가 통째로 이 말이면 구매 유도 문구다 — 합성어 안의 같은 글자(세일러복·도매꾹 상품의 브랜드 등)는 건드리지 않는다 */
const PROMO_WORD = new Set([
  "할인", "특가", "세일", "sale", "이벤트", "증정", "신상", "신상품", "인기", "베스트", "best", "대박", "강추", "추천", "최고", "1위",
  "도매", "직판", "당일", "행사", "hot", "new", "무료", "정가", "단독",
]);

/** 맨 앞 판매자 상품코드 — "j0102" "ABC0231" "cm00191" (영문 1~4자 + 숫자 3~6자) */
const LEADING_CODE = /^[A-Za-z]{1,4}\d{3,6}(?=\s|$)/;

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const tokenKey = (t: string) => t.toLowerCase();

function promoIn(token: string): string | null {
  const low = token.toLowerCase();
  if (PROMO_WORD.has(low)) return token;
  const hit = PROMO_ANYWHERE.find((w) => low.includes(w.toLowerCase()));
  return hit ?? null;
}

/**
 * 도매 원문 제목 → 쿠팡 규칙에 맞춘 제안. removed = 뺀 것(사람이 보고 되살릴 수 있게 조용히 버리지 않는다).
 * 괄호 묶음([…]·【…】)은 속이 판매자명·구매 유도 문구·상품코드면 통째로 빼고, 아니면 괄호만 벗긴다("[디자인 타포린장바구니]" → 말은 남긴다).
 */
export function suggestTitle(raw: string): { title: string; removed: string[] } {
  const removed: string[] = [];
  let s = raw.normalize("NFC");

  // ① 괄호 묶음
  s = s.replace(/[[【「『〔(]([^\]】」』〕)]{0,40})[\]】」』〕)]/g, (whole, inner: string) => {
    const body = collapse(inner);
    if (!body) {
      removed.push(whole);
      return " ";
    }
    const code = LEADING_CODE.test(body) && body.split(" ").length === 1;
    const promo = body.split(/[\s/,]+/).some((t) => promoIn(t) !== null);
    // 둥근 괄호는 허용 기호라 속이 멀쩡하면 그대로 둔다(용량·구성 표기 "(필터21p포함)")
    if (code || promo) {
      removed.push(whole);
      return " ";
    }
    return whole.startsWith("(") ? whole : ` ${body} `;
  });

  // ② 목록형 빗금 "타포린백/마트장바구니/쇼핑백" → 띄어쓰기(숫자 사이 "1/2"는 둔다)
  s = s.replace(/(?<!\d)\s*\/\s*(?!\d)/g, " ");

  // ③ 꾸밈 기호
  const chars = s.match(FORBIDDEN_CHARS);
  if (chars?.length) removed.push(...new Set(chars));
  s = s.replace(FORBIDDEN_CHARS, " ");
  s = collapse(s);

  // ④ 맨 앞 판매자 상품코드
  const lead = LEADING_CODE.exec(s);
  if (lead) {
    removed.push(lead[0]);
    s = collapse(s.slice(lead[0].length));
  }

  // ⑤ 단어 단위 — 구매 유도 문구 · 반복 단어
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const t of s.split(" ")) {
    if (!t) continue;
    if (promoIn(t) !== null) {
      removed.push(t);
      continue;
    }
    const k = tokenKey(t);
    if (seen.has(k)) {
      removed.push(t);
      continue;
    }
    seen.add(k);
    kept.push(t);
  }

  // ⑥ 길이 — 단어 경계에서 자른다
  let title = "";
  for (const t of kept) {
    const next = title ? `${title} ${t}` : t;
    if (next.length > TITLE_MAX) {
      removed.push(t);
      continue;
    }
    title = next;
  }
  return { title, removed };
}

/** 등록 직전 검사 — 남은 문제를 사람이 읽는 문장으로. 빈 배열이면 통과 */
export function titleProblems(title: string): string[] {
  const t = collapse(title ?? "");
  const out: string[] = [];
  if (!t) return ["상품명이 비었습니다"];
  if (t.length > TITLE_MAX) out.push(`${t.length}자 — 쿠팡 등록은 ${TITLE_MAX}자까지입니다`);
  const chars = t.match(FORBIDDEN_CHARS);
  if (chars?.length) out.push(`쓸 수 없는 기호 ${[...new Set(chars)].join(" ")} — 기호는 - + / 만 씁니다`);
  if (LEADING_CODE.test(t)) out.push(`맨 앞 '${LEADING_CODE.exec(t)![0]}'은 판매자 상품코드로 보입니다 — 상품명에 넣지 않습니다`);
  const words = t.split(" ");
  const promos = [...new Set(words.map(promoIn).filter((x): x is string => x !== null))];
  if (promos.length) out.push(`구매 유도·판매자·배송 문구 '${promos.join("', '")}' — 상품명에 쓸 수 없습니다`);
  const counts = new Map<string, number>();
  for (const w of words) counts.set(tokenKey(w), (counts.get(tokenKey(w)) ?? 0) + 1);
  const dup = [...counts].filter(([, n]) => n > 1).map(([w]) => w);
  if (dup.length) out.push(`같은 단어 반복 '${dup.join("', '")}' — 한 번만 씁니다`);
  return out;
}

/** 인증(CERT) 대상인데 인증번호 없이 올릴 때 적는 "인증대상이 아닌 이유"의 최소 길이 — "없음"·"해당없음" 한 단어로 넘기지 못하게(create 가 같은 값으로 거절) */
export const CERT_EXEMPT_MIN = 10;

/**
 * 🔴 묶음 판매가(무료배송 상품) — 1개 판매가 × N − 셀러 부담 배송비 × (N−1), 100원 올림. 서버(create)·화면이 같이 쓴다.
 *    무료배송이라 1개 가격에 배송비가 들어 있는데 공급사 배송비는 주문당 한 번이다(도매꾹 고정배송비 — 2026-10-01 실측 3건).
 *    N개 묶음은 배송비를 한 번만 넣어 여러 개 사는 고객도 경쟁력이 있게 한다(대표님 2026-10-01 "(라) 무료배송 + 묶음 옵션").
 *    이 식이면 묶음 이익 = N × 1개 이익 + 수수료율 × 배송비 × (N−1) ≥ N × 1개 이익 — 어떤 묶음도 1개보다 덜 남지 않는다.
 */
export function bundlePrice(unitPrice: number, units: number, shippingBorne: number): number {
  if (units <= 1) return unitPrice;
  return Math.ceil((unitPrice * units - shippingBorne * (units - 1)) / 100) * 100;
}

/** 묶음으로 고를 수 있는 개수 */
export const BUNDLE_CHOICES = [1, 2, 3, 4, 5, 10] as const;
