import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type {
  DraftAutofillRes,
  DraftsAutofillRes,
  DraftFromSkuReq,
  DraftFromSkuRes,
  Decision,
  DecisionReq,
  DecisionRes,
  DraftContentRes,
  DraftEditReq,
  DraftEditRes,
  DraftRes,
  DraftsRes,
  DraftStatus,
  DraftTrashRes,
  ImageScanRes,
  PreviewReq,
  PreviewRes,
  RebuildRes,
  RegisterMarginReq,
  RegisterMarginRes,
  RegisterPrepareRes,
  RegisterReq,
  RegisterRes,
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

/** 이미지 문구 검사 — 비전 모델로 사진 속 문구를 읽는다(수십 초~수 분). 쓰기는 검사 결과 한 행뿐 */
export function scanDraftImages(id: string): Promise<ImageScanRes | CallFail> {
  return sendJson<ImageScanRes>("POST", `${draftPath(id)}/image-scan`, undefined);
}

/** #32 */
export function saveDraftEdit(id: string, edit: DraftEditReq): Promise<DraftEditRes | CallFail> {
  return sendJson<DraftEditRes>("PATCH", draftPath(id), edit);
}

export function trashDraft(id: string): Promise<DraftTrashRes | CallFail> {
  return sendJson<DraftTrashRes>("DELETE", draftPath(id), undefined);
}

export function restoreDraft(id: string): Promise<DraftTrashRes | CallFail> {
  return sendJson<DraftTrashRes>("POST", `${draftPath(id)}/restore`, undefined);
}

/** #34 — 저장 없이 계산만 */
export function previewDraft(req: PreviewReq, signal?: AbortSignal): Promise<PreviewRes | CallFail> {
  return sendJson<PreviewRes>("POST", "/api/v2/register/preview", req, { signal });
}

/** #33 등록 재료 — 외부 조회가 있다(도매꾹·쿠팡 메타). 버튼에서만 부른다 */
export function prepareRegister(draftId: string, category: string | null): Promise<RegisterPrepareRes | CallFail> {
  const sp = new URLSearchParams({ draftId });
  if (category) sp.set("category", category);
  return getJson<RegisterPrepareRes>(`/api/v2/register/prepare?${sp.toString()}`);
}

/** 등록 화면 원가·최소마진가·마진 재계산(계산만) — 판매가·수량을 바꿀 때 */
export function registerMargin(req: RegisterMarginReq, signal?: AbortSignal): Promise<RegisterMarginRes | CallFail> {
  return sendJson<RegisterMarginRes>("POST", "/api/v2/register/margin", req, { signal });
}

/** #28b SKU 하나로 초안 만들기 — 수 분(사진·판독·검수까지 끝난 뒤 응답) */
export function draftFromSku(req: DraftFromSkuReq): Promise<DraftFromSkuRes | CallFail> {
  return sendJson<DraftFromSkuRes>("POST", "/api/v2/drafts/from-sku", req);
}

/** #35 🔴 쿠팡 등록(쓰기) */
export function registerDraft(req: RegisterReq): Promise<RegisterRes | CallFail> {
  return sendJson<RegisterRes>("POST", "/api/v2/register", req);
}

/** 원격 사진을 작업대 서버를 거쳐 받는다(공급사 핫링크 차단 회피) — 옛 /api/img(#36 은 이 경로를 옮길 예정) */
export function imgSrc(url: string): string {
  return `/api/img?u=${encodeURIComponent(url)}`;
}

/** 상세 내용 블록 채우기 — 사진 글자(이미지 문구 검사 결과)·사양에서 근거 있는 줄만(LLM 1회 · 수십 초). 사람이 고친 블록은 덮지 않는다 */
export function fillDraftContent(id: string): Promise<DraftContentRes | CallFail> {
  return sendJson<DraftContentRes>("POST", `${draftPath(id)}/content`, undefined);
}

/** 빈 칸 자동 채우기 한 건 — 등록 재료를 모아 근거 있는 빈 칸만 채워 저장(외부 조회 수 초 · 쿠팡 쓰기 없음) */
export function autofillDraft(id: string): Promise<DraftAutofillRes | CallFail> {
  return sendJson<DraftAutofillRes>("POST", `${draftPath(id)}/autofill`, undefined);
}

/** 빈 칸 자동 채우기 일괄 — 상태의 초안을 하나씩(수십 초~수 분). scan = 이미지 문구 검사가 없는 초안을 먼저 검사(초안마다 수십 초) */
export function autofillDrafts(status: DraftStatus, scan: boolean): Promise<DraftsAutofillRes | CallFail> {
  return sendJson<DraftsAutofillRes>("POST", "/api/v2/drafts/autofill", { status, scan });
}
