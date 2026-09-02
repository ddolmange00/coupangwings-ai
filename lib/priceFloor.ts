import { calcMargin } from "./margin.ts";
import { readCosts } from "./costs.ts";

/**
 * 가격 하한 경보 — "가격조정 버튼이 자동으로 눌려 멋대로 하향"(SOURCING-REPORT §4-5, 민변 1차 신고).
 *
 * 🔴 실존 위협이다. 판매자는 알아차리기 어렵고, 하향된 가격으로 계속 팔리면 팔수록 손해다.
 * 🔴 원가가 없으면 **판정하지 않는다** — 하한을 지어내면 거짓 경보가 된다.
 */

export type FloorStatus = "ok" | "below" | "unknown";

export interface FloorCheck {
  status: FloorStatus;
  /** 손익분기가(원). 원가 없으면 null */
  floor: number | null;
  price: number | null;
  reason: string;
}

/**
 * 내 상품 판매가를 손익분기가와 대조한다.
 * @param key 원가 장부 키(sellerProductId 문자열 또는 상품명)
 */
export function checkFloor(key: string | null, price: number | null): FloorCheck {
  if (price == null || !Number.isFinite(price) || price <= 0) {
    return { status: "unknown", floor: null, price, reason: "판매가를 확인하지 못했습니다" };
  }
  const costs = readCosts();
  const entry = key ? costs[key] : undefined;
  if (!entry) {
    return {
      status: "unknown",
      floor: null,
      price,
      reason: "하한 판정 불가 — 원가 입력 필요",
    };
  }

  const floor = calcMargin({
    sellPrice: 0,
    costPrice: entry.cost,
    shippingFee: entry.shipping,
    shippingBearer: entry.shipping > 0 ? "P" : "C",
  }).breakEvenPrice;

  if (price < floor) {
    return {
      status: "below",
      floor,
      price,
      reason: `판매가 ${price.toLocaleString("ko-KR")}원이 손익분기 ${floor.toLocaleString("ko-KR")}원보다 낮습니다 — 팔수록 손해입니다`,
    };
  }
  return {
    status: "ok",
    floor,
    price,
    reason: `손익분기 ${floor.toLocaleString("ko-KR")}원 이상`,
  };
}

/** 민변 사례 근거 — 툴팁에 그대로 띄운다 */
export const FLOOR_ALERT_BASIS =
  "민변 1차 신고 사례: 쿠팡 가격조정 기능이 자동으로 가격을 하향시키고 판매자가 알아차리기 어렵다는 신고가 접수됐습니다. 마진 하한 가드가 감시해야 할 실존 위협입니다(SOURCING-REPORT §4-5).";
