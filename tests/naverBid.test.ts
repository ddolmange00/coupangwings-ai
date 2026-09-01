import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".")) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const realFetch = globalThis.fetch;

test("averagePositionBid는 estimate 배열을 순위별 입찰가로 정규화한다", async () => {
  // 실측 응답(2026-08-25)과 같은 모양 — POST /estimate/average-position-bid/keyword
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({
        device: "PC",
        estimate: [
          { bid: 12_870, keyword: "텀블러", position: 1 },
          { bid: "8800", keyword: "텀블러", position: 3 },
          { keyword: "텀블러", position: 5 }, // 추정 미제공
        ],
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;

  try {
    process.env.NAVER_AD_API_KEY ||= "k";
    process.env.NAVER_AD_SECRET_KEY ||= "s";
    process.env.NAVER_AD_CUSTOMER_ID ||= "1";
    const { averagePositionBid } = await import("../lib/naver.ts");
    const result = await averagePositionBid(["텀블러"], [1, 3]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.length, 3);
    assert.equal(result.data[0].bid, 12_870);
    assert.equal(result.data[1].bid, 8_800); // 문자열도 숫자로 정규화
    assert.equal(result.data[2].bid, null); // 미추정은 0이 아니라 모름(NULL)
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("호출에는 서명 헤더(X-Timestamp·X-API-KEY·X-Customer·X-Signature)가 붙는다", async () => {
  const captured: Headers[] = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    captured.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ estimate: [] }), { status: 200 });
  }) as unknown as typeof fetch;

  try {
    process.env.NAVER_AD_API_KEY ||= "k";
    process.env.NAVER_AD_SECRET_KEY ||= "s";
    process.env.NAVER_AD_CUSTOMER_ID ||= "1";
    const { averagePositionBid } = await import("../lib/naver.ts");
    await averagePositionBid(["텀블러"]);
    assert.equal(captured.length, 1);
    const seenHeaders = captured[0];
    assert.ok(seenHeaders.get("X-Timestamp"));
    assert.equal(seenHeaders.get("X-API-KEY"), "k");
    assert.equal(seenHeaders.get("X-Customer"), "1");
    assert.ok((seenHeaders.get("X-Signature") ?? "").length > 20);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("keywordTool은 화면 원문을 바꾸지 않고 hintKeywords 요청값의 공백만 제거한다", async () => {
  let requested: URL | null = null;
  globalThis.fetch = (async (input: string | URL | Request) => {
    requested = new URL(String(input));
    return new Response(JSON.stringify({ keywordList: [] }), { status: 200 });
  }) as unknown as typeof fetch;

  try {
    process.env.NAVER_AD_API_KEY ||= "k";
    process.env.NAVER_AD_SECRET_KEY ||= "s";
    process.env.NAVER_AD_CUSTOMER_ID ||= "1";
    const { keywordTool, normalizeHintKeywords } = await import("../lib/naver.ts");
    assert.deepEqual(normalizeHintKeywords([" 송장  지우개 ", "송장지우개"]), ["송장지우개"]);

    const result = await keywordTool(["송장 지우개"]);
    assert.equal(result.ok, true);
    assert.ok(requested);
    assert.equal((requested as URL).searchParams.get("hintKeywords"), "송장지우개");
  } finally {
    globalThis.fetch = realFetch;
  }
});
