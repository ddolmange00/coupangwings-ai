import type { DatabaseSync } from "node:sqlite";
import { keywordTool, toInt, type KeywordRow } from "./naver.ts";
import { judge } from "./legalGate.ts";

/**
 * 트렌드·직접검색 키워드를 **후보로 직행**시키는 단일 경로.
 *
 * 🔴 settings.sourcingSeeds(시드)에 넣으면 다음 전체 수집(60~90분)을 기다려야 한다.
 *    시효가 짧은 트렌드어는 여기서 즉시 수요 데이터를 확보하고 watchlist 에 올린다.
 *    공급·가격은 여기서 따라 돌리지 않는다. 사용자가 최종 키워드를 고른 뒤
 *    /api/supply-refresh(collectSupplyForKeyword)가 온디맨드로 조회한다 — 이 함수는
 *    순수하게 DB 상태만 만들어 테스트 가능하게 유지한다.
 */

export type AddCandidateStatus = "candidate" | "existing" | "excluded" | "blocked";

export interface AddCandidateResult {
  ok: boolean;
  keyword: string;
  status: AddCandidateStatus;
  /** 네이버 실측 월 노출수(검색량) */
  totalQc: number | null;
  depth: number | null;
  reason?: string;
}

export interface WatchCandidateDeps {
  keywordTool?: (hintKeywords: string[]) => Promise<{ ok: true; data: KeywordRow[] } | { ok: false; status: number | null; reason: string }>;
}

/** 합법성 게이트 BLOCK 이면 후보화 자체를 거절한다(설계 B1). */
export function blockedReason(keyword: string): string | null {
  const verdict = judge({ keyword });
  const block = verdict.hits.find((hit) => hit.level === "BLOCK");
  return block ? `${block.label} — ${block.action}` : null;
}

export async function addWatchCandidate(
  db: DatabaseSync,
  rawKeyword: string,
  snapshotDate: string,
  deps: WatchCandidateDeps = {},
): Promise<AddCandidateResult> {
  const keyword = rawKeyword.trim();
  const fail = (status: AddCandidateStatus, reason: string): AddCandidateResult => ({
    ok: false,
    keyword,
    status,
    totalQc: null,
    depth: null,
    reason,
  });

  if (!keyword) return fail("candidate", "keyword 가 필요합니다");
  const blocked = blockedReason(keyword);
  if (blocked) {
    return fail("blocked", `취급 불가 키워드입니다 — ${blocked}`);
  }

  const lookup = await (deps.keywordTool ?? keywordTool)([keyword]);
  if (!lookup.ok) {
    // 실패를 "수요 0"으로 치환하지 않는다 — 사유를 그대로 올린다.
    return fail("candidate", `네이버 검색광고 조회 실패 — ${lookup.reason}`);
  }
  const row = lookup.data.find((item) => item.relKeyword === keyword) ?? lookup.data[0] ?? null;
  if (!row) return fail("candidate", "키워드 도구가 응답했지만 결과가 없습니다");

  const pcQc = toInt(row.monthlyPcQcCnt);
  const mobileQc = toInt(row.monthlyMobileQcCnt);
  const totalQc = pcQc < 0 || mobileQc < 0 ? Math.max(pcQc, mobileQc) : pcQc + mobileQc;
  const exactMatch = row.relKeyword === keyword;

  db.prepare(
    `INSERT INTO keyword_daily(
       snapshot_date,keyword,pc_qc,mobile_qc,total_qc,comp_idx,pl_avg_depth,
       mobile_clk,pc_clk,mobile_ctr,pc_ctr,seed
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(snapshot_date,keyword) DO UPDATE SET
       pc_qc=excluded.pc_qc,mobile_qc=excluded.mobile_qc,total_qc=excluded.total_qc,
       comp_idx=excluded.comp_idx,pl_avg_depth=excluded.pl_avg_depth,
       mobile_clk=excluded.mobile_clk,pc_clk=excluded.pc_clk`,
  ).run(
    snapshotDate,
    keyword,
    pcQc,
    mobileQc,
    totalQc,
    row.compIdx ?? "",
    row.plAvgDepth ?? 0,
    row.monthlyAveMobileClkCnt ?? 0,
    row.monthlyAvePcClkCnt ?? 0,
    0,
    0,
    "직접 추가",
  );

  const existing = db.prepare("SELECT status FROM watchlist WHERE keyword=?").get(keyword) as
    | { status: string }
    | undefined;

  if (existing?.status === "excluded") {
    // 사용자 제외 판단이 자동 후보화보다 우선이다.
    return {
      ok: true,
      keyword,
      status: "excluded",
      totalQc,
      depth: row.plAvgDepth ?? null,
      reason: "내가 숨긴 키워드라 후보에 넣지 않았습니다",
    };
  }

  if (!existing) {
    db.prepare(
      `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
       VALUES(?,?,?,?,?,?,1,'candidate')`,
    ).run(keyword, snapshotDate, `직접 추가 (${snapshotDate})`, "직접 추가", totalQc, row.plAvgDepth ?? 0);
    return { ok: true, keyword, status: "candidate", totalQc, depth: row.plAvgDepth ?? null };
  }

  // 이미 판정된 행은 상태를 되돌리지 않고 수요 데이터만 갱신한다.
  db.prepare("UPDATE watchlist SET base_qc=?,base_depth=? WHERE keyword=?").run(
    totalQc,
    row.plAvgDepth ?? 0,
    keyword,
  );
  return {
    ok: true,
    keyword,
    status: "existing",
    totalQc,
    depth: row.plAvgDepth ?? null,
    reason: exactMatch ? "이미 후보 목록에 있습니다" : "유사 키워드가 이미 목록에 있습니다",
  };
}

const WATCH_STATUSES = ["starred", "excluded", "candidate"] as const;

export function isWatchStatus(value: unknown): value is (typeof WATCH_STATUSES)[number] {
  return typeof value === "string" && (WATCH_STATUSES as readonly string[]).includes(value);
}

export type WatchStatus = (typeof WATCH_STATUSES)[number];

/**
 * 사용자 판단 저장. gate_note·gated_at(자동 판정 근거)은 건드리지 않는다.
 * 행이 없으면 거절한다 — 판단의 대상은 이미 존재하는 후보뿐이다.
 */
export function setWatchStatus(db: DatabaseSync, keyword: string, status: WatchStatus): boolean {
  const result = db.prepare("UPDATE watchlist SET status=? WHERE keyword=?").run(status, keyword);
  return Number(result.changes) > 0;
}
