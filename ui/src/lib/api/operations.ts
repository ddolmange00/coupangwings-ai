import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type {
  OperationsSummaryRes,
  ProxyTaskUpdateReq,
  ProxyTaskUpdateRes,
  ProxyTasksRes,
  StockLotReq,
  StockLotRes,
  StockRes,
  StockSettingReq,
  StockSettingRes,
} from "./contract/operations";

/**
 * 매입 방식별 운영 — app/api/v2/operations/**. 쓰기는 전부 이 앱 장부(sourcing.db)만 바꾼다(쿠팡 쓰기 아님).
 *   GET  /api/v2/operations/proxy-tasks      해외 구매대행 할 일(송장 대기 주문 + 진행 기록)
 *   POST /api/v2/operations/proxy-tasks      단계·해외 주문번호·배대지 송장·실결제액
 *   GET  /api/v2/operations/stock            사입 재고(재고 장부 + 등록 장부)
 *   POST /api/v2/operations/stock/lots       해외 발주 · 입고 · 조정
 *   POST /api/v2/operations/stock/settings   다시 주문할 수량 기준
 *   GET  /api/v2/operations/summary          홈 — 방식별 요약
 */

export function fetchProxyTasks(fetcher?: Fetcher): Promise<ProxyTasksRes | CallFail> {
  return getJson<ProxyTasksRes>("/api/v2/operations/proxy-tasks", { fetcher });
}
export function updateProxyTask(req: ProxyTaskUpdateReq): Promise<ProxyTaskUpdateRes | CallFail> {
  return sendJson<ProxyTaskUpdateRes>("POST", "/api/v2/operations/proxy-tasks", req);
}
export function fetchStock(fetcher?: Fetcher): Promise<StockRes | CallFail> {
  return getJson<StockRes>("/api/v2/operations/stock", { fetcher });
}
export function addStockLot(req: StockLotReq): Promise<StockLotRes | CallFail> {
  return sendJson<StockLotRes>("POST", "/api/v2/operations/stock/lots", req);
}
export function setReorderAt(req: StockSettingReq): Promise<StockSettingRes | CallFail> {
  return sendJson<StockSettingRes>("POST", "/api/v2/operations/stock/settings", req);
}
export function fetchOperationsSummary(fetcher?: Fetcher): Promise<OperationsSummaryRes | CallFail> {
  return getJson<OperationsSummaryRes>("/api/v2/operations/summary", { fetcher });
}
