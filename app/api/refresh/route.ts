import { NextRequest } from "next/server";
import path from "node:path";
import { spawn } from "node:child_process";
import { lastCollectRun } from "@/lib/db";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

/**
 * 온디맨드 소싱 갱신.
 *
 * 스케줄러(launchd)를 쓰지 않기로 했다(2026-08-03 방향 결정) — 갱신 시점은
 * **앱을 켰을 때 1회 + "최신" 버튼** 두 가지뿐이다.
 *
 * 🔴 이 라우트는 DB 를 직접 쓰지 않는다. 파이썬을 **detached 로 띄우고 즉시 응답**한다
 *    (수집은 수 분 걸리므로 HTTP 요청을 붙잡고 있으면 안 된다).
 * 🔴 앱이 죽어도 수집은 계속돼야 하므로 detached + unref + stdio ignore.
 * 🔴 중복 실행 방지는 2중이다: 파이썬 쪽 동시 실행 가드 + 여기 60초 창.
 */

/** 같은 요청이 연달아 들어오는 것을 막는 창 */
const DEDUPE_MS = 60_000;

/** 로컬 달력일 — 시장가는 하루 단위로 움직이므로 "오늘 돌았나"가 기준이다 */
function dayKey(t: number | Date): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

const projectRoot = () => path.join(process.cwd(), "..");

let lastStartedAt = 0;
/**
 * detached 로 띄우면 실패를 볼 수 없다 — 조용한 실패가 된다(CLAUDE.md §3.4).
 * 그래서 **초반 몇 초 안에 죽는 경우만** 붙잡아 두었다가 다음 호출·상태 조회에서 알린다.
 */
let lastSpawnError: string | null = null;

interface RefreshResult {
  ok: boolean;
  started: boolean;
  reason: string;
  /** 직전 실행이 즉시 죽었으면 그 사유 — 조용히 삼키지 않는다 */
  previousError?: string;
}

function startPipeline(): RefreshResult {
  const root = projectRoot();
  try {
    const child = spawn(
      "python3",
      [path.join(root, "scripts", "run_daily.py"), "--on-demand"],
      { cwd: root, detached: true, stdio: "ignore" },
    );

    // 즉시 죽는 경우(스크립트 없음·인자 미지원 등)만 기록한다.
    // 3초 뒤에는 리스너를 떼고 완전히 손을 놓는다 — 수집은 수 분짜리다.
    const onExit = (code: number | null) => {
      if (code !== 0) {
        lastSpawnError = `수집 프로세스가 즉시 종료됐습니다 (exit ${code}) — scripts/run_daily.py --on-demand 를 확인하십시오`;
      }
    };
    const onError = (e: Error) => {
      lastSpawnError = `수집 프로세스를 띄우지 못했습니다 — ${e.message}`;
    };
    child.once("exit", onExit);
    child.once("error", onError);
    setTimeout(() => {
      child.off("exit", onExit);
      child.off("error", onError);
    }, 3000).unref?.();

    child.unref();
    lastStartedAt = Date.now();
    // 새 수집이 시작되면 소싱 화면 캐시는 곧 낡는다 — 지금 비워두고 완료 후 GET 에서 한 번 더
    invalidate("sourcing");
    return { ok: true, started: true, reason: "수집을 시작했습니다 (수 분 걸립니다)" };
  } catch (e) {
    const reason = `수집 시작 실패 — ${e instanceof Error ? e.message : String(e)}`;
    lastSpawnError = reason;
    return { ok: false, started: false, reason };
  }
}

function respond(r: RefreshResult) {
  const body: RefreshResult = lastSpawnError ? { ...r, previousError: lastSpawnError } : r;
  return Response.json(body);
}

export async function POST(req: NextRequest) {
  const auto = req.nextUrl.searchParams.get("auto") === "1";
  const now = Date.now();

  if (now - lastStartedAt < DEDUPE_MS) {
    return respond({
      ok: true,
      started: false,
      reason: "이미 수집 중 — 방금 시작했습니다",
    });
  }

  const last = lastCollectRun();
  if (last.ok && last.data.running) {
    return respond({ ok: true, started: false, reason: "이미 수집 중 (진행 중인 실행이 있습니다)" });
  }

  if (auto) {
    // 앱을 켤 때마다 무겁게 돌리지 않는다 — 오늘 이미 돌았으면 건너뛰고 **사유를 남긴다**
    if (!last.ok) {
      return respond({
        ok: false,
        started: false,
        reason: `수집 이력을 읽지 못해 자동 실행을 건너뜁니다 — ${last.reason}`,
      });
    }
    // 🔴 6시간 창이 아니라 **달력일** 기준이다. 도매·시장가는 하루 단위로 갱신되므로
    //    "오늘 한 번"이 정확한 주기다(대표님 2026-08-03).
    const fin = last.data.finishedAt ? Date.parse(last.data.finishedAt) : NaN;
    if (Number.isFinite(fin) && dayKey(fin) === dayKey(now)) {
      return respond({
        ok: true,
        started: false,
        reason: `오늘(${dayKey(now)}) 이미 수집했습니다 — 시장가는 하루 단위로 움직이므로 건너뜁니다`,
      });
    }
  }

  return respond(startPipeline());
}

/**
 * 상태 조회 — 진행 배너가 폴링한다. 부작용은 **캐시 무효화 하나뿐**이다:
 * 수집이 끝난 것을 처음 관측한 순간 소싱 캐시를 비워야 새 데이터가 화면에 뜬다
 * (안 비우면 프로세스 수명 캐시라 앱을 껐다 켜야 반영된다 — 조용한 낡음).
 */
let lastSeenFinishedAt: string | null = null;

export async function GET() {
  const last = lastCollectRun();
  let invalidated = 0;

  if (last.ok && !last.data.running && last.data.finishedAt) {
    if (lastSeenFinishedAt !== null && lastSeenFinishedAt !== last.data.finishedAt) {
      invalidated = invalidate("sourcing");
    }
    lastSeenFinishedAt = last.data.finishedAt;
  }

  return Response.json({
    ok: last.ok,
    running: last.ok ? last.data.running : false,
    finishedAt: last.ok ? last.data.finishedAt : null,
    tier: last.ok ? last.data.tier : null,
    reason: last.ok ? "" : last.reason,
    previousError: lastSpawnError,
    invalidated,
  });
}
