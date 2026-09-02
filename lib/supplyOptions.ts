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
}

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");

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
    usable.push(option);
  }

  const sorted = [...usable].sort((a, b) => a.landedCost - b.landedCost);
  const best = sorted[0] ?? null;
  const runnerUp = sorted[1] ?? null;

  let bestReason: string | null = null;
  if (best) {
    const parts = [`실질 원가 ${won(best.landedCost)}원으로 가장 쌉니다`];
    if (runnerUp) {
      const gap = runnerUp.landedCost - best.landedCost;
      const ratio = best.landedCost > 0 ? gap / best.landedCost : 0;
      parts.push(
        `2위(${runnerUp.source} ${won(runnerUp.landedCost)}원)보다 ${won(gap)}원(${(ratio * 100).toFixed(0)}%) 쌉니다`,
      );
    }
    // 🔴 싸다고 다가 아니다 — 하한값이면 그렇게 말한다.
    if (best.costIsFloor) {
      parts.push("다만 국제배송비가 빠진 **하한**이라 실제는 더 듭니다");
    }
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

/** 해외 후보를 비교 가능한 모양으로. 관세 반영 원가가 없으면 원가를 못 세운 것으로 둔다. */
export function overseasOption(input: {
  title: string;
  site: string | null;
  url: string;
  priceKrw: number | null;
  landedKrw: number | null;
  shippingMissing: boolean;
  moq?: number | null;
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
    notes,
  };
}
