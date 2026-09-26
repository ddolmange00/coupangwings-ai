import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { draftMarkdown, exportDrafts, parseDecision, reasonReportLines, reflectDecisionInFile, refreshDraftFile, safeFileName, syncApprovalFolder } from "../lib/approvalQueue.ts";
import { readDraft, saveDraft, type ProductDraft } from "../lib/productDraft.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  return database;
}

function draft(over: Partial<ProductDraft> = {}): ProductDraft {
  return {
    id: "supply:77@2026-09-05",
    keyword: "수저통",
    title: "스텐 수저통 3구",
    supplySource: "도매매",
    supplyNo: "77",
    supplyUrl: "https://domeggook.com/77",
    supplyCost: 5_000,
    priceBasis: "band",
    price: { low: 11_400, mid: 12_000, high: 12_600, floor: 8_000 },
    marginRate: 0.31,
    evidence: {
      matched: null,
      band: { low: 10_000, median: 12_000, high: 14_000, sampleN: 5, soldSamples: 3, samples: [{ title: "스텐 수저통 2구", price: 11_000 }] },
      competition: { sellerCount: 4, coupangLowest: 12_900 },
      alternatives: [],
      quality: null,
      marketQuality: { rating: 4.6, reviewCount: 120 },
      collectedAt: "2026-09-05T09:00:00.000Z",
    },
    sections: [
      { kind: "hero", heading: "스텐 수저통 3구", body: "물빠짐 스텐 수저통입니다.", from: "generated" },
      { kind: "image", heading: "대표이미지", body: "https://cdn/main.jpg", from: "supply" },
    ],
    status: "ai_reviewed",
    reviewNotes: "⚠️ [price] 시세가 올랐습니다 (12,000원 → 13,500원)",
    createdAt: "2026-09-05T09:00:00.000Z",
    updatedAt: "2026-09-05T09:10:00.000Z",
    reviewedAt: "2026-09-05T09:10:00.000Z",
    ...over,
  };
}

test("md 첫 줄이 '승인: 대기' 이고 초안ID·근거·재검증이 실린다", () => {
  const md = draftMarkdown(draft(), { stored: { ok: true, reasons: [] }, source: "초안 만들 때 사유 기록 없음 — 채점 기록 없음" });
  const lines = md.split("\n");
  assert.equal(lines[0], "승인: 대기");
  assert.equal(lines[1], "초안ID: supply:77@2026-09-05");
  assert.match(md, /매입 5,000원/);
  assert.match(md, /판매가: \*\*12,000원\*\*/);
  assert.match(md, /시세 밴드: 5건/);
  assert.match(md, /시세가 올랐습니다/);
  assert.match(md, /https:\/\/domeggook\.com\/77/);
  assert.match(md, /## 키워드 "수저통" 를 고른 이유 \(초안 만들 때 사유 기록 없음 — 채점 기록 없음\)\n- 기록 없음 — /, "옛 채점(사유 없음)도 빈칸이 아니라 기록 없음");
});

test("🔴 승인대기 문서에 키워드를 고른 사유(좋은 점·주의·미확인 수) — db 의 최신 채점에서 읽고, 손상은 사유로 싣는다", () => {
  const database = db();
  database.exec("CREATE TABLE keyword_score (snapshot_date TEXT, keyword TEXT, reasons TEXT)");
  const reasons = [
    { signal: "salesVelocity", tone: "good", text: "최근 14일 같은 상품 3개 리뷰 +1,240건", asOf: "2026-09-05" },
    { signal: "overheat", tone: "caution", text: "광고 경쟁 깊이 15 — 풀 상위 10%", asOf: "2026-09-04" },
    { signal: "myResults", tone: "unknown", text: "내 판매 기록 없음", asOf: null },
  ];
  database.prepare("INSERT INTO keyword_score VALUES('2026-09-04', '수저통', NULL)").run();
  database.prepare("INSERT INTO keyword_score VALUES('2026-09-05', '수저통', ?)").run(JSON.stringify(reasons));
  database.prepare("INSERT INTO keyword_score VALUES('2026-09-05', '칼꽂이', '{깨짐')").run();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-"));
  const out = exportDrafts(database, [draft(), draft({ id: "supply:78@2026-09-05", keyword: "칼꽂이" })], { dir, date: "2026-09-05" });
  const [first, second] = out.written.map((f) => fs.readFileSync(f, "utf-8"));
  // 사유를 복사해 두지 않은 옛 초안 — 최신 채점 사유를 싣고 그 사실과 채점 날짜를 밝힌다
  assert.match(first, /고른 이유 \(초안 만들 때 사유 기록 없음 — 9\/5 채점 사유\)/);
  assert.match(first, /- ✓ 좋은 점 — 최근 14일 같은 상품 3개 리뷰 \+1,240건 \(9\/5 기준\)\n- ! 주의 — 광고 경쟁 깊이 15 — 풀 상위 10% \(9\/4 기준\)\n- \? 미확인 1건 — 내 판매 기록 없음/);
  assert.match(second, /- 기록 손상 — 칼꽂이 사유 카드\(keyword_score\.reasons\) 해석 실패 — JSON 아님/);
  assert.deepEqual(reasonReportLines({ ok: true, reasons: [] }), ["기록 없음 — 채점 행이 없거나 사유가 생기기 전의 채점입니다"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("🔴 초안을 만들 때 복사해 둔 사유(evidence.keywordReasons)가 우선 — 다음 날 다시 써도 그날 사유가 들어가지 않는다", () => {
  const database = db();
  database.exec("CREATE TABLE IF NOT EXISTS keyword_score (snapshot_date TEXT, keyword TEXT, reasons TEXT)");
  const later = [{ signal: "overheat", tone: "caution", text: "다음 날 채점 — 과열", asOf: "2026-09-06" }];
  database.prepare("INSERT INTO keyword_score(snapshot_date, keyword, reasons) VALUES('2026-09-06', '수저통', ?)").run(JSON.stringify(later));
  const atDraft = [{ signal: "salesVelocity" as const, tone: "good" as const, text: "초안 만들 때 — 리뷰 주 +30건", asOf: "2026-09-05" }];
  const d = draft({ evidence: { ...draft().evidence, keywordReasons: atDraft } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-"));
  const out = exportDrafts(database, [d], { dir, date: "2026-09-06" });
  const text = fs.readFileSync(out.written[0], "utf-8");
  assert.match(text, /고른 이유 \(초안 만들 때\(\d+\/\d+\) 채점의 사유\)\n- ✓ 좋은 점 — 초안 만들 때 — 리뷰 주 \+30건 \(9\/5 기준\)/);
  assert.doesNotMatch(text, /다음 날 채점/);
  // 다시 만든 초안의 md 도 같은 규칙
  const r = refreshDraftFile(database, draft({ ...d, reviewNotes: "새 검수" }), dir);
  assert.equal(r.written, true);
  assert.doesNotMatch(fs.readFileSync(out.written[0], "utf-8"), /다음 날 채점/);
  // 빈 배열로 복사된 초안(그때 사유 기록이 없었다)도 그 사실 그대로 — 최신 채점으로 메우지 않는다
  const empty = draft({ id: "supply:79@2026-09-05", evidence: { ...draft().evidence, keywordReasons: [] } });
  const emptyText = fs.readFileSync(exportDrafts(database, [empty], { dir, date: "2026-09-06" }).written[0], "utf-8");
  assert.match(emptyText, /초안 만들 때\(\d+\/\d+\) 채점의 사유\)\n- 기록 없음/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("판정 파싱 — 첫 승인 줄만 보고, 모르는 표기는 판정으로 치지 않는다", () => {
  assert.deepEqual(parseDecision("승인: 대기\n초안ID: a\n본문에 승인함이라고 써도 무시"), { id: "a", decision: "pending", note: "" });
  assert.deepEqual(parseDecision("승인: 승인함\n초안ID: a"), { id: "a", decision: "approve", note: "" });
  assert.deepEqual(parseDecision("승인: 반려: 사진이 다름\n초안ID: a"), { id: "a", decision: "reject", note: "사진이 다름" });
  assert.deepEqual(parseDecision("승인: 반려 — 마진 부족\n초안ID: a"), { id: "a", decision: "reject", note: "마진 부족" });
  assert.equal(parseDecision("승인: 흠\n초안ID: a").decision, "pending");
  assert.equal(parseDecision("승인: 승인함").id, null);
});

test("파일명은 Windows 에 안전하고, 이미 있는 파일은 덮지 않는다", () => {
  assert.equal(safeFileName("supply:77@2026-09-05"), "supply_77_2026-09-05");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-approval-"));
  const first = exportDrafts(db(), [draft()], { dir, date: "2026-09-05" });
  assert.equal(first.written.length, 1);
  fs.writeFileSync(first.written[0], "승인: 승인함\n초안ID: supply:77@2026-09-05\n", "utf-8");
  const second = exportDrafts(db(), [draft()], { dir, date: "2026-09-05" });
  assert.equal(second.written.length, 0);
  assert.equal(second.skipped.length, 1, "사람이 고친 파일을 덮었다");
  assert.equal(fs.readFileSync(first.written[0], "utf-8").split("\n")[0], "승인: 승인함");
});

test("🔴 폴더의 승인·반려가 DB 로 들어가고, 두 번 돌려도 같다 (SSOT 는 DB)", () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-approval-"));
  const a = draft({ id: "supply:1@2026-09-05", supplyNo: "1", status: "draft" });
  const b = draft({ id: "supply:2@2026-09-05", supplyNo: "2", status: "draft" });
  const c = draft({ id: "supply:3@2026-09-05", supplyNo: "3", status: "draft" });
  for (const d of [a, b, c]) assert.equal(saveDraft(database, d).saved, true);
  exportDrafts(database, [a, b, c], { dir, date: "2026-09-05" });
  const file = (id: string) => path.join(dir, "2026-09-05", `${safeFileName(id)}.md`);
  fs.writeFileSync(file(a.id), fs.readFileSync(file(a.id), "utf-8").replace(/^승인: 대기/, "승인: 승인함"), "utf-8");
  fs.writeFileSync(file(b.id), fs.readFileSync(file(b.id), "utf-8").replace(/^승인: 대기/, "승인: 반려: 리뷰 0건"), "utf-8");

  const now = () => new Date("2026-09-06T00:00:00.000Z");
  const r1 = syncApprovalFolder(database, dir, now);
  assert.deepEqual([r1.scanned, r1.approved, r1.rejected, r1.unchanged, r1.errors], [3, [a.id], [b.id], 1, []]);
  assert.equal(readDraft(database, a.id)?.status, "approved");
  assert.match(readDraft(database, a.id)?.reviewNotes ?? "", /폴더 승인/);
  assert.equal(readDraft(database, b.id)?.status, "dropped");
  assert.match(readDraft(database, b.id)?.reviewNotes ?? "", /리뷰 0건/);
  assert.equal(readDraft(database, c.id)?.status, "draft");

  const r2 = syncApprovalFolder(database, dir, now);
  assert.deepEqual([r2.approved, r2.rejected, r2.unchanged], [[], [], 3], "두 번째 실행이 상태를 또 건드렸다");
});

test("DB 에 없는 초안ID 는 오류로 남기고 넘어간다 — 조용히 삼키지 않는다", () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-approval-"));
  fs.writeFileSync(path.join(dir, "ghost.md"), "승인: 승인함\n초안ID: supply:999@2026-01-01\n", "utf-8");
  const r = syncApprovalFolder(database, dir);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /DB 에 없습니다/);
});

test("화면 판정은 md 첫 줄에도 적히고, 다음 동기화가 같은 판정으로 읽는다(멱등) — 파일이 없으면 만들지 않는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-"));
  const day = path.join(dir, "2026-09-05");
  fs.mkdirSync(day);
  const id = "supply:1@2026-09-05";
  const file = path.join(day, `${safeFileName(id)}.md`);
  fs.writeFileSync(file, `승인: 대기\n초안ID: ${id}\n\n# 제목\n`, "utf-8");

  const rejected = reflectDecisionInFile(id, "reject", "배송비 오류로 만들어진 초안", dir);
  assert.equal(rejected.written, true);
  assert.equal(fs.readFileSync(file, "utf-8").split("\n")[0], "승인: 반려: 배송비 오류로 만들어진 초안");
  assert.deepEqual(parseDecision(fs.readFileSync(file, "utf-8")), { id, decision: "reject", note: "배송비 오류로 만들어진 초안" });

  reflectDecisionInFile(id, "approve", "", dir);
  assert.equal(parseDecision(fs.readFileSync(file, "utf-8")).decision, "approve");
  reflectDecisionInFile(id, "reopen", "", dir);
  assert.equal(parseDecision(fs.readFileSync(file, "utf-8")).decision, "pending");
  assert.equal(fs.readFileSync(file, "utf-8").split("\n")[1], `초안ID: ${id}`, "첫 줄 외에는 손대지 않는다");

  const missing = reflectDecisionInFile("supply:999@2026-09-05", "reject", "x", dir);
  assert.equal(missing.written, false);
  assert.equal(fs.existsSync(path.join(day, `${safeFileName("supply:999@2026-09-05")}.md`)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("다시 만든 초안의 md 는 첫 줄이 대기일 때만 새로 쓰고, 사람 판정이 적혔으면 덮지 않는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-"));
  const d = draft();
  const out = exportDrafts(db(), [d], { dir, date: "2026-09-05" });
  assert.equal(out.written.length, 1);
  const file = out.written[0];

  const updated = draft({ reviewNotes: "· [band] 의심 표본 2건을 빼면 중앙값 9,400원 (초안 12,000원, -22%)" });
  const r = refreshDraftFile(db(), updated, dir);
  assert.equal(r.written, true);
  assert.equal(r.file, file);
  const text = fs.readFileSync(file, "utf-8");
  assert.equal(text.split("\n")[0], "승인: 대기");
  assert.match(text, /의심 표본 2건을 빼면 중앙값 9,400원/);

  reflectDecisionInFile(d.id, "approve", "", dir);
  const blocked = refreshDraftFile(db(), draft({ reviewNotes: "새 내용" }), dir);
  assert.equal(blocked.written, false);
  assert.match(blocked.reason ?? "", /사람 판정/);
  assert.match(fs.readFileSync(file, "utf-8"), /의심 표본 2건/);

  const missing = refreshDraftFile(db(), draft({ id: "supply:없음@2026-09-05" }), dir);
  assert.equal(missing.written, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("어제 폴더에 낸 초안은 오늘 폴더에 다시 내지 않는다 — 한 초안에 파일 하나", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-"));
  const d = draft();
  const day1 = exportDrafts(db(), [d], { dir, date: "2026-09-05" });
  assert.equal(day1.written.length, 1);
  const day2 = exportDrafts(db(), [d, draft({ id: "supply:78@2026-09-06" })], { dir, date: "2026-09-06" });
  assert.equal(day2.written.length, 1, "새 초안만 오늘 폴더에");
  assert.equal(day2.skipped.length, 1);
  assert.ok(day2.skipped[0].includes("2026-09-05"), "건너뛴 파일은 어제 폴더의 그 파일이다");
  assert.equal(fs.existsSync(path.join(dir, "2026-09-06", `${safeFileName(d.id)}.md`)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
