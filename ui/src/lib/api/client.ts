import type { Fail } from "./contract/common";

/**
 * /api/v2 호출 — 계약 타입(Res<T>)으로 감싼 fetch.
 *
 * 🔴 실패는 **사유 문장과 함께** Fail 로 돌려준다. 빈 성공·기본값으로 바꾸지 않는다(화면이 "—"+사유를 그린다).
 * 🔴 재시도하지 않는다. 한 번 부르고 결과를 그대로 돌려준다 — 다시 부를지는 사람이 버튼으로 정한다.
 * 서버가 JSON 이 아닌 것을 보내면(예: 아직 없는 경로의 404 HTML) 그 사실을 사유로 만든다.
 */

export type Fetcher = typeof fetch;

/**
 * 실패 + HTTP 상태. 계약 Fail 에 status 만 더했다 — 화면이 같은 Fail 이라도 원인별 빈 상태를 고른다
 * (예: #10 스냅샷 없음 409 · 채점 전 200 · 저장소 오류 500). 서버에 닿지 못했으면 null.
 */
export interface CallFail extends Fail {
  status: number | null;
}
export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";

export interface CallOptions {
  /** SvelteKit load 의 fetch 를 넘기거나, 시험에서 가짜 fetch 를 넘긴다. */
  fetcher?: Fetcher;
  signal?: AbortSignal;
}

function fail(reason: string, status: number | null): CallFail {
  return { ok: false, reason, status };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 한 번 부르고 계약 모양으로 돌려준다. R 은 계약의 응답 타입(예: MeRes — 이미 Fail 을 포함한다).
 */
export async function request<R extends { ok: boolean }>(
  method: "GET" | WriteMethod,
  path: string,
  body: unknown,
  { fetcher = fetch, signal }: CallOptions = {},
): Promise<R | CallFail> {
  const where = `${method} ${path}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetcher(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return fail(`요청을 취소했습니다 · ${where}`, null);
    const message = e instanceof Error ? e.message : String(e);
    return fail(`서버에 연결하지 못했습니다 — ${message} · ${where}`, null);
  }

  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    return fail(`서버가 JSON 이 아닌 응답을 보냈습니다 — HTTP ${res.status} · ${type || "형식 없음"} · ${where}`, res.status);
  }

  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return fail(`응답 JSON 을 읽지 못했습니다 — ${message} · HTTP ${res.status} · ${where}`, res.status);
  }

  if (!isRecord(parsed) || typeof parsed.ok !== "boolean") {
    return fail(`응답에 ok 가 없습니다(계약 위반) — HTTP ${res.status} · ${where}`, res.status);
  }
  if (parsed.ok === false) {
    const reason = typeof parsed.reason === "string" && parsed.reason.trim() !== "" ? parsed.reason : null;
    return fail(reason ?? `실패 응답에 사유가 없습니다(계약 위반) — HTTP ${res.status} · ${where}`, res.status);
  }
  if (!res.ok) {
    return fail(`HTTP ${res.status} 인데 성공 응답입니다(계약 위반) · ${where}`, res.status);
  }
  if (typeof parsed.asOf !== "string") {
    return fail(`성공 응답에 asOf 가 없습니다(계약 위반) · ${where}`, res.status);
  }
  return parsed as unknown as R;
}

export function getJson<R extends { ok: boolean }>(path: string, options?: CallOptions): Promise<R | CallFail> {
  return request<R>("GET", path, undefined, options);
}

export function sendJson<R extends { ok: boolean }>(
  method: WriteMethod,
  path: string,
  body: unknown,
  options?: CallOptions,
): Promise<R | CallFail> {
  return request<R>(method, path, body, options);
}
