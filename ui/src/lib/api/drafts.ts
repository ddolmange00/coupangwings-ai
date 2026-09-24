import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type {
  Decision,
  DecisionReq,
  DecisionRes,
  DraftEditReq,
  DraftEditRes,
  DraftRes,
  DraftsRes,
  DraftStatus,
  PreviewReq,
  PreviewRes,
  RebuildRes,
} from "./contract/drafts";

/** S7·S8 호출 — #28~#32 · #34(ui/README.md A-7). 초안 id 는 경로 조각이라 encodeURIComponent 로 싼다. */

const draftPath = (id: string) => `/api/v2/drafts/${encodeURIComponent(id)}`;

/** #28 */
export function fetchDrafts(status: DraftStatus, q: string | null, fetcher?: Fetcher): Promise<DraftsRes | CallFail> {
  const sp = new URLSearchParams({ status });
  if (q) sp.set("q", q);
  return getJson<DraftsRes>(`/api/v2/drafts?${sp.toString()}`, { fetcher });
}

/** #29 */
export function fetchDraft(id: string, fetcher?: Fetcher): Promise<DraftRes | CallFail> {
  return getJson<DraftRes>(draftPath(id), { fetcher });
}

/** #30 */
export function decideDraft(id: string, decision: Decision, note = ""): Promise<DecisionRes | CallFail> {
  const body: DecisionReq = { decision, note };
  return sendJson<DecisionRes>("POST", `${draftPath(id)}/decision`, body);
}

/** #31 — 수 분 걸린다 */
export function rebuildDraft(id: string): Promise<RebuildRes | CallFail> {
  return sendJson<RebuildRes>("POST", `${draftPath(id)}/rebuild`, undefined);
}

/** #32 */
export function saveDraftEdit(id: string, edit: DraftEditReq): Promise<DraftEditRes | CallFail> {
  return sendJson<DraftEditRes>("PATCH", draftPath(id), edit);
}

/** #34 — 저장 없이 계산만 */
export function previewDraft(req: PreviewReq, signal?: AbortSignal): Promise<PreviewRes | CallFail> {
  return sendJson<PreviewRes>("POST", "/api/v2/register/preview", req, { signal });
}

/** 원격 사진을 작업대 서버를 거쳐 받는다(공급사 핫링크 차단 회피) — 옛 /api/img(#36 은 이 경로를 옮길 예정) */
export function imgSrc(url: string): string {
  return `/api/img?u=${encodeURIComponent(url)}`;
}
