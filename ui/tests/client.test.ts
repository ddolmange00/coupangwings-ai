import { test } from "node:test";
import assert from "node:assert/strict";
import { getJson, sendJson } from "../src/lib/api/client.ts";

type Me = { ok: true; asOf: string; name: string | null } | { ok: false; reason: string };

function fakeFetch(status: number, body: string, type = "application/json; charset=utf-8") {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { "content-type": type } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

test("성공 응답은 그대로 돌려준다", async () => {
  const { fetcher, calls } = fakeFetch(200, JSON.stringify({ ok: true, asOf: "2026-09-24T01:00:00Z", name: "이정민" }));
  const res = await getJson<Me>("/api/v2/me", { fetcher });
  assert.deepEqual(res, { ok: true, asOf: "2026-09-24T01:00:00Z", name: "이정민" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.init.method, "GET");
  assert.equal(calls[0]?.init.body, undefined);
});

test("서버의 Fail 은 사유를 바꾸지 않고 돌려준다", async () => {
  const reason = "이름은 20자 이하여야 합니다 — 지금 21자입니다";
  const { fetcher } = fakeFetch(400, JSON.stringify({ ok: false, reason }));
  const res = await sendJson<Me>("POST", "/api/v2/session", { name: "x" }, { fetcher });
  assert.deepEqual(res, { ok: false, reason, status: 400 });
});

test("JSON 이 아닌 응답(없는 경로의 404 HTML)은 사유 문장이 된다", async () => {
  const { fetcher } = fakeFetch(404, "<!doctype html>", "text/html; charset=utf-8");
  const res = await getJson<Me>("/api/v2/me", { fetcher });
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.reason, /JSON 이 아닌 응답을 보냈습니다 — HTTP 404 · text\/html.* · GET \/api\/v2\/me/);
});

test("네트워크 실패는 사유가 되고 다시 부르지 않는다(재시도 없음)", async () => {
  let count = 0;
  const fetcher = (async () => {
    count += 1;
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
  const res = await getJson<Me>("/api/v2/me", { fetcher });
  assert.equal(count, 1);
  assert.deepEqual(res, { ok: false, reason: "서버에 연결하지 못했습니다 — Failed to fetch · GET /api/v2/me", status: null });
});

test("계약 위반(ok 없음 · asOf 없음 · 사유 없는 Fail)을 성공으로 넘기지 않는다", async () => {
  const noOk = await getJson<Me>("/x", { fetcher: fakeFetch(200, JSON.stringify({ name: "a" })).fetcher });
  assert.match(noOk.ok ? "" : noOk.reason, /ok 가 없습니다/);
  const noAsOf = await getJson<Me>("/x", { fetcher: fakeFetch(200, JSON.stringify({ ok: true, name: "a" })).fetcher });
  assert.match(noAsOf.ok ? "" : noAsOf.reason, /asOf 가 없습니다/);
  const emptyReason = await getJson<Me>("/x", { fetcher: fakeFetch(500, JSON.stringify({ ok: false, reason: " " })).fetcher });
  assert.match(emptyReason.ok ? "" : emptyReason.reason, /사유가 없습니다/);
});

test("쓰기는 JSON 본문과 Content-Type 을 싣는다", async () => {
  const { fetcher, calls } = fakeFetch(200, JSON.stringify({ ok: true, asOf: "t", name: "김하늘", logReason: null }));
  await sendJson("POST", "/api/v2/session", { name: "김하늘" }, { fetcher });
  const init = calls[0]?.init;
  assert.equal(init?.method, "POST");
  assert.equal(init?.body, JSON.stringify({ name: "김하늘" }));
  assert.equal((init?.headers as Record<string, string>)["Content-Type"], "application/json");
});
