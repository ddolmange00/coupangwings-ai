import { sendJson, type CallFail } from "./client";
import type { GoogleShoppingReq, GoogleShoppingRes } from "./contract/google";

/** 구글 쇼핑 판매 목록 — 🔴 외부 호출 · Bright Data 월 무료 크레딧 1 사용. 버튼에서만 부른다 */
export function searchGoogleShopping(req: GoogleShoppingReq): Promise<GoogleShoppingRes | CallFail> {
  return sendJson<GoogleShoppingRes>("POST", "/api/v2/market/google", req);
}
