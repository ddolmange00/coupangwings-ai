import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import type { AutofillDraftResult, DraftStatus, DraftsAutofillRes, RegisterPrepare, RegisterPrepareRes } from "@/ui/src/lib/api/contract/drafts";
import type { StatusRes } from "@/ui/src/lib/api/contract/status";
import { isDetailBlock, type DetailBlock } from "@/ui/src/lib/api/contract/detailContent";
import { GET as registerPrepare } from "@/app/api/v2/register/prepare/route";
import { GET as statusNow } from "@/app/api/v2/status/route";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { supplierDetailContent } from "@/lib/domeggook";
import { readScanLines } from "@/lib/draftDetailContent";
import { renderDraft } from "@/lib/draftRender";
import { readScan } from "@/lib/imageClaims";
import { readLogo } from "@/lib/trademarkLogo";
import { draftModeOf, draftRegistrationPending, readDraft, recordReview, saveSections, searchDrafts, type ProductDraft } from "@/lib/productDraft";
import { autofillRegistration, gateSummary, summarizeAutofill, type AutofillFacts } from "@/lib/registrationAutofill";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { readSupplierRead, runSupplierRead, saveSupplierRead } from "@/lib/supplierRead";
import { resolveVisionModel, visionAsk } from "@/lib/vision";
import { editStateOf, withEdit } from "./drafts";
import { logWrite, message, openReadOnly } from "./http";
import { fillDetailContent } from "./detailContentFill";
import { runImageScan } from "./imageScan";
import { writeRegistration } from "./registrationWrite";

/**
 * 빈 칸 자동 채우기 — 등록 재료(GET /api/v2/register/prepare 와 **같은 함수**)를 모으고, lib/registrationAutofill.ts 로 빈 칸만 채워
 * 등록 입력 저장(writeRegistration — 편집 저장과 같은 길 · 읽은 저장값이 그대로일 때만)으로 남긴다. 등록 입력만 바꾸므로 승인은 풀리지 않는다.
 * 외부 호출: 등록 재료와 같다(도매꾹 상세 · 쿠팡 카테고리 추천·메타 · 사진 크기 확인). 일괄 scan=1 은 비전(로컬 Ollama)도 쓴다. 쿠팡 쓰기 없음.
 */

const NOT_EDITABLE: Partial<Record<DraftStatus, string>> = { trashed: "휴지통의 초안", listed: "이미 쿠팡에 등록된 초안", dropped: "접은 초안" };
/** 일괄 한 번에 다루는 초안 수 상한 — 사진 읽기(비전)가 초안마다 수 분까지 걸린다 */
export const BATCH_MAX = 50;

const blankResult = (id: string, title: string): AutofillDraftResult => ({ id, title, ok: false, reason: null, changed: false, filled: [], left: [], warnings: [], gate: null, scan: null, supplierRead: null, logReason: null });

/** 초안 내용 블록(구성품·주의사항 …) — 조각 줄과 출처 */
function detailFacts(draft: ProductDraft): AutofillFacts["detail"] {
  const out: AutofillFacts["detail"] = {};
  for (const s of draft.sections ?? []) {
    const block = s.data?.block;
    if (s.kind !== "detail" || !isDetailBlock(block)) continue;
    const lines = s.body.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length) out[block as DetailBlock] = { lines, from: s.from };
  }
  return out;
}

/** 등록 재료 — 등록 화면의 [등록 정보 불러오기]와 같은 라우트 함수를 그대로 부른다(규칙이 두 벌이 되지 않게) */
async function prepareOf(id: string, origin: string): Promise<{ ok: true; prepare: RegisterPrepare } | { ok: false; reason: string }> {
  const url = new URL("/api/v2/register/prepare", origin);
  url.searchParams.set("draftId", id);
  const res = await registerPrepare(new NextRequest(url));
  const j = (await res.json()) as RegisterPrepareRes;
  return j.ok ? { ok: true, prepare: j.prepare } : { ok: false, reason: j.reason };
}

/**
 * 초안 한 건 — 실패는 결과(ok false + 사유)로 돌려준다(던지지 않는다 · DB 열기·초안 읽기 실패 포함). 저장값은 바뀐 것이 있을 때만 쓴다.
 * @param origin 라우트 함수에 넘길 요청 주소의 바탕(요청 받은 주소)
 */
export async function autofillDraft(id: string, origin: string, worker: string | null): Promise<AutofillDraftResult> {
  const out = blankResult(id, "");
  try {
    const ro = openReadOnly();
    let before: ProductDraft | null = null;
    try {
      before = ro ? readDraft(ro, id) : null;
    } finally {
      ro?.close();
    }
    out.title = before?.title ?? "";
    if (!before) return { ...out, reason: `초안을 찾지 못했습니다 — ${id}` };
    const blocked = NOT_EDITABLE[before.status];
    if (blocked) return { ...out, reason: `${blocked}은 고치지 않습니다` };
    if (draftRegistrationPending(id)) return { ...out, reason: "쿠팡 등록이 진행 중입니다 — 결과를 기다린 뒤 다시 하십시오" };

    let prepared: Awaited<ReturnType<typeof prepareOf>>;
    try {
      prepared = await prepareOf(id, origin);
    } catch (error) {
      prepared = { ok: false, reason: message(error) };
    }
    if (!prepared.ok) return { ...out, reason: `등록 재료를 모으지 못했습니다 — ${prepared.reason} · 다시 시도` };
    const p = prepared.prepare;

    const db = new DatabaseSync(DB_PATH);
    try {
      ensureSourcingSchema(db);
      // 🔴 재료를 모으는 몇 초 사이에 사람이 저장했을 수 있다 — 저장 직전의 값으로 다시 채우고, 그 값이 그대로일 때만 쓴다(사람 값이 이긴다)
      const draft = readDraft(db, id);
      if (!draft) return { ...out, reason: `초안을 찾지 못했습니다 — ${id}` };
      const now = NOT_EDITABLE[draft.status];
      if (now) return { ...out, reason: `${now}은 고치지 않습니다` };
      if (draftRegistrationPending(id)) return { ...out, reason: "쿠팡 등록이 진행 중입니다 — 결과를 기다린 뒤 다시 하십시오" };
      const supplier = readSupplierRead(db, id);
      const facts: AutofillFacts = { supplyNo: draft.supplyNo, mode: draftModeOf(draft), ocr: readScanLines(db, id), detail: detailFacts(draft), supplier };
      const r = autofillRegistration(p, draft.registration ?? null, facts);
      let logReason: string | null = null;
      let changed = false;
      if (r.changed) {
        const written = writeRegistration(db, draft, r.registration, draft.registration?.updatedAt ?? null);
        if (!written.ok) return { ...out, reason: written.conflict ? "그 사이 사람이 등록 입력을 저장했습니다 — 다시 시도" : `저장하지 못했습니다 — ${written.reason}` };
        changed = written.changed;
        if (changed) {
          invalidate("sourcing");
          const saved = readDraft(db, id);
          if (saved) refreshDraftFile(db, saved);
          logReason = logWrite(worker, "draft-autofill", id, `채움 ${r.filled.length}칸(${r.filled.map((f) => f.label).slice(0, 8).join("·")}) · 못 채움 ${r.left.length}칸`);
        }
      }
      return {
        ...out,
        ok: true,
        changed,
        filled: r.filled,
        left: r.left,
        warnings: r.warnings,
        gate: gateSummary(p, r.registration),
        supplierRead: supplier ? { ran: false, total: supplier.total, covered: supplier.covered, reason: supplier.error } : null,
        logReason,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return { ...out, reason: `자동 채우기 실패 — ${message(error)} · 다시 시도` };
  }
}

/**
 * 승인 뒤 자동 채우기 줄 — 한 번에 하나씩(등록 재료 모으기·DB 쓰기가 겹치지 않게). 승인을 연달아 눌러도 차례로 돈다.
 * 실패는 처리 기록에만 남긴다(승인은 그대로).
 */
const QUEUE = Symbol.for("kaibra.autofillQueue");
const qbag = globalThis as unknown as Record<symbol, Promise<unknown> | undefined>;
export function enqueueAutofill(id: string, origin: string, worker: string | null): Promise<void> {
  const prev = qbag[QUEUE] ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      try {
        const r = await autofillDraft(id, origin, worker);
        if (!r.ok) logWrite(worker, "draft-autofill", id, `승인 뒤 자동 채우기 못 함 — ${r.reason}`);
      } catch (error) {
        logWrite(worker, "draft-autofill", id, `승인 뒤 자동 채우기 실패 — ${message(error)}`);
      }
    });
  qbag[QUEUE] = next;
  return next;
}

/**
 * 도는 작업이 있으면 그 이름 — 상태 띠(GET /api/v2/status)와 **같은 함수**를 이 프로세스 안에서 부른다(작업 상태가 이 Next 메모리에 있다 ·
 * 작업대 서버 3001 은 이 응답을 그대로 넘길 뿐이다). 확인 실패도 사유로 돌려준다(돌려도 되는지 모르면 돌리지 않는다).
 */
export async function runningJob(): Promise<string | null> {
  try {
    const j = (await (await statusNow()).json()) as StatusRes;
    if (!j.ok) return `상태 확인 실패 — ${j.reason}`;
    const busy = j.jobs.filter((job) => job.running);
    return busy.length ? `도는 작업이 있습니다 — ${busy.map((job) => job.label).join(", ")}` : null;
  } catch (error) {
    return `상태 확인 실패 — ${message(error)}`;
  }
}

/** 초안 사진 검사를 (다시) 해야 하나 — 없음 · 오류 · 로고 판독 없음·전부 실패(상표 판독 — 검사가 함께 묻는다) · 검사 뒤 사진이 바뀜 */
function scanNeed(db: DatabaseSync, draft: ProductDraft): string | null {
  const scan = readScan(db, draft.id);
  if (!scan) return "검사 없음";
  if (scan.error) return "지난 검사에 못 읽은 부분이 있음";
  // 로고 질문이 생기기 전에 검사한 초안 · 로고를 한 장도 못 읽은 초안 — 등록이 사람 확인을 요구하므로 다시 묻는다('로고 없음'으로 두지 않는다)
  const logo = readLogo(db, draft.id);
  if (!logo) return "상표 로고 판독 안 함";
  if (!logo.images.some((i) => i.ok)) return "지난 상표 로고 판독이 전부 실패";
  const r = renderDraft(draft);
  const bare = (u: string) => u.replace(/^https?:/i, "");
  const scanned = new Set(scan.urls.map(bare));
  const changed = [r.heroImage, ...r.detailImages].filter((u): u is string => Boolean(u) && !scanned.has(bare(u!)));
  return changed.length ? `검사 뒤 바뀐 사진 ${changed.length}장` : null;
}

/** 일괄 — 한 번에 하나씩(이 프로세스 안에서 일괄은 하나만) */
const BATCH = Symbol.for("kaibra.autofillBatchInFlight");
const bag = globalThis as unknown as Record<symbol, boolean | undefined>;

export async function autofillBatch(
  status: DraftStatus,
  scan: boolean,
  origin: string,
  worker: string | null,
  signal?: AbortSignal,
): Promise<{ ok: true; results: AutofillDraftResult[]; summary: Extract<DraftsAutofillRes, { ok: true }>["summary"]; truncated: number; stopped: boolean } | { ok: false; reason: string }> {
  if (bag[BATCH]) return { ok: false, reason: "자동 채우기 일괄이 이미 도는 중입니다 — 끝날 때까지 기다리십시오" };
  bag[BATCH] = true;
  try {
    const ro = openReadOnly();
    if (!ro) return { ok: false, reason: "저장소 파일이 없습니다" };
    let all: { id: string; title: string }[];
    try {
      all = searchDrafts(ro, { status, limit: 500 }).drafts.map((d) => ({ id: d.id, title: d.title }));
    } finally {
      ro.close();
    }
    const ids = all.slice(0, BATCH_MAX);
    const results: AutofillDraftResult[] = [];
    let stopped = false;
    for (const d of ids) {
      // 요청을 보낸 화면이 닫혔으면 멈춘다(받을 사람이 없는데 비전을 계속 돌리지 않는다)
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      results.push(await batchOne(d, status, scan, origin, worker, signal));
    }
    return { ok: true, results, summary: summarizeAutofill(results), truncated: Math.max(0, all.length - ids.length), stopped };
  } finally {
    bag[BATCH] = false;
  }
}

/** 일괄의 초안 한 건 — 무엇이 실패해도 그 초안의 결과로 남기고 다음으로 간다 */
async function batchOne(
  d: { id: string; title: string },
  status: DraftStatus,
  scan: boolean,
  origin: string,
  worker: string | null,
  signal?: AbortSignal,
  /** 사진 검사 뒤·자동 채우기 전에 할 일(새 초안 준비의 연락처 사진 빼기) */
  afterScan?: () => unknown | Promise<unknown>,
): Promise<AutofillDraftResult> {
  const out = blankResult(d.id, d.title);
  try {
    // 차례가 오기 전에 상태가 바뀌었을 수 있다(반려·등록 중) — 그 초안은 건너뛴다
    let draft: ProductDraft | null = null;
    const ro = openReadOnly();
    try {
      draft = ro ? readDraft(ro, d.id) : null;
    } finally {
      ro?.close();
    }
    if (!draft) return { ...out, reason: "초안을 찾지 못했습니다" };
    if (draft.status !== status) return { ...out, reason: `상태가 바뀌었습니다(지금 '${draft.status}') — 건너뜀` };
    if (draftRegistrationPending(d.id)) return { ...out, reason: "쿠팡 등록이 진행 중입니다 — 건너뜀" };
    const domestic = draftModeOf(draft) === "domestic";
    let scanInfo: AutofillDraftResult["scan"] = null;
    let readInfo: AutofillDraftResult["supplierRead"] = null;
    if (scan) {
      const db = new DatabaseSync(DB_PATH);
      let need: string | null;
      try {
        ensureSourcingSchema(db);
        need = scanNeed(db, draft);
      } finally {
        db.close();
      }
      if (!need) scanInfo = { ran: false, reason: "이미 온전히 검사함", findings: null };
      else {
        const busy = await runningJob();
        if (busy) scanInfo = { ran: false, reason: `검사 건너뜀(${need}) — ${busy}`, findings: null };
        else {
          const r = await runImageScan(d.id);
          scanInfo = r.ok ? { ran: true, reason: r.scan.error, findings: r.scan.findings.length } : { ran: false, reason: r.reason, findings: null };
          if (r.ok) logWrite(worker, "draft-image-scan", d.id, `자동 채우기 일괄(${need}) · 확인할 것 ${r.scan.findings.length}건${r.scan.error ? ` · 못 한 부분: ${r.scan.error.slice(0, 120)}` : ""}`);
        }
      }
      await afterScan?.();
      // 공급사 상세 글·사진 전부 읽기 — '공급사 미제공'의 근거(국내만 · 해외는 공급사 상세가 없다)
      if (domestic && !signal?.aborted) readInfo = await readSupplier(draft, signal);
    }
    const r = await autofillDraft(d.id, origin, worker);
    return { ...r, title: r.title || d.title, scan: scanInfo, supplierRead: readInfo ?? r.supplierRead };
  } catch (error) {
    return { ...out, reason: `이 초안을 처리하지 못했습니다 — ${message(error)} · 다시 시도` };
  }
}

/**
 * 다른 업체 연락처(전화번호)가 찍힌 **상세 사진**을 뺀다 — 공급사 광고 사진이다(쿠팡은 상세페이지에 외부 연락처를 금지한다).
 * 사람이 보기 전(draft·ai_reviewed) 초안만 — 승인된 초안을 고치면 승인이 풀린다. 대표이미지는 빼지 않는다(대체 사진이 없다).
 * 과장·주장 문구(claim)는 빼지 않는다 — 증빙이 있을 수 있어 사람이 본다.
 */
export function dropContactImages(id: string, worker: string | null): { dropped: string[]; reason: string | null } {
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, id);
    if (!draft) return { dropped: [], reason: "초안을 찾지 못했습니다" };
    if (draft.status !== "draft" && draft.status !== "ai_reviewed") return { dropped: [], reason: `${draft.status} 초안은 고치지 않습니다` };
    const scan = readScan(db, id);
    if (!scan) return { dropped: [], reason: "사진 검사 결과가 없습니다" };
    const bare = (u: string) => u.replace(/^https?:/i, "");
    const hero = renderDraft(draft).heroImage;
    const contact = new Set(scan.findings.filter((f) => f.kind === "contact" && f.url && (!hero || bare(f.url) !== bare(hero))).map((f) => bare(f.url)));
    if (!contact.size) return { dropped: [], reason: null };
    const current = editStateOf(draft).images;
    const keep = current.filter((u) => !contact.has(bare(u)));
    const dropped = current.filter((u) => contact.has(bare(u)));
    // 상세 사진이 하나도 안 남으면 빼지 않는다 — 사람이 대체 사진을 정한다
    if (!dropped.length || !keep.length) return { dropped: [], reason: keep.length ? null : "연락처 사진을 빼면 상세 사진이 남지 않습니다 — 사람이 정합니다" };
    const next = withEdit(draft, { images: keep });
    if (!next.ok) return { dropped: [], reason: next.reason };
    saveSections(db, id, next.draft.sections ?? [], new Date());
    const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
    recordReview(db, id, draft.status, `${prior}🤖 다른 업체 연락처가 찍힌 상세 사진 ${dropped.length}장을 뺐습니다(사진 문구 검사) — 필요하면 상품 사진 칸에서 되살리십시오`);
    invalidate("sourcing");
    logWrite(worker, "draft-edit", id, `연락처 사진 ${dropped.length}장 자동 제외`);
    return { dropped, reason: null };
  } catch (error) {
    return { dropped: [], reason: message(error) };
  } finally {
    db.close();
  }
}

/**
 * 🔴 새 초안 검수 준비 — 매일 소싱이 끝난 뒤 그날 만든 초안마다 차례로: 사진 문구 검사 → 연락처 사진 빼기 → 상세 내용 채우기 → 공급사 상세 사진 읽기 → 빈 칸 채우기.
 *    예전에는 이것들이 버튼·승인 뒤에만 돌아 사람이 여는 초안이 빈칸투성이였다(대표님 2026-10-20 "ai가 뭐해뒀다 해도 빈칸만 한가득").
 *    비전(로컬 Ollama)이 초안마다 수 분 — 다른 작업이 돌면 그 단계만 건너뛴다(batchOne). 실패는 처리 기록에 남기고 다음 초안으로 간다.
 */
export async function prepareDraftsForReview(ids: readonly string[], origin: string, worker: string | null): Promise<AutofillDraftResult[]> {
  if (bag[BATCH]) return [];
  bag[BATCH] = true;
  const results: AutofillDraftResult[] = [];
  try {
    for (const id of ids) {
      const ro = openReadOnly();
      let draft: ProductDraft | null = null;
      try {
        draft = ro ? readDraft(ro, id) : null;
      } finally {
        ro?.close();
      }
      if (!draft || (draft.status !== "draft" && draft.status !== "ai_reviewed")) continue;
      const r = await batchOne({ id, title: draft.title }, draft.status, true, origin, worker, undefined, async () => {
        dropContactImages(id, worker);
        // 상세 내용 블록(셀링포인트·구성품·사이즈·주의사항 …) — 사진 글자 근거 줄만. 빈 칸 채우기가 구성품·주의사항을 여기서 가져간다
        const c = await fillDetailContent(id, worker).catch((error: unknown) => ({ ok: false as const, status: 500, reason: message(error) }));
        if (!c.ok) logWrite(worker, "draft-content", id, `새 초안 검수 준비 — 상세 내용 못 채움: ${c.reason}`);
      });
      results.push(r);
      if (!r.ok) logWrite(worker, "draft-autofill", id, `새 초안 검수 준비 못 함 — ${r.reason}`);
    }
  } finally {
    bag[BATCH] = false;
  }
  return results;
}

/** 공급사 상세 원문 읽기 — 이미 끝까지 읽은 사진은 다시 읽지 않는다. 다른 작업이 돌면 건너뛴다(지난 기록 그대로) */
async function readSupplier(draft: ProductDraft, signal?: AbortSignal): Promise<AutofillDraftResult["supplierRead"]> {
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const previous = readSupplierRead(db, draft.id);
    if (previous && previous.descOk && previous.total === previous.covered && previous.error === null) {
      return { ran: false, total: previous.total, covered: previous.covered, reason: "이미 다 읽음" };
    }
    const busy = await runningJob();
    if (busy) return { ran: false, total: previous?.total ?? 0, covered: previous?.covered ?? 0, reason: `공급사 상세 읽기 건너뜀 — ${busy}` };
    const picked = await resolveVisionModel();
    if (!picked.ok) return { ran: false, total: previous?.total ?? 0, covered: previous?.covered ?? 0, reason: `비전 모델을 고르지 못했습니다 — ${picked.reason}` };
    const market = draft.supplySource === "도매꾹" ? "dome" : "supply";
    const r = await runSupplierRead(draft.supplyNo, market, {
      content: supplierDetailContent,
      ask: (p, b, o) => visionAsk(p, b, { ...o, model: picked.model }),
      previous,
      signal,
    });
    saveSupplierRead(db, draft.id, r);
    return { ran: true, total: r.total, covered: r.covered, reason: r.error };
  } catch (error) {
    return { ran: false, total: 0, covered: 0, reason: `공급사 상세 읽기 실패 — ${message(error)}` };
  } finally {
    db.close();
  }
}
