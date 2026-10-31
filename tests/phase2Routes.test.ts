import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

/**
 * 2단계 쓰기 — 판매처·가격식·탈락·등록 검사·작업 큐.
 * 승인(approved)으로 바꾸지 않고 쿠팡을 부르지 않는다. 운영 DB 를 건드리지 않는다.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-phase2-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".")) return nextResolve(`${specifier}.ts`, context);
      if (specifier === "next/headers") return nextResolve("next/headers.js", context);
      if (specifier === "next/server") return nextResolve("next/server.js", context);
      throw error;
    }
  },
});

const { saveDraft, readDraft } = await import("../lib/productDraft.ts");
const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
const { DB_PATH } = await import("../lib/db.ts");
const { PUT } = await import("../app/api/v2/drafts/[id]/exact-offers/route.ts");
const { POST: reprice } = await import("../app/api/v2/drafts/[id]/reprice/route.ts");
const { POST: autoDrop } = await import("../app/api/v2/drafts/[id]/auto-drop/route.ts");
const { POST: check } = await import("../app/api/v2/register/check/route.ts");
const { GET: tasks } = await import("../app/api/v2/agent/tasks/route.ts");
const { POST: cut } = await import("../app/api/v2/drafts/shortlist/route.ts");
const { NextRequest } = await import("next/server");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode=WAL");
ensureSourcingSchema(db);

const id = "supply:p2@x";
assert.equal(
  saveDraft(db, {
    id,
    keyword: "집게",
    title: "실리콘 집게 TG-3",
    supplySource: "도매매",
    supplyNo: "1",
    supplyUrl: "https://domeggook.com/1",
    supplyCost: 5_200,
    priceBasis: "band",
    price: { low: 11_000, mid: 12_000, high: 13_000, floor: 7_000 },
    marginRate: 0.2,
    evidence: {
      matched: null,
      band: null,
      competition: { sellerCount: 4, coupangLowest: null },
      alternatives: [],
      quality: null,
      marketQuality: { rating: null, reviewCount: 2 },
      collectedAt: "2026-10-31T00:00:00.000Z",
    },
    sections: [{ kind: "hero", heading: "집게", body: "실리콘 집게", from: "generated" }],
    status: "ai_reviewed",
    reviewNotes: "· 검색량이 있습니다",
    createdAt: "2026-10-31T00:00:00.000Z",
    updatedAt: "2026-10-31T00:00:00.000Z",
    reviewedAt: null,
  }).saved,
  true,
);
db.close();

async function call(method: "PUT" | "POST" | "GET", pathName: string, body?: unknown, headers?: Record<string, string>) {
  const req = new NextRequest(`http://127.0.0.1:3000${pathName}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const route = pathName.endsWith("/exact-offers") ? PUT : pathName.endsWith("/reprice") ? reprice : pathName.endsWith("/auto-drop") ? autoDrop : pathName.endsWith("/check") ? check : pathName.endsWith("/tasks") ? tasks : cut;
  const res = method === "GET" ? await tasks(req) : method === "PUT" ? await PUT(req) : await route(req);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const offer = {
  url: "https://prod.danawa.com/info/?pcode=1",
  seller: "판매자 A",
  price: 12_900,
  shipping: 0,
  source: "다나와",
  confidence: "confirmed",
  matched: { model: "TG-3", quantity: "3개" },
  checkedAt: new Date().toISOString(),
};

test("판매처 저장과 가격식은 승인하지 않는다", async () => {
  const saved = await call("PUT", `/api/v2/drafts/${encodeURIComponent(id)}/exact-offers`, { offers: [offer] });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.status, "ai_reviewed");
  const priced = await call("POST", `/api/v2/drafts/${encodeURIComponent(id)}/reprice`);
  assert.equal(priced.status, 200);
  assert.equal(priced.body.basis, "exact");
  assert.equal(priced.body.autoDrop, false);
  assert.equal(priced.body.status, "ai_reviewed");
  const look = new DatabaseSync(DB_PATH);
  try {
    const row = readDraft(look, id);
    assert.equal(row?.status, "ai_reviewed");
    assert.notEqual(row?.price.mid, 12_000);
  } finally {
    look.close();
  }
});

test("탈락은 되돌릴 수 있고, 등록 검사와 작업 큐는 승인·쿠팡 쓰기가 아니다", async () => {
  const dropped = await call("POST", `/api/v2/drafts/${encodeURIComponent(id)}/auto-drop`, { reason: "시험 탈락" });
  assert.equal(dropped.body.status, "dropped");
  const back = await call("POST", `/api/v2/drafts/${encodeURIComponent(id)}/auto-drop`, { restore: true });
  assert.equal(back.body.status, "ai_reviewed");
  const dry = await call("POST", "/api/v2/register/check", { draftId: id, markReady: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.ready, false);
  assert.notEqual(dry.body.status, "approved");
  assert.ok(Array.isArray(dry.body.unverified));
  const queue = await call("POST", "/api/v2/drafts/shortlist");
  assert.equal(queue.status, 200);
  assert.notEqual((queue.body.rows as { status?: string }[])[0]?.status, "approved");
  const list = await call("GET", "/api/v2/agent/tasks");
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.tasks));
});

test("공개 주소에서는 쓰기를 받지 않는다", async () => {
  const res = await call("POST", `/api/v2/drafts/${encodeURIComponent(id)}/reprice`, undefined, { "tailscale-funnel-request": "1" });
  assert.equal(res.status, 403);
});
