import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { RegisterRes } from "@/ui/src/lib/api/contract/drafts";
import { POST as legacyCreate } from "@/app/api/products/create/route";
import { refreshDraftFile } from "@/lib/approvalQueue";
import { invalidate } from "@/lib/coupangCache";
import { DB_PATH } from "@/lib/db";
import { beginDraftRegistration, endDraftRegistration, readDraft, recordReview } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { fail, logWrite, message, openReadOnly, workerName } from "../_lib/http";
import { parseRegister, rejection } from "../_lib/register";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * #35 쿠팡 등록 — 🔴 되돌리기 어려운 쿠팡 쓰기. 옛 create 라우트를 **그대로** 부른다:
 *   승인 안 된 초안 거부(fail-closed) · 모델명·원산지·인증·필수옵션·품절·이미지 사용권 게이트 ·
 *   공급사 최소 재판매가 미만 판매가 거절 · 법무 차단(BLOCK)·규칙표 못 읽음 거절 · approvals.log · 감시·원가 장부.
 * 등록되면 초안을 등록됨(listed)으로 바꾼다 — 옛 경로는 이것을 안 해서 등록한 초안이 승인됨에 남았다.
 */
export async function POST(req: NextRequest) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseRegister(raw);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const r = parsed.req;

  const ro = openReadOnly();
  if (!ro) return fail("저장소 파일이 없습니다", 409);
  let no: string;
  let market: "supply" | "dome";
  try {
    const draft = readDraft(ro, r.draftId);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${r.draftId}`, 404);
    if (draft.status !== "approved") return fail(`승인된 초안만 등록합니다 — 지금 '${draft.status}'`, 409);
    no = draft.supplyNo;
    // 시장 구분은 국내만 — 해외 초안(CP-28)은 create 가 초안의 방식 열로 갈라 공급원 스냅샷을 쓴다(market 은 무시된다)
    market = draft.supplySource === "도매꾹" ? "dome" : "supply";
  } finally {
    ro.close();
  }
  const worker = await workerName();
  if (!beginDraftRegistration(r.draftId)) return fail("이 초안의 등록이 이미 진행 중입니다 — 결과를 기다리십시오", 409);
  try {
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/products/create";
    url.search = "";
    const res = await legacyCreate(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          no,
          market,
          draftId: r.draftId,
          previewDigest: r.previewDigest,
          notices: r.notices,
          categoryCode: r.categoryCode,
          sellPrice: r.sellPrice,
          spec: r.spec,
          attributes: r.attributes,
          ...(r.options ? { options: r.options } : {}),
          ...(r.bundles ? { bundles: r.bundles } : {}),
          certificationType: r.certificationType,
          noticeGroup: r.noticeGroup,
          requestApproval: r.requestApproval,
          title: r.title,
          legalAck: r.legalAck,
          certExemptReason: r.certExemptReason,
          claimAck: r.claimAck,
          ...(r.imageRightsAck ? { imageRightsAck: true } : {}),
          ...(r.trademarkAck ? { trademarkAck: r.trademarkAck } : {}),
          ...(r.generalProductName ? { generalProductName: r.generalProductName } : {}),
          ...(r.extraImages ? { extraImages: r.extraImages } : {}),
          ...(r.policy ? { policy: r.policy } : {}),
        }),
      }),
    );
    const j = (await res.json()) as Record<string, unknown>;
    if (!res.ok || j.ok !== true) {
      logWrite(worker, "register-fail", r.draftId, typeof j.error === "string" ? j.error.slice(0, 300) : `HTTP ${res.status}`);
      return Response.json({ ok: true, asOf: new Date().toISOString(), ...rejection(res.status, j) } satisfies RegisterRes);
    }
    const sellerProductId = typeof j.sellerProductId === "string" ? j.sellerProductId : null;
    // 초안 → 등록됨. 쿠팡 쪽은 이미 성공했으므로 여기 실패는 경고로만(등록 사실을 되돌리지 않는다)
    let draftStatus: "approved" | "listed" = "approved";
    const warnings: string[] = [];
    const db = new DatabaseSync(DB_PATH);
    try {
      // 18:00 수집이 쓰는 중이어도 기다렸다 쓴다 — 쿠팡 쪽은 이미 성공했으니 여기서 SQLITE_BUSY 로 '승인' 상태에 남으면 재등록 위험(검수 2026-10-10)
      db.exec("PRAGMA busy_timeout = 15000");
      ensureSourcingSchema(db);
      const draft = readDraft(db, r.draftId);
      if (draft) {
        const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
        const prior = draft.reviewNotes ? `${draft.reviewNotes}\n` : "";
        recordReview(db, r.draftId, "listed", `${prior}📦 쿠팡 등록 (${stamp}${worker ? ` · ${worker}` : ""}) — 상품ID ${sellerProductId ?? "미확인"} · ${r.requestApproval ? "승인요청" : "임시저장"}`);
        draftStatus = "listed";
        const saved = readDraft(db, r.draftId);
        if (saved) refreshDraftFile(db, saved);
      }
    } catch (error) {
      warnings.push(`등록은 됐지만 초안 상태를 '등록됨'으로 못 바꿨습니다 — ${message(error)}`);
    } finally {
      db.close();
    }
    // 쿠팡에 올린 아이템 수 — create 가 보낸 본문의 items 수. create 가 안 주면 요청 수로 보이고 그 사실을 경고로 남긴다
    let itemCount: number;
    if (typeof j.itemCount === "number") itemCount = j.itemCount;
    else {
      itemCount = r.options ? r.options.items.length : r.bundles ? r.bundles.length : 1;
      warnings.push(`등록 응답에 아이템 수(itemCount)가 없어 요청한 수 ${itemCount}개로 보입니다 — Wing 에서 확인하십시오`);
    }
    invalidate("sourcing");
    const logReason = logWrite(worker, "register", r.draftId, `상품ID ${sellerProductId ?? "미확인"} · 아이템 ${itemCount}개 · ${r.requestApproval ? "승인요청" : "임시저장"}`);
    const notes = [...(Array.isArray(j.notes) ? j.notes.filter((n): n is string => typeof n === "string") : []), ...warnings];
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      created: true,
      sellerProductId,
      itemCount,
      requested: j.requested === true,
      note: typeof j.note === "string" ? j.note : "",
      notes,
      listingWarning: typeof j.listingWarning === "string" ? j.listingWarning : null,
      costWarning: typeof j.costWarning === "string" ? j.costWarning : null,
      draftStatus,
      logReason,
    } satisfies RegisterRes);
  } catch (error) {
    return fail(`등록 요청을 처리하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    endDraftRegistration(r.draftId);
  }
}
