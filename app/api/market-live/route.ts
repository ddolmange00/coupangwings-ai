import { NextRequest } from "next/server";
import path from "node:path";
import { execFile } from "node:child_process";

export const dynamic = "force-dynamic";

/**
 * 조회 시점 라이브 시세.
 *
 * 화면을 여는 **그 순간의 경쟁가**를 가져온다. 저장된 스냅샷은 어제 값일 수 있고,
 * 소싱 판단은 지금 가격으로 해야 한다.
 *
 * 🔴 이 라우트는 **쓰기를 하지 않는다.** 수집·영속화는 Python 이 하고 앱은 읽기전용
 *    계약(sourcing.db `{readonly:true}`)을 유지한다.
 * 🔴 크롤링은 앱이 직접 하지 않는다. 제3자 가격비교 사이트의 Crawl-delay 준수는
 *    Python 수집기 쪽 책임이고(CLAUDE.md §3.1), 여기서는 **동시 실행을 1건으로 직렬화**해
 *    앱이 그 간격을 망가뜨리지 않게만 한다.
 */

const TIMEOUT_MS = 45_000;
/** 같은 키워드를 반복 열 때 파이썬을 매번 띄우지 않는다. 라벨은 fetched_at 로 정직하게 표시된다. */
const CACHE_TTL_MS = 5 * 60_000;

/** db.ts 와 같은 규약 — 앱 cwd(app/)의 상위가 프로젝트 루트다. */
const projectRoot = () => path.join(process.cwd(), "..");

export interface LiveQuote {
  ok: true;
  keyword: string;
  sample_n: number;
  median: number;
  p25: number;
  p75: number;
  low: number;
  high: number;
  fetched_at: string;
  /** 이 응답이 서버 캐시에서 나왔는지 — 화면이 "방금"이라고 말해도 되는지의 근거 */
  cached?: boolean;
}

export interface LiveFailure {
  ok: false;
  reason: string;
}

export type LiveResult = LiveQuote | LiveFailure;

const cache = new Map<string, { at: number; value: LiveQuote }>();
/** 동시 요청 직렬화 — 가격비교 사이트에 병렬로 붙지 않는다 */
let chain: Promise<unknown> = Promise.resolve();
/** 같은 키워드 동시 요청은 한 번만 실행하고 결과를 나눠 갖는다(적대 검수 B-13) */
const inFlight = new Map<string, Promise<LiveResult>>();
/** 대기열 상한 — 넘치면 조용히 쌓지 않고 즉시 사유로 거절한다 */
const MAX_QUEUE = 4;
let queued = 0;

/** TTL 지난 항목을 실제로 지운다 — 안 지우면 Map 이 무한히 자란다(B-13) */
function sweepCache(now: number) {
  for (const [k, v] of cache) if (now - v.at >= CACHE_TTL_MS) cache.delete(k);
}

function runLive(keyword: string): Promise<LiveResult> {
  return new Promise((resolve) => {
    const root = projectRoot();
    execFile(
      "python3",
      [path.join(root, "scripts", "market_price.py"), "--live", keyword],
      {
        cwd: root,
        timeout: TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        // 진행 로그가 섞여 나올 수 있으므로 **JSON 으로 파싱되는 마지막 줄**을 답으로 본다.
        const parsed = lastJsonLine(stdout);
        if (parsed) return resolve(parsed);

        if (err && "killed" in err && err.killed) {
          return resolve({
            ok: false,
            reason: `라이브 조회 실패: ${TIMEOUT_MS / 1000}초 안에 응답이 없었습니다 (수집기 대기시간 포함)`,
          });
        }
        const detail = (stderr || (err ? err.message : "") || stdout).trim();
        resolve({
          ok: false,
          reason: `라이브 조회 실패: ${detail.slice(-300) || "스크립트가 아무것도 출력하지 않았습니다"}`,
        });
      },
    );
  });
}

function lastJsonLine(stdout: string): LiveResult | null {
  const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try {
      // 스크립트가 뭘 줄지 타입으로 단정하지 않는다 — 실제 필드를 확인하고 통과시킨다
      const j = JSON.parse(lines[i]) as Record<string, unknown>;
      if (j.ok === true && typeof j.median === "number") return j as unknown as LiveQuote;
      if (j.ok === false)
        return {
          ok: false,
          reason:
            typeof j.reason === "string" ? j.reason : "수집기가 사유 없이 실패를 반환했습니다",
        };
    } catch {
      /* 이 줄은 JSON 이 아니다 — 계속 위로 올라간다 */
    }
  }
  return null;
}

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 가 필요합니다" } satisfies LiveFailure, {
      status: 400,
    });
  }

  const now = Date.now();
  sweepCache(now);

  const hit = cache.get(keyword);
  if (hit && now - hit.at < CACHE_TTL_MS) {
    return Response.json({ ...hit.value, cached: true } satisfies LiveQuote);
  }

  // 같은 키워드가 이미 조회 중이면 그 결과를 함께 기다린다(중복 파이썬 실행 방지)
  const running = inFlight.get(keyword);
  if (running) return Response.json(await running);

  if (queued >= MAX_QUEUE) {
    return Response.json({
      ok: false,
      reason: `조회 대기열 초과 (동시 ${MAX_QUEUE}건 한도) — 잠시 후 다시 시도하십시오`,
    } satisfies LiveFailure);
  }

  // 직렬화 — 앞선 조회가 끝난 뒤에 붙는다
  queued += 1;
  const run = chain
    .then(() => runLive(keyword))
    .finally(() => {
      queued -= 1;
      inFlight.delete(keyword);
    });
  inFlight.set(keyword, run);
  chain = run.catch(() => undefined);
  const result = await run;

  if (result.ok) cache.set(keyword, { at: Date.now(), value: result });

  // ⚠️ 실패도 HTTP 200 으로 사유와 함께 돌려준다 — 화면이 "왜 못 가져왔는지"를
  //    그대로 읽게 하기 위해서다. 조용한 빈 값은 만들지 않는다(CLAUDE.md §3.4).
  return Response.json(result);
}
