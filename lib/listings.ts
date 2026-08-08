import fs from "node:fs";
import path from "node:path";

/**
 * 등록 상품 장부 — `data/listings.json`.
 *
 * 🔴 품절 감시 워처(P2-5)의 입력이다. 내가 쿠팡에 올린 상품이 **어느 도매꾹 원상품에서
 *    왔는지**를 기록해두지 않으면, 원상품이 품절돼도 앱이 알 방법이 없다.
 *    품절은 위탁 1번 사망원인이다(SOURCING-REPORT §4-1).
 *
 * costs.json 과 같은 파일 기록 패턴 — sourcing.db 읽기전용 계약과 무관하다.
 */
const FILE = () => path.join(process.cwd(), "..", "data", "listings.json");

export interface Listing {
  /** 쿠팡 등록 후 받은 상품 ID */
  coupang_product_id: string;
  /** 도매꾹 원상품 번호 — 감시 대상 */
  dome_no: string;
  market: string;
  name: string;
  registered_at: string;
}

export function readListings(): Listing[] {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf-8"));
    return Array.isArray(j) ? (j as Listing[]) : [];
  } catch {
    return [];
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
