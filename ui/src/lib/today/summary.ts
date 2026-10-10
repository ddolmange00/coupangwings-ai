import type { CallFail, Fetcher } from "../api/client";
import type { OperationsSummaryRes } from "../api/contract/operations";
import { fetchOperationsSummary } from "../api/operations";

/**
 * 홈 방식별 요약 — GET /api/v2/operations/summary(운영 백엔드 소유, 호출은 $lib/api/operations).
 * 홈은 오늘(#7)이 끝난 뒤에 부른다(+page.ts): 요약은 송장 대기 주문을 오늘과 같은 쿠팡 캐시 키(home:orders:INSTRUCT:d7)로 읽어
 * 오늘 다음이면 실호출이 없고, 동시에 부르면 쿠팡 요청 한도(429)에 걸릴 수 있다.
 * 경로가 없는 서버(404 — 옛 빌드)면 그 사실을 사유로 — 화면은 방식 줄에 "모름"과 사유를 그린다.
 */
export async function fetchHomeSummary(fetcher?: Fetcher): Promise<OperationsSummaryRes | CallFail> {
  const r = await fetchOperationsSummary(fetcher);
  if (!r.ok && "status" in r && r.status === 404) return { ...r, reason: "방식별 요약 API 가 이 서버에 없습니다(HTTP 404)" };
  return r;
}
