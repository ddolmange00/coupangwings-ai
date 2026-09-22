import { cookies } from "next/headers";
import {
  WORKER_COOKIE,
  WORKER_COOKIE_MAX_AGE,
  normalizeWorkerName,
  recordAccess,
  workerNameFromCookie,
} from "@/lib/worker";

export const dynamic = "force-dynamic";

/**
 * 누가 쓰고 있나 — **이름만** 받는다. 쓰기(POST)만 있다.
 * 🔴 로그인이 아니다. 비밀번호·계정·권한 구분은 없고 둘 다 같은 권한으로 쓴다(대표님 지시).
 * 🔴 읽기 라우트는 두지 않는다 — 쿠키는 httpOnly 라 화면 JS 가 못 읽고, 이름이 필요한 곳은
 *    서버(app/layout.tsx 와 각 라우트)가 cookies() 로 직접 읽는다. 아무도 안 부르는 GET 을
 *    만들어 두지 않는다.
 */
export async function POST(req: Request) {
  let body: { name?: unknown };
  try {
    body = (await req.json()) as { name?: unknown };
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const parsed = normalizeWorkerName(body.name);
  // 거절 사유를 그대로 돌려준다 — 화면이 이 문장을 사람에게 보여준다(조용히 무시하지 않는다).
  if (!parsed.ok) return Response.json({ ok: false, reason: parsed.reason }, { status: 400 });

  const store = await cookies();
  const previous = workerNameFromCookie(store.get(WORKER_COOKIE)?.value);
  store.set(WORKER_COOKIE, parsed.name, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: WORKER_COOKIE_MAX_AGE,
  });

  // 기록 실패는 삼키지 않는다 — 이름은 저장됐고 기록만 못 남았다는 사실을 화면에 알린다.
  const logReason = recordAccess({
    name: parsed.name,
    action: previous ? "name-change" : "name-set",
    target: null,
    detail: previous ? `${previous} → ${parsed.name}` : "첫 접속",
  });

  return Response.json({ ok: true, name: parsed.name, logReason });
}
