import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type {
  CriteriaProfile,
  CriteriaRes,
  CriteriaSaveRes,
  DailyRunRes,
  MarketsRes,
  MarketsSaveReq,
  RunsRes,
  SourcingCriteria,
  SyncRes,
  TrialRes,
} from "./contract/setup";

/** S6 호출 — #21~#27 */

export function fetchCriteria(fetcher?: Fetcher): Promise<CriteriaRes | CallFail> {
  return getJson<CriteriaRes>("/api/v2/sourcing/criteria", { fetcher });
}
export function saveCriteria(profile: CriteriaProfile, criteria: SourcingCriteria): Promise<CriteriaSaveRes | CallFail> {
  return sendJson<CriteriaSaveRes>("PUT", `/api/v2/sourcing/criteria?profile=${profile}`, criteria);
}
export function fetchTrial(keyword: string, criteria: SourcingCriteria, signal?: AbortSignal): Promise<TrialRes | CallFail> {
  const sp = new URLSearchParams({ keyword, criteria: JSON.stringify(criteria) });
  return getJson<TrialRes>(`/api/v2/sourcing/criteria/trial?${sp.toString()}`, { signal });
}
export function fetchMarkets(fetcher?: Fetcher): Promise<MarketsRes | CallFail> {
  return getJson<MarketsRes>("/api/v2/sourcing/markets", { fetcher });
}
export function saveMarkets(req: MarketsSaveReq): Promise<MarketsRes | CallFail> {
  return sendJson<MarketsRes>("PUT", "/api/v2/sourcing/markets", req);
}
export function fetchRuns(fetcher?: Fetcher): Promise<RunsRes | CallFail> {
  return getJson<RunsRes>("/api/v2/sourcing/runs", { fetcher });
}
export function startDailyRun(): Promise<DailyRunRes | CallFail> {
  return sendJson<DailyRunRes>("POST", "/api/v2/sourcing/daily-run", undefined);
}
export function syncDrafts(): Promise<SyncRes | CallFail> {
  return sendJson<SyncRes>("POST", "/api/v2/drafts/sync", undefined);
}
