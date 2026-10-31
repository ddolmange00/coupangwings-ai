import type { ActivityKind, ActivityRow } from "@/ui/src/lib/api/contract/auth";
import type { ApprovalRecord } from "../../../../lib/approvalsLog.ts";
import { actionLabel } from "./drafts.ts";

/**
 * S14 작업 기록 합치기 — 순수 함수(시험 대상).
 * 🔴 쿠팡 쓰기의 원장은 approvals.log 다(lib/approvalsLog.ts). access_log 의 register·register-fail 은 같은 사건이라 싣지 않는다(두 번 세지 않게).
 * 🔴 이름 게이트 시절 name-set·name-change 는 로그인 기록(Rust auth_log)이 대신한다 — 싣지 않는다.
 */

const COUPANG_ACTION: Readonly<Record<string, string>> = {
  prepare: "주문 승인(상품준비중)",
  invoice: "송장 등록",
  "inquiry-reply": "문의 답변 전송",
  "return-confirm": "반품 입고 확인",
  "return-approve": "반품 승인(환불)",
  "item-price": "판매가 변경",
  "item-quantity": "재고 변경",
  "item-stop": "판매 중지",
  "item-resume": "판매 재개",
  "product-create": "쿠팡 상품 등록",
};

const WORK_ACTION: Readonly<Record<string, string>> = {
  "draft-create": "초안 만들기",
  "criteria-save": "소싱 조건 저장",
  "sourcing-markets": "수집 시장·시드 저장",
  "daily-run": "매일 소싱 실행",
  "drafts-sync": "승인대기 폴더 맞추기",
  "ops-snapshot": "판매 기록 적재",
  "roadmap-check": "로드맵 체크",
  "settings-keys": "연결 키 저장",
  "settings-target": "목표 매출 저장",
  "settings-outbound-shipping": "사입 출고 택배비 저장",
  "sku-match": "시장가 대조",
  "google-shopping": "구글 쇼핑 조회",
  "watch-check": "공급사 감시 확인",
  "collect-start": "최신 수집 시작",
  "cost-set": "원가 저장",
  "keyword-lookup": "키워드 조회",
  "keyword-match": "상품 대조",
  "keyword-search": "키워드 검색",
};

const SKIP = new Set(["register", "register-fail", "name-set", "name-change"]);
const DECISION = new Set(["draft-approve", "draft-reject", "draft-reopen", "draft-edit", "draft-agent-edit", "draft-agent-review", "draft-rebuild"]);

export function accessKind(action: string): Exclude<ActivityKind, "login" | "account" | "coupang"> | null {
  if (SKIP.has(action)) return null;
  return DECISION.has(action) ? "decision" : "work";
}

export function accessRows(rows: readonly { at: string; name: string; action: string; target: string | null; detail: string | null }[]): ActivityRow[] {
  const out: ActivityRow[] = [];
  for (const r of rows) {
    const kind = accessKind(r.action);
    if (!kind) continue;
    out.push({
      at: r.at,
      who: r.name,
      role: null,
      kind,
      action: kind === "decision" ? `초안 ${actionLabel(r.action)}` : (WORK_ACTION[r.action] ?? r.action),
      target: r.target ?? "",
      ip: "",
      detail: r.detail,
    });
  }
  return out;
}

/**
 * approvals.log → 한 사건 한 줄. 시도(attempt) 뒤 같은 action·target·worker 의 결과(ok|fail)가 오면 그 결과로 닫는다.
 * 결과가 끝내 없으면 "결과 기록 없음"(앱 종료·시간 초과 — 쿠팡 쪽에서 실제로 됐는지 확인 필요)으로 남긴다.
 */
export function approvalRows(records: readonly ApprovalRecord[]): ActivityRow[] {
  const out: ActivityRow[] = [];
  const open = new Map<string, number>();
  const keyOf = (r: ApprovalRecord) => `${r.action}|${String(r.target ?? "")}|${r.worker ?? ""}`;
  for (const r of records) {
    const key = keyOf(r);
    const label = COUPANG_ACTION[r.action] ?? r.action;
    if (r.result === "attempt") {
      open.set(key, out.length);
      out.push({ at: r.at, who: r.worker ?? "(이름 없음)", role: null, kind: "coupang", action: label, target: String(r.target ?? ""), ip: "", result: "attempt", detail: "결과 기록 없음 — 쿠팡에서 실제로 됐는지 확인하십시오" });
      continue;
    }
    const at = open.get(key);
    const row: ActivityRow = { at: r.at, who: r.worker ?? "(이름 없음)", role: null, kind: "coupang", action: `${label}${r.result === "fail" ? " 실패" : ""}`, target: String(r.target ?? ""), ip: "", result: r.result, detail: r.reason ?? null };
    if (at !== undefined) {
      out[at] = row;
      open.delete(key);
    } else out.push(row);
  }
  return out;
}

/** 최근 순 · 사람·종류 걸러 · 500줄 */
export function filterRows(rows: ActivityRow[], who: string | null, kind: ActivityKind | null, limit = 500): ActivityRow[] {
  return rows
    .filter((r) => (!who || r.who === who) && (!kind || r.kind === kind))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}
