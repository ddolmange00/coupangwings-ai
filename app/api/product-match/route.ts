import { NextRequest } from "next/server";
import path from "node:path";
import { execFile } from "node:child_process";
import { invalidate } from "@/lib/coupangCache";

export const dynamic = "force-dynamic";

/**
 * 상품 1건 시장가 대조 — "지금 실행" 버튼.
 *
 * `python3 scripts/match_products.py --match-item <no> --market <m>` 를 돌리고
 * stdout 의 **JSON 한 줄**을 그대로 받는다(--live 라우트와 같은 계약).
 *
 * 🔴 `--match-item` 은 데이터 쪽에서 만드는 중이다(2026-08-03 실측: argparse 에
 *    --limit/--keywords/--market/--llm/--rejudge 만 존재). 없으면 argparse 가 2번으로 죽고,
 *    아래에서 그 사실을 **사유로 그대로 올린다** — 조용히 "실패"로만 두지 않는다.
 * 🔴 이 라우트는 DB 를 쓰지 않는다. 적재는 파이썬이 하고 앱은 읽기전용 계약을 지킨다.
 */

const TIMEOUT_MS = 60_000;
const projectRoot = () => path.join(process.cwd(), "..");

/** 가격비교 사이트에 병렬로 붙지 않게 직렬화 */
let chain: Promise<unknown> = Promise.resolve();

interface MatchOut {
  ok: boolean;
  verdict?: string;
  market_name?: string | null;
  market_price?: number | null;
  similarity?: number | null;
  margin?: number | null;
  margin_rate?: number | null;
  breakeven?: number | null;
  reason?: string;
}

function lastJsonLine(stdout: string): MatchOut | null {
  const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try {
      return JSON.parse(lines[i]) as MatchOut;
    } catch {
      /* 이 줄은 JSON 이 아니다 */
    }
  }
  return null;
}

function runMatch(
  no: string,
  market: string,
  name?: string,
  keyword?: string,
): Promise<MatchOut> {
  return new Promise((resolve) => {
    const root = projectRoot();
    execFile(
      "python3",
      [
        path.join(root, "scripts", "match_products.py"),
        "--match-item",
        no,
        "--market",
        market,
        // 상품명을 직접 넘기면 키워드 기록이 없어도 대조가 된다(자족성)
        ...(name ? ["--name", name] : []),
        ...(keyword ? ["--keyword", keyword] : []),
      ],
      { cwd: root, timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const parsed = lastJsonLine(stdout);
        if (parsed) return resolve(parsed);

        if (err && "killed" in err && err.killed) {
          return resolve({
            ok: false,
            reason: `대조가 ${TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다`,
          });
        }
        const detail = (stderr || (err ? err.message : "") || stdout).trim();
        // argparse 미지원이면 "unrecognized arguments: --match-item" 이 그대로 올라온다
        const pending = /unrecognized arguments|invalid choice/.test(detail);
        resolve({
          ok: false,
          reason: pending
            ? "대조 스크립트 대기 — scripts/match_products.py 에 --match-item 이 아직 없습니다"
            : `대조 실패: ${detail.slice(-300) || "스크립트가 아무것도 출력하지 않았습니다"}`,
        });
      },
    );
  });
}

export async function POST(req: NextRequest) {
  let body: { no?: string; market?: string; name?: string; keyword?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const no = body.no?.trim();
  const market = body.market === "dome" ? "dome" : "supply";
  if (!no) return Response.json({ ok: false, reason: "no(상품번호)가 필요합니다" }, { status: 400 });

  const run = chain.then(() => runMatch(no, market, body.name, body.keyword));
  chain = run.catch(() => undefined);
  const result = await run;

  // 새 대조 결과가 저장됐으면 소싱 화면 캐시는 낡았다
  if (result.ok) invalidate("sourcing");

  // 실패도 200 + 사유 — 화면이 왜 안 됐는지 그대로 읽게 한다
  return Response.json(result);
}
