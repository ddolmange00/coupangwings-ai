/**
 * 매입처 비교 — 국내 도매와 해외를 **한 줄에 놓고** 가장 좋은 하나를 고른다.
 *
 * 대표님 지침(2026-09-03): "1688에서 테무, 알리익스프레스, 알리바바로 확장 · 도매매도
 * 논외로 치지 말고 후보로 두되 가장 좋은 걸 강조."
 *
 * 🔴 비교는 **실질 원가**로 한다. 표시가로 줄 세우면 틀린다:
 *   · 해외는 관세·부가세가 붙는다(1688 985원 ≠ 985원)
 *   · 국제배송비는 알리·테무 모두 미공표라 원가가 **하한**이다 — 그 사실을 값에 달고 다닌다
 *   · 국내 도매는 배송비를 셀러가 무는 경우가 많다(선불)
 *   · MOQ 가 크면 싸도 못 산다(1688 은 1000件 단위가 흔하다)
 */

export type SupplySource =
  | "도매매" // 위탁 — 재고 부담 없음
  | "도매꾹" // 사입 — 초기 발주금이 묶임
  | "1688"
  | "타오바오"
  | "알리바바"
  | "알리익스프레스"
  | "테무";

/** 해외인가 — 관세·통관·리드타임이 붙는 쪽 */
export const OVERSEAS_SOURCES: readonly SupplySource[] = [
  "1688",
  "타오바오",
  "알리바바",
  "알리익스프레스",
  "테무",
];

export interface SupplyOption {
  source: SupplySource;
  title: string;
  url: string;
  /** 표시가(원화 환산). 해외는 환율을 이미 적용한 값이다. */
  price: number;
  /**
   * **실질 원가** — 이 값으로 비교한다.
   * 국내 = 매입가 + 셀러 부담 배송비 · 해외 = 관세·부가세 반영 원가.
   */
  landedCost: number;
  /** 국제배송비가 빠져 있어 실제는 더 든다는 뜻. 해외에서 흔하다. */
  costIsFloor: boolean;
  moq: number | null;
  /** 사입일 때 먼저 묶이는 돈. 위탁·소량이면 0 이거나 작다. */
  initialCapital: number | null;
  /**
   * 품질 신호. 없으면 null — **0 으로 두면 "나쁨"과 "모름"이 구별되지 않는다.**
   * 🔴 이건 LLM 이 페이지에서 읽은 값이지 구조화 API 필드가 아니다. 사실이 아니라 신호다.
   */
  rating: number | null;
  reviewCount: number | null;
  /** 이 후보에 대해 사람이 알아야 할 것(배송비 미반영·MOQ 큼 등) */
  notes: string[];
}

export interface SupplyComparison {
  options: SupplyOption[];
  /** 조건을 지키면서 실질 원가가 가장 싼 것. 없으면 null */
  best: SupplyOption | null;
  /** 왜 그것이 최선인가 — 2등과 얼마 차이인지까지 */
  bestReason: string | null;
  /** 조건에 걸려 뺀 것들 — 버리지 않고 사유와 함께 */
  excluded: { option: SupplyOption; why: string }[];
}

export interface SupplyPreference {
  /** 최소주문 상한. 넘으면 후보에서 뺀다(사유는 남긴다). */
  maxMoq: number | null;
  /** 초기 발주금 상한. */
  maxInitialCapital: number | null;
  allow: { consign: boolean; purchase: boolean; overseas: boolean };
  /**
   * 별점 하한. 이 아래로 **측정된** 것만 뺀다 — 평점이 없는 곳(도매꾹 등)까지 빼면
   * 국내 매입이 통째로 사라진다. 모르는 것은 빼지 않고 표시한다.
   */
  minRating?: number | null;
  /** 리뷰 하한. 별점 4.9 인데 리뷰 3건이면 그건 평점이 아니다. */
  minReviews?: number | null;
}

/**
 * 값이 이 정도 안에서 비슷하면 **가격이 아니라 품질로 고른다**.
 *
 * 🔴 대표님 지침(2026-09-03): "무조건 싸다고 좋은게 아니라 후기나 품질도 봐야해.
 *    싸다고 샀다가 상품이 개판이면 걍 무조건 반품이잖아."
 *    반품 한 건은 그 상품 여러 개의 마진을 지운다 — 몇백 원 아끼려고 질을 버리면 손해다.
 *    그래서 최저가에서 이 폭 안에 드는 후보들은 한 묶음으로 보고 품질순으로 세운다.
 */
export const NEAR_TIE = 0.25;
/** 별점이 몇 건의 리뷰에서 나왔을 때 그대로 믿을 만한가 — 이 값에서 신뢰도 0.5 가 된다. */
export const REVIEW_CONFIDENCE_K = 30;
/** 품질을 모를 때의 자리. 나쁨(0)도 좋음(1)도 아니다. */
export const NEUTRAL_QUALITY = 0.5;

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");

/**
 * 품질 점수 — 비슷한 값 안에서 줄 세울 때만 쓴다.
 *
 * 🔴 리뷰가 적으면 별점을 그대로 믿지 않는다. 별점 5.0 인데 리뷰 2건이면 그건 평점이 아니다 —
 *    리뷰 수로 신뢰도를 눌러 준다(리뷰가 많을수록 별점을 그대로 쓴다).
 * 🔴 **모르는 것은 0 이 아니라 중립**이다. 평점이 없는 국내 도매를 0 점으로 두면
 *    품질 나쁜 것과 같아져 국내 매입이 통째로 밀린다.
 */
export function qualityScore(option: SupplyOption): number {
  if (option.rating == null) return NEUTRAL_QUALITY;
  const reviews = option.reviewCount ?? 0;
  const confidence = reviews / (reviews + REVIEW_CONFIDENCE_K);
  const normalized = Math.max(0, Math.min(1, (option.rating - 3) / 2));
  return NEUTRAL_QUALITY + (normalized - NEUTRAL_QUALITY) * confidence;
}

export function describeQuality(option: SupplyOption): string {
  if (option.rating == null) return "미확인";
  const reviews = option.reviewCount;
  if (reviews == null) return `별점 ${option.rating.toFixed(1)}(리뷰 수 미확인)`;
  if (reviews < 10) return `별점 ${option.rating.toFixed(1)} · 리뷰 ${won(reviews)}건 — 표본이 적어 믿기 어렵습니다`;
  return `별점 ${option.rating.toFixed(1)} · 리뷰 ${won(reviews)}건`;
}

const SOURCE_KIND = (source: SupplySource): "consign" | "purchase" | "overseas" =>
  source === "도매매" ? "consign" : source === "도매꾹" ? "purchase" : "overseas";

/**
 * 후보들을 비교해 최선 하나를 고른다.
 *
 * 🔴 "가장 싼 것"이 아니라 **"살 수 있는 것 중 가장 싼 것"** 이다.
 *    MOQ 1000件짜리 985원은 못 사는 가격이라 최선이 될 수 없다.
 */
export function compareSupply(
  options: SupplyOption[],
  preference: SupplyPreference,
): SupplyComparison {
  const excluded: { option: SupplyOption; why: string }[] = [];
  const usable: SupplyOption[] = [];

  for (const option of options) {
    const kind = SOURCE_KIND(option.source);
    if (kind === "consign" && !preference.allow.consign) {
      excluded.push({ option, why: "위탁 매입을 허용하지 않는 조건입니다" });
      continue;
    }
    if (kind === "purchase" && !preference.allow.purchase) {
      excluded.push({ option, why: "사입 매입을 허용하지 않는 조건입니다" });
      continue;
    }
    if (kind === "overseas" && !preference.allow.overseas) {
      excluded.push({ option, why: "해외 매입을 허용하지 않는 조건입니다" });
      continue;
    }
    if (preference.maxMoq != null && option.moq != null && option.moq > preference.maxMoq) {
      excluded.push({ option, why: `최소주문 ${won(option.moq)}개 — 상한 ${won(preference.maxMoq)}개를 넘습니다` });
      continue;
    }
    if (
      preference.maxInitialCapital != null &&
      option.initialCapital != null &&
      option.initialCapital > preference.maxInitialCapital
    ) {
      excluded.push({
        option,
        why: `초기 발주금 ${won(option.initialCapital)}원 — 상한 ${won(preference.maxInitialCapital)}원을 넘습니다`,
      });
      continue;
    }
    if (option.landedCost <= 0) {
      excluded.push({ option, why: "원가를 계산하지 못했습니다(가격 또는 환율 미확인)" });
      continue;
    }
    // 🔴 품질 하한은 **측정된 것만** 뺀다. 평점이 없는 곳(도매꾹 등)까지 빼면
    //    국내 매입이 통째로 사라진다 — 모르는 것은 빼지 않고 표시한다.
    if (preference.minRating != null && option.rating != null && option.rating < preference.minRating) {
      excluded.push({ option, why: `별점 ${option.rating.toFixed(1)} — 하한 ${preference.minRating.toFixed(1)} 미만입니다` });
      continue;
    }
    if (preference.minReviews != null && option.reviewCount != null && option.reviewCount < preference.minReviews) {
      excluded.push({
        option,
        why: `리뷰 ${won(option.reviewCount)}건 — 하한 ${won(preference.minReviews)}건 미만이라 별점을 믿기 어렵습니다`,
      });
      continue;
    }
    usable.push(option);
  }

  const sorted = [...usable].sort((a, b) => a.landedCost - b.landedCost);
  const cheapest = sorted[0] ?? null;

  // 🔴 최저가만 보고 고르지 않는다. 최저가에서 NEAR_TIE 안에 드는 것들은 값이 비슷한
  //    한 묶음이므로, 그 안에서는 **품질이 이긴다**(싸다고 샀다가 개판이면 반품이다).
  const tieBand = cheapest ? usable.filter((o) => o.landedCost <= cheapest.landedCost * (1 + NEAR_TIE)) : [];
  const byQuality = [...tieBand].sort((a, b) => qualityScore(b) - qualityScore(a) || a.landedCost - b.landedCost);
  const best = byQuality[0] ?? null;
  const runnerUp = sorted.find((o) => o !== best) ?? null;

  let bestReason: string | null = null;
  if (best) {
    const parts: string[] = [];
    if (cheapest && best !== cheapest) {
      // 최저가를 제친 이유를 반드시 말한다 — 안 그러면 "왜 더 비싼 걸 골랐냐"가 된다.
      parts.push(
        `최저가(${cheapest.source} ${won(cheapest.landedCost)}원)보다 ${won(best.landedCost - cheapest.landedCost)}원 비싸지만 ` +
          `품질 근거가 낫습니다(${describeQuality(best)} vs ${describeQuality(cheapest)}) — ` +
          `값 차이가 ${(NEAR_TIE * 100).toFixed(0)}% 안이라 품질을 우선했습니다`,
      );
    } else {
      parts.push(`실질 원가 ${won(best.landedCost)}원으로 가장 쌉니다`);
      if (runnerUp) {
        const gap = runnerUp.landedCost - best.landedCost;
        const ratio = best.landedCost > 0 ? gap / best.landedCost : 0;
        parts.push(
          `2위(${runnerUp.source} ${won(runnerUp.landedCost)}원)보다 ${won(gap)}원(${(ratio * 100).toFixed(0)}%) 쌉니다`,
        );
      }
    }
    parts.push(`품질 ${describeQuality(best)}`);
    if (best.costIsFloor) parts.push("국제배송비가 빠진 **하한**이라 실제는 더 듭니다");
    if (best.initialCapital && best.initialCapital > 0) {
      parts.push(`초기 발주금 ${won(best.initialCapital)}원이 먼저 묶입니다`);
    }
    bestReason = parts.join(" · ");
  }

  return { options: sorted, best, bestReason, excluded };
}

/** 국내 도매 매물을 비교 가능한 모양으로. 셀러가 무는 배송비를 원가에 넣는다. */
export function domesticOption(input: {
  source: "도매매" | "도매꾹";
  title: string;
  url: string;
  price: number;
  shipFee: number | null;
  shipBearer: string | null;
  moq: number | null;
}): SupplyOption {
  // 착불이면 구매자가 낸다 — 우리 원가가 아니다.
  const borne = input.shipBearer === "C" ? 0 : (input.shipFee ?? 0);
  const notes: string[] = [];
  if (input.shipFee == null) notes.push("배송비가 매물에 없어 0으로 두고 계산했습니다");
  if (input.source === "도매매") notes.push("위탁이라 재고를 갖지 않습니다");
  return {
    source: input.source,
    title: input.title,
    url: input.url,
    price: input.price,
    landedCost: input.price + borne,
    costIsFloor: input.shipFee == null,
    moq: input.moq,
    // 위탁은 재고를 안 갖는다 — 발주금이 묶이지 않는다.
    initialCapital: input.source === "도매매" ? 0 : input.price * Math.max(input.moq ?? 1, 1),
    // 도매꾹·도매매는 상품 평점을 주지 않는다 — 없는 것을 0 으로 꾸미지 않는다.
    rating: null,
    reviewCount: null,
    notes,
  };
}

/** 사이트 이름을 우리 어휘로. 모르는 곳은 그대로 두지 않고 판별 실패로 남긴다. */
export function toSupplySource(site: string | null, url: string): SupplySource | null {
  const hay = `${site ?? ""} ${url}`.toLowerCase();
  if (/1688/.test(hay)) return "1688";
  if (/taobao|淘宝|타오바오/.test(hay)) return "타오바오";
  if (/aliexpress|알리익스프레스/.test(hay)) return "알리익스프레스";
  if (/alibaba/.test(hay)) return "알리바바";
  if (/temu|테무/.test(hay)) return "테무";
  return null;
}

/**
 * 해외 주소가 **상품 한 건의 상세 페이지**인가. 허용 패턴만 통과한다 — 카테고리·검색·키워드 모음 페이지는 매입처가 아니다.
 *
 * 🔴 실측(2026-09-26, 초안 alternatives 289건): 상품 상세는 49건뿐이고 232건이 카테고리·검색 페이지였다
 *    (alibaba /wholesale · /countrysearch · /discover · electronics.alibaba.com/product/{키워드} · wiki.1688 ·
 *    s.1688.com/kq · taobao /list/product · aliexpress /w/wholesale-…). 그런 주소의 "가격"은 목록 한 칸의 값이라
 *    그 상품을 그 값에 산다는 근거가 아니다.
 * 허용(상품 번호가 주소에 박힌 것만):
 *   aliexpress /item/{번호}.html · alibaba /product-detail/{이름}_{번호}.html · alibaba /product-introduction/{이름}_{번호}.html
 *   temu …-g-{번호}.html · 1688 detail.1688.com/offer/{번호}.html · taobao item.taobao.com/item.htm?id={번호} · pcdetail.taobao.com/{식별자}.html
 * 🔴 alibaba /product-introduction/ 은 상세로 본다 — 근거: 주소 끝이 /product-detail/ 과 같은 모양의 상품 번호(_1600…)라
 *    한 상품을 가리킨다(실측 초안 46건 전부 `{이름}_{번호}.html`). 번호 없는 electronics.alibaba.com/product/{키워드} 는
 *    키워드 모음 페이지라 뺀다. 페이지를 직접 열어 확인하지는 않았다(외부 호출 없이 주소 모양으로만 판정).
 */
export function isOverseasProductUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    // 절대 주소가 아니면 열 수 있는 상품 페이지가 아니다
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (on("aliexpress.com")) return /^\/item\/\d+\.html$/.test(path);
  if (on("alibaba.com")) return /^\/(?:product-detail|product-introduction)\/[^/]*_\d+\.html$/.test(path);
  if (on("temu.com")) return /-g-\d+\.html$/.test(path);
  if (on("1688.com")) return host === "detail.1688.com" && /^\/offer\/\d+\.html$/.test(path);
  if (on("taobao.com")) {
    if (host === "item.taobao.com") return path === "/item.htm" && /^\d+$/.test(url.searchParams.get("id") ?? "");
    return host === "pcdetail.taobao.com" && /^\/[^/]+\.html$/.test(path);
  }
  return false;
}

/**
 * 해외 검색 결과에서 상품 상세 주소만 남긴다. 버린 수를 매입처별로 세어 사유 문장으로 돌려준다(조용히 줄이지 않는다).
 * 사유는 버린 것이 없으면 null.
 */
export function keepOverseasProducts<T extends { url: string | null; site: string | null }>(
  items: readonly T[],
): { kept: T[]; dropped: number; note: string | null } {
  const kept: T[] = [];
  const bySource = new Map<string, number>();
  for (const item of items) {
    if (item.url && isOverseasProductUrl(item.url)) {
      kept.push(item);
      continue;
    }
    const label = item.url ? (toSupplySource(item.site, item.url) ?? "기타") : "주소 없음";
    bySource.set(label, (bySource.get(label) ?? 0) + 1);
  }
  const dropped = items.length - kept.length;
  const note = dropped
    ? `상품 상세가 아닌 주소(카테고리·검색 페이지) ${dropped}건 제외 — ${[...bySource].map(([k, n]) => `${k} ${n}`).join(" · ")}`
    : null;
  return { kept, dropped, note };
}

/** 최소 주문 수량 표기("1000件"·"2 pieces"·"MOQ: 1,000")에서 첫 수를 읽는다. 수가 없거나 0 이하면 null(모름) */
export function parseMoq(text: string | null): number | null {
  const token = /\d[\d,]*/.exec(text ?? "")?.[0];
  const n = token ? Number(token.replace(/,/g, "")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 해외 후보를 비교 가능한 모양으로. 관세 반영 원가가 없으면 원가를 못 세운 것으로 둔다. */
export function overseasOption(input: {
  title: string;
  site: string | null;
  url: string;
  priceKrw: number | null;
  landedKrw: number | null;
  shippingMissing: boolean;
  moq?: number | null;
  rating?: number | null;
  reviewCount?: number | null;
}): SupplyOption | null {
  const source = toSupplySource(input.site, input.url);
  if (!source) return null;
  const notes: string[] = [];
  if (input.shippingMissing) {
    notes.push("국제배송비가 공표되지 않아 원가는 하한입니다 — 실주문으로 확인해야 합니다");
  }
  notes.push("통관·리드타임이 국내 도매보다 깁니다");
  return {
    source,
    title: input.title,
    url: input.url,
    price: input.priceKrw ?? 0,
    landedCost: input.landedKrw ?? 0,
    costIsFloor: input.shippingMissing,
    moq: input.moq ?? null,
    initialCapital: input.landedKrw != null && input.moq ? input.landedKrw * input.moq : null,
    rating: input.rating ?? null,
    reviewCount: input.reviewCount ?? null,
    notes,
  };
}
