import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths.ts";

/**
 * 등록 상품 장부 — `data/listings.json`.
 *
 * 🔴 품절 감시 워처(P2-5)의 입력이다. 내가 쿠팡에 올린 상품이 **어느 도매꾹 원상품에서
 *    왔는지**를 기록해두지 않으면, 원상품이 품절돼도 앱이 알 방법이 없다.
 *    품절은 위탁 1번 사망원인이다(SOURCING-REPORT §4-1).
 *
 * costs.json 과 같은 파일 기록 패턴 — sourcing.db 읽기전용 계약과 무관하다.
 */
const FILE = () => dataPath("listings.json");

export interface Listing {
  /** 쿠팡 등록 후 받은 상품 ID */
  coupang_product_id: string;
  /** 도매꾹 원상품 번호 — 감시 대상 */
  dome_no: string;
  market: string;
  name: string;
  /** 등록 시점 도매꾹 단가 — 감시의 가격 인상(price_up) 판정 기준가 */
  supplyPrice?: number;
  /**
   * supplyPrice 를 잰 원가 기준. "purchaseCost" = lib/margin.ts purchaseCost(해당 시장·최소 주문 수량 구간가, 2026-09-24~).
   * 없으면 그 전 등록분(옛 기준) — 감시(lib/watch.ts currentCost)가 기준가와 같은 기준으로 현재 원가를 잰다.
   */
  supplyPriceBasis?: "purchaseCost";
  /** 등록 시점 배송비 — 기준가 맥락 보존용 */
  shipFee?: number;
  /**
   * 옵션 등록(쿠팡 아이템 여러 개)일 때 옵션 연결 — 도매꾹 조합 키 ↔ 쿠팡 아이템 이름 · 등록 시점 추가금. 감시(lib/watch.ts)가 옵션별 품절·변경·추가금 인상을 이 연결로 잰다(발주도 쓸 연결).
   * 🔴 쿠팡 vendorItemId 는 상품 생성 응답에 없다 — itemName(아이템마다 겹치지 않는다)으로 잇는다. 옵션 없이 올린 상품은 없다.
   */
  options?: { key: string; label: string; itemName: string; addPrice?: number }[];
  /** 등록한 초안 id(검수·등록 화면 경로). 같은 초안 재등록을 막는 데 쓴다. 2026-10-10 이전 등록분은 없다 */
  draftId?: string;
  /** 쿠팡 주문 1건에 보내는 개수(구매옵션 수량 — lib/coupangAttributes.ts unitsPerSale). 발주 수량 = 주문 수량 × 이 값. 2026-10-01 이전 등록분은 없다 */
  unitsPerSale?: number;
  /**
   * 매입 방식(CP-28). 없으면 domestic(도매꾹·도매매 — 2026-10-10 이전 등록 전부). 해외 매입이면 dome_no 는 비우고 아래 source* 를 쓴다.
   * 🔴 쓰는 쪽(등록 라우트)은 2단계 — 지금은 주문 발주 안내(app/api/v2/_lib/orders.ts)가 읽기만 한다.
   */
  sourcingMode?: "domestic" | "overseas_stock" | "overseas_proxy";
  /** 해외 매입처 플랫폼(1688·taobao·aliexpress·temu) */
  sourcePlatform?: string;
  /** 해외 매입처 상품 ID — 판매자 상품코드 OVS-…-{상품ID} 와 같다 */
  sourceItemId?: string;
  /** 해외 매입처 상품 주소 — 테무처럼 ID 만으로 주소를 못 만드는 플랫폼 때문에 원문을 둔다 */
  sourceUrl?: string;
  registered_at: string;
  /**
   * 쿠팡에서 삭제한 시각(2026-10-14~). 줄을 지우지 않고 표시만 한다 — 삭제 전에 들어온 주문의 발주 안내·운영 원장이
   * 이 줄로 도매 상품을 찾는다. 감시·점검·재등록 막기처럼 "지금 팔고 있는 상품"을 보는 쪽은 activeListings() 를 쓴다.
   */
  deletedAt?: string;
  /** 삭제를 누른 사람(쿠키 이름) — 없으면 null */
  deletedBy?: string | null;
}

export function readListings(): Listing[] {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf-8"));
    return Array.isArray(j) ? (j as Listing[]) : [];
  } catch {
    return [];
  }
}

/** 지금 쿠팡에 있는 상품만 — 삭제 표시(deletedAt)된 줄을 뺀다. 감시·등록 점검·재등록 막기·홈 집계가 쓴다 */
export function activeListings(): Listing[] {
  return readListings().filter((l) => !l.deletedAt);
}

/**
 * 쿠팡 삭제를 장부에 표시한다 — 줄은 남긴다(위 deletedAt 설명). 장부에 없는 상품이면 null(이 앱으로 등록하지 않은 상품).
 * 🔴 쓰기 실패는 예외로 올린다 — 호출부가 "삭제는 됐지만 장부 표시 실패"를 사유로 돌려준다.
 */
export function markListingDeleted(coupangProductId: string, by: string | null, at = new Date()): Listing | null {
  const list = readListings();
  const i = list.findIndex((l) => l.coupang_product_id === coupangProductId);
  if (i < 0) return null;
  const next: Listing = { ...list[i]!, deletedAt: at.toISOString(), deletedBy: by };
  list[i] = next;
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`, "utf-8");
  return next;
}

/**
 * 장부 파일이 **깨진** 것인지 진단한다 — readListings 의 빈 배열이
 * "등록 이력 없음"인지 "파일 손상"인지 구분해 사유로 올리기 위한 것.
 * 파일이 아예 없으면 정상(null)이다.
 */
export function listingsFileIssue(): string | null {
  const file = FILE();
  if (!fs.existsSync(file)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf-8"));
    return Array.isArray(j) ? null : "listings.json 이 배열 형식이 아닙니다 — 장부가 손상됐습니다";
  } catch (e) {
    return `listings.json 을 읽지 못했습니다 — ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** 등록 성공 시 1건 추가. 같은 상품 재등록이면 최신으로 갱신한다. */
export function addListing(entry: Omit<Listing, "registered_at">): Listing[] {
  const list = readListings().filter(
    (l) => l.coupang_product_id !== entry.coupang_product_id,
  );
  list.push({ ...entry, registered_at: new Date().toISOString() });
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`, "utf-8");
  return list;
}
