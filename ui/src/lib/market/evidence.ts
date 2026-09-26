import type { MarketOverseas, MarketSaleLine, MarketSellerRow } from "../api/contract/market";
import type { OverseasAlt } from "../api/contract/skus";

/**
 * 시장 근거 패널(MarketEvidence.svelte)의 표시 규칙 — 순수 함수(시험 대상: ui/tests/market.test.ts).
 * 🔴 모름(null)과 기록 없음(unrecorded — 옛 초안·옛 대조)을 다른 말로 보인다. 0 으로 메우지 않는다.
 */

const num = new Intl.NumberFormat("ko-KR");
const won = (n: number) => `${num.format(Math.round(n))}원`;

export const UNRECORDED = "기록 없음";
export const UNKNOWN = "모름";

/** 판매몰 칸 */
export function mallText(r: MarketSellerRow): string {
  if (r.unrecorded.includes("mall")) return UNRECORDED;
  return r.mall ?? UNKNOWN;
}

/** 배송비 칸 — 0 무료 · null 모름 · 옛 기록 기록 없음 */
export function shippingText(r: MarketSellerRow): string {
  if (r.unrecorded.includes("shippingFee")) return UNRECORDED;
  if (r.shippingFee === null) return UNKNOWN;
  return r.shippingFee === 0 ? "무료" : won(r.shippingFee);
}

/** 합계 칸 — 배송비를 모르면 합계도 모른다(상품가만으로 채우지 않는다) */
export function totalText(r: MarketSellerRow): string {
  if (r.total !== null) return won(r.total);
  return r.unrecorded.includes("shippingFee") ? UNRECORDED : UNKNOWN;
}

/** 판매 흔적 배지 — tone: ok 있음 · bad 없음 · warn 모름/기록 없음 */
export function soldBadge(r: MarketSellerRow): { text: string; tone: "ok" | "bad" | "warn"; count: string } {
  if (r.unrecorded.includes("reviewCount")) return { text: "판매 흔적 기록 없음", tone: "warn", count: UNRECORDED };
  if (r.sold === "sold") return { text: "판매 흔적 있음", tone: "ok", count: `리뷰 ${num.format(r.reviewCount ?? 0)}` };
  if (r.sold === "listed") return { text: "판매 흔적 없음", tone: "bad", count: "리뷰 0" };
  return { text: "판매 흔적 모름", tone: "warn", count: `리뷰 ${UNKNOWN}` };
}

/** 링크 버튼 말 — product 상품 열기 · search 네이버에서 찾기 */
export function linkLabel(kind: "product" | "search"): string {
  return kind === "product" ? "상품 열기" : "네이버에서 찾기";
}

/**
 * 내 판매가가 시장 가격대(최저~최고)의 어디인가. 판매가·가격대를 모르면 null.
 * 가격대 안이면 최저에서 몇 % 지점인지(최저=0% · 최고=100%).
 */
export function pricePosition(my: number | null, range: MarketSaleLine["range"]): string | null {
  if (my === null || !(my > 0) || range === null) return null;
  const band = `시장 ${won(range.low)}~${won(range.high)}(${range.label})`;
  if (my < range.low) return `내 판매가 ${won(my)} — ${band} 최저보다 ${won(range.low - my)} 낮음`;
  if (my > range.high) return `내 판매가 ${won(my)} — ${band} 최고보다 ${won(my - range.high)} 높음`;
  if (range.high === range.low) return `내 판매가 ${won(my)} — ${band}와 같음`;
  const at = Math.round(((my - range.low) / (range.high - range.low)) * 100);
  return `내 판매가 ${won(my)} — ${band} 중 최저에서 ${at}% 지점`;
}

/**
 * SKU 화면 [해외 교차 확인](#20) 결과 → 패널의 해외 칸. 수입원가 싼 순(모르는 값은 뒤).
 * 서버(lib/exa.ts keepOverseasProducts)가 상품 상세 주소만 남겼고, 거른 수는 검색어 설명(translateNote)에 실린다.
 */
export function overseasFromCrosscheck(items: readonly OverseasAlt[], note: string | null): MarketOverseas {
  const rows = items
    .map((a) => ({
      platform: a.site,
      title: a.name,
      landedCost: a.landedKrw,
      priceNote:
        [
          a.landedKrw === null ? (a.landedReason ?? "수입원가를 내지 못했습니다") : null,
          a.landedKrw !== null && a.shippingMissing ? "국제배송 미표기 — 원가는 하한" : null,
          a.dutyLabel,
          a.marginUnit !== null && a.marginRate !== null
            ? `같은 판매가 기준 개당 ${won(a.marginUnit)} · ${(a.marginRate * 100).toFixed(1)}%${a.pass === null ? "" : a.pass ? " 최소마진 이상" : " 최소마진 미달"}`
            : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
      moq: a.moq,
      moqRecorded: true,
      url: a.url,
    }))
    .sort((a, b) => (a.landedCost === null ? (b.landedCost === null ? 0 : 1) : b.landedCost === null ? -1 : a.landedCost - b.landedCost));
  return { origin: "crosscheck", rows, note: rows.length ? note : ["해외 후보가 없습니다", note].filter(Boolean).join(" · ") };
}
