import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

/**
 * 외부 에이전트 검수 — 조언만 저장하고 승인·판매가·확인 표시는 바꾸지 않는다.
 * 편집 출처(from agent)는 사람 수정과 구분되고, 승인된 초안을 고치면 지금까지와 같이 승인이 풀린다.
 * 🔴 운영 DB 를 건드리지 않는다.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-agent-review-"));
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

const { applyDraftEdit } = await import("../lib/draftEdit.ts");
const { mergeContentSections } = await import("../lib/draftDetailContent.ts");
const { saveDraft, readDraft } = await import("../lib/productDraft.ts");
const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
const { DB_PATH } = await import("../lib/db.ts");
const { parseAgentReview } = await import("../lib/agentReview.ts");
const { parseDraftEditor } = await import("../app/api/v2/_lib/drafts.ts");
const { POST, GET } = await import("../app/api/v2/drafts/[id]/agent-review/route.ts");
const { PATCH } = await import("../app/api/v2/drafts/[id]/route.ts");
const { NextRequest } = await import("next/server");
type ProductDraft = import("../lib/productDraft.ts").ProductDraft;
type DraftSection = import("../lib/productDraft.ts").DraftSection;

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode=WAL");
db.exec("PRAGMA busy_timeout=5000");
ensureSourcingSchema(db);

const SECTIONS: DraftSection[] = [
  { kind: "hero", heading: "스텐 수저통", body: "물빠짐 스텐 수저통입니다.", from: "generated" },
  { kind: "spec", heading: "상품 정보", from: "supply", body: "원산지 · 중국", data: { 원산지: "중국" } },
];

const draft = (id: string, status: ProductDraft["status"]): ProductDraft => ({
  id,
  keyword: "수저통",
  title: "스텐 수저통 3구",
  supplySource: "도매매",
  supplyNo: "1",
  supplyUrl: "https://domeggook.com/1",
  supplyCost: 5_000,
  priceBasis: "band",
  price: { low: 11_000, mid: 12_000, high: 13_000, floor: 7_000 },
  marginRate: 0.3,
  evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-09-03" },
  sections: SECTIONS,
  status,
  reviewNotes: status === "approved" ? "✅ 화면 승인" : null,
  createdAt: "2026-09-03T00:00:00.000Z",
  updatedAt: "2026-09-03T00:00:00.000Z",
  reviewedAt: status === "approved" ? "2026-09-03T00:00:00.000Z" : null,
});

for (const [id, status] of [
  ["supply:rev@x", "ai_reviewed"],
  ["supply:ok@x", "approved"],
  ["supply:listed@x", "listed"],
  ["supply:trash@x", "trashed"],
  ["supply:drop@x", "dropped"],
  ["supply:edit@x", "approved"],
  ["supply:hdr@x", "approved"],
] as const) {
  assert.equal(saveDraft(db, draft(id, status)).saved, true, id);
}

const rowOf = (id: string) => db.prepare("SELECT * FROM product_draft WHERE id=?").get(id);

const good = {
  reviewer: "grokbot",
  verdict: "needs_fix",
  notes: "시세가 초안보다 낮습니다.\n판매가를 다시 보십시오.",
  suggestedPrice: 12_900,
  priceRationale: "관측 최저가에 맞춘 제안입니다.",
  evidence: [{ url: "https://search.shopping.naver.com/catalog/1", price: 11_900, note: "동일 상품" }],
  blockers: ["모델명 없음"],
  margin: { summary: "매입 5,000원 · 제안 12,900원", supplyCost: 5_000, salePrice: 12_900, marginRate: 0.18 },
  decision: "approve",
  legalAck: ["cert-living"],
  claimAck: true,
  trademarkAck: [{ id: "x", reason: "확인" }],
  imageRightsAck: true,
  status: "approved",
};

async function call(method: "GET" | "POST" | "PATCH", id: string, body?: unknown, headers?: Record<string, string>) {
  const pathName = method === "PATCH" ? `/api/v2/drafts/${encodeURIComponent(id)}` : `/api/v2/drafts/${encodeURIComponent(id)}/agent-review`;
  const req = new NextRequest(`http://127.0.0.1:3000${pathName}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = method === "GET" ? await GET(req) : method === "POST" ? await POST(req) : await PATCH(req);
  return { status: res.status, body: await res.json() };
}

test("본문 검증 — 판정·가격 근거·마진율·주소", () => {
  assert.equal(parseAgentReview({ reviewer: "grokbot", verdict: "approve", notes: "메모" }).ok, false);
  assert.equal(parseAgentReview({ reviewer: "grokbot", verdict: "needs_fix", notes: "  " }).ok, false);
  const noWhy = parseAgentReview({ reviewer: "grokbot", verdict: "needs_fix", notes: "메모", suggestedPrice: 1000 });
  assert.equal(noWhy.ok, false);
  if (!noWhy.ok) assert.match(noWhy.reason, /priceRationale/);
  const rate = parseAgentReview({ reviewer: "grokbot", verdict: "needs_fix", notes: "메모", margin: { summary: "계산", marginRate: 18 } });
  assert.equal(rate.ok, false);
  if (!rate.ok) assert.match(rate.reason, /0\.15/);
  const url = parseAgentReview({ reviewer: "grokbot", verdict: "needs_fix", notes: "메모", evidence: [{ url: "javascript:alert(1)", price: 1000 }] });
  assert.equal(url.ok, false);
  const ok = parseAgentReview(good);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.review.verdict, "needs_fix");
    assert.equal(ok.review.suggestedPrice, 12_900);
    assert.equal(ok.review.margin?.marginRate, 0.18);
  }
});

test("검수를 남겨도 승인·판매가·확인 표시·review_notes 는 그대로다", async () => {
  const before = rowOf("supply:ok@x");
  const res = await call("POST", "supply:ok@x", good);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status, "approved");
  assert.equal(res.body.review.reviewer, "grokbot");
  assert.equal(res.body.review.verdict, "needs_fix");
  assert.equal(res.body.review.suggestedPrice, 12_900);
  assert.equal(res.body.review.notes.includes("\n"), true);
  assert.deepEqual(rowOf("supply:ok@x"), before, "product_draft 행이 한 칸도 바뀌면 안 된다");
  const saved = readDraft(db, "supply:ok@x");
  assert.equal(saved?.price.mid, 12_000);
  assert.equal(saved?.status, "approved");
  assert.equal(saved?.registration ?? null, null);
  const log = db.prepare("SELECT name, action, target, detail FROM access_log WHERE target=?").all("supply:ok@x") as { name: string; action: string; detail: string }[];
  assert.equal(log.at(-1)?.name, "grokbot");
  assert.equal(log.at(-1)?.action, "draft-agent-review");
  assert.match(log.at(-1)?.detail ?? "", /미반영/);
  assert.match(log.at(-1)?.detail ?? "", /needs_fix/);
});

test("목록은 새것 먼저이고 listed·dropped 도 상태를 유지한다", async () => {
  const second = await call("POST", "supply:rev@x", { ...good, verdict: "recommend_approve", notes: "나중 검수" });
  assert.equal(second.status, 200);
  const first = await call("POST", "supply:rev@x", { ...good, verdict: "recommend_reject", notes: "먼저 검수" });
  assert.equal(first.body.status, "ai_reviewed");
  const list = await call("GET", "supply:rev@x");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.reviews.map((r: { notes: string }) => r.notes), ["먼저 검수", "나중 검수"]);
  const one = await GET(new NextRequest("http://127.0.0.1:3000/api/v2/drafts/supply%3Arev%40x/agent-review?limit=1"));
  const oneBody = await one.json();
  assert.equal(oneBody.reviews.length, 1);
  assert.equal(oneBody.reviews[0].verdict, "recommend_reject");
  const listedBefore = rowOf("supply:listed@x");
  const listed = await call("POST", "supply:listed@x", { ...good, notes: "등록 뒤 조언" });
  assert.equal(listed.body.status, "listed");
  assert.deepEqual(rowOf("supply:listed@x"), listedBefore);
  const dropped = await call("POST", "supply:drop@x", { ...good, notes: "접힌 초안 조언" });
  assert.equal(dropped.body.status, "dropped");
});

test("휴지통·없는 초안·잘못된 limit 은 저장하지 않는다", async () => {
  const trashBefore = rowOf("supply:trash@x");
  const trash = await call("POST", "supply:trash@x", good);
  assert.equal(trash.status, 409);
  assert.deepEqual(rowOf("supply:trash@x"), trashBefore);
  assert.equal((await call("POST", "supply:missing@x", good)).status, 404);
  assert.equal((await call("GET", "supply:missing@x")).status, 404);
  const badLimit = await GET(new NextRequest("http://127.0.0.1:3000/api/v2/drafts/supply%3Aok%40x/agent-review?limit=0"));
  assert.equal(badLimit.status, 400);
  const badJson = await POST(new NextRequest("http://127.0.0.1:3000/api/v2/drafts/supply%3Aok%40x/agent-review", { method: "POST", body: "not-json", headers: { "content-type": "application/json" } }));
  assert.equal(badJson.status, 400);
});

test("에이전트 편집은 from agent 이고, 승인된 초안은 다시 사람이 볼 차례로 돌아간다", async () => {
  const rejected = await call("PATCH", "supply:edit@x", { editor: "agent", detail: { caution: ["직사광선을 피해 보관하십시오"] } });
  assert.equal(rejected.status, 400);
  assert.equal(readDraft(db, "supply:edit@x")?.status, "approved");
  const saved = await call("PATCH", "supply:edit@x", {
    editor: "agent",
    editorName: "grokbot",
    detail: { caution: ["직사광선을 피해 보관하십시오"] },
    legalAck: ["cert-living"],
  });
  assert.equal(saved.status, 200, saved.body.reason);
  assert.equal(saved.body.reopened, true);
  assert.equal(saved.body.status, "ai_reviewed");
  const edited = readDraft(db, "supply:edit@x");
  assert.equal(edited?.price.mid, 12_000);
  assert.equal(edited?.registration ?? null, null);
  const block = edited?.sections?.find((s) => s.kind === "detail" && s.data?.block === "caution");
  assert.equal(block?.from, "agent");
  assert.equal(block?.body, "직사광선을 피해 보관하십시오");
  assert.equal(block?.data?.source, "에이전트 수정 · grokbot");
  assert.match(edited?.reviewNotes ?? "", /외부 에이전트 grokbot/);
  const log = db.prepare("SELECT name, action FROM access_log WHERE target=? ORDER BY id DESC LIMIT 1").get("supply:edit@x") as { name: string; action: string };
  assert.equal(log.name, "grokbot");
  assert.equal(log.action, "draft-agent-edit");
});

test("헤더만으로도 에이전트 출처가 붙고, 헤더와 본문이 다르면 거절한다", async () => {
  const clash = parseDraftEditor({ editor: "human" }, "agent", null);
  assert.equal(clash.ok, false);
  const header = await call("PATCH", "supply:hdr@x", { detail: { caution: ["헤더로 고친 주의"] } }, { "x-draft-editor": "agent", "x-draft-editor-name": "grokbot" });
  assert.equal(header.status, 200, header.body.reason);
  assert.equal(header.body.status, "ai_reviewed");
  const block = readDraft(db, "supply:hdr@x")?.sections?.find((s) => s.data?.block === "caution");
  assert.equal(block?.from, "agent");
  assert.equal(block?.data?.source, "에이전트 수정 · grokbot");
});

test("작성자를 안 보내면 사람 수정이고, 에이전트 블록은 다시 만들기가 덮지 않는다", () => {
  const base = draft("supply:local@x", "ai_reviewed");
  const human = applyDraftEdit(base, { summary: "사람이 고친 요약" });
  assert.equal(human.ok && human.sections.find((s) => s.kind === "hero")?.from, "human");
  const agent = applyDraftEdit(base, { detail: { caution: ["에이전트 주의"] } }, { from: "agent", source: "에이전트 수정 · grokbot" });
  assert.ok(agent.ok);
  if (!agent.ok) return;
  const fresh: DraftSection[] = [{ kind: "detail", heading: "주의사항", body: "새로 만든 문장", from: "generated", data: { block: "caution" } }];
  const merged = mergeContentSections(agent.sections, fresh);
  assert.equal(merged.find((s) => s.data?.block === "caution")?.body, "에이전트 주의");
  assert.equal(merged.find((s) => s.data?.block === "caution")?.from, "agent");
});
