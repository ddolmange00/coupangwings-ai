import { getJson, type CallFail, type Fetcher } from "./client";
import type { FunnelRes } from "./contract/funnel";

/** 판매 퍼널 — 저장분만 읽는다(쿠팡 호출 없음). 경로가 없는 옛 서버(404)면 그 사실을 사유로 */
export async function fetchFunnel(fetcher?: Fetcher): Promise<FunnelRes | CallFail> {
  const r = await getJson<FunnelRes>("/api/v2/funnel", { fetcher });
  if (!r.ok && "status" in r && r.status === 404) return { ...r, reason: "판매 퍼널 API 가 이 서버에 없습니다(HTTP 404)" };
  return r;
}
