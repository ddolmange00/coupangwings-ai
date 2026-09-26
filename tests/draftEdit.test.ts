import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 검수 화면(S8) 편집 저장(#32)과 S7·S8 어댑터(#28·#29·#34).
 * 🔴 운영 DB 를 건드리지 않는다 — KAIBRA_DATA_DIR = 임시 폴더. GET 어댑터는 읽기 전용 핸들로 부른다.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-draftedit-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

const { applyDraftEdit, draftImagePool, ALL_IMAGES_HEADING } = await import("../lib/draftEdit.ts");
const { renderDraft } = await import("../lib/draftRender.ts");
const { saveDraft, saveSections, recordReview, readDraft } = await import("../lib/productDraft.ts");
const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
const { appendAccessLog } = await import("../lib/worker.ts");
const { DB_PATH } = await import("../lib/db.ts");
const { buildDraftList, buildDraftDetail, reviewLines, withEdit, previewOf, parseEdit, draftIdFromPath } = await import("../app/api/v2/_lib/drafts.ts");
type ProductDraft = import("../lib/productDraft.ts").ProductDraft;
type DraftSection = import("../lib/productDraft.ts").DraftSection;

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SECTIONS: DraftSection[] = [
  { kind: "hero", heading: "스텐 수저통 3구", body: "물빠짐 스텐 수저통입니다.", from: "generated" },
  { kind: "spec", heading: "상품 정보", from: "supply", body: "원산지 · 중국\n모델 · K-3", data: { 원산지: "중국", 모델: "K-3" } },
  { kind: "option", heading: "선택 옵션", body: "5가지 옵션 중에서 고르실 수 있습니다.", from: "supply" },
  { kind: "image", heading: "대표이미지", body: "https://x.com/main.jpg", from: "supply" },
  { kind: "image", heading: "상품 사진", body: "https://x.com/a.jpg\nhttps://x.com/b.jpg\nhttps://x.com/c.jpg", from: "supply" },
];

const draft = (id: string, patch: Partial<ProductDraft> = {}): ProductDraft => ({
  id,
  keyword: "수저통",
  title: "스텐 수저통 3구",
  supplySource: "도매매",
  supplyNo: id.split(":")[1]?.split("@")[0] ?? "1",
  supplyUrl: "https://domeggook.com/1",
  supplyCost: 5_000,
  priceBasis: "band",
  price: { low: 9_500, mid: 10_000, high: 10_500, floor: 7_000 },
  marginRate: 0.3,
  evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-09-03" },
  sections: SECTIONS,
  status: "draft",
  reviewNotes: null,
  createdAt: "2026-09-03T00:00:00.000Z",
  updatedAt: "2026-09-03T00:00:00.000Z",
  reviewedAt: null,
  ...patch,
});

test("🔴 고친 것이 곧 전송본 — 요약·강조 문구·사양이 renderDraft 에 그대로 실린다", () => {
  const r = applyDraftEdit(draft("supply:1@x"), {
    summary: "  녹슬지 않는   스텐 수저통 ",
    highlights: ["물빠짐 구멍", "", "3칸 분리"],
    spec: { modelNo: "K-3S", brand: "데몬", madeIn: "" },
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.changed, ["요약", "강조 문구", "사양(모델·브랜드·원산지)"]);
  const out = renderDraft({ ...draft("supply:1@x"), sections: r.sections });
  assert.equal(out.summary, "녹슬지 않는 스텐 수저통");
  assert.deepEqual(out.highlights, ["물빠짐 구멍", "3칸 분리"], "사람 강조 문구가 옵션 첫 줄을 대신한다");
  assert.equal(out.spec.modelNo, "K-3S");
  assert.equal(out.spec.brand, "데몬");
  assert.equal(out.spec.madeIn, undefined, "빈 값은 지운다");
  assert.equal(r.sections.find((s) => s.kind === "hero")?.from, "human");
});

test("안 보낸 칸은 건드리지 않고, 같은 값이면 바뀐 것 0", () => {
  const r = applyDraftEdit(draft("supply:1@x"), { summary: "물빠짐 스텐 수저통입니다.", spec: { modelNo: "K-3" } });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.changed, []);
});

test("🔴 사진은 초안 목록 안에서만 — 뺀 사진은 보관본으로 되돌릴 수 있다", () => {
  const d = draft("supply:1@x");
  assert.equal(applyDraftEdit(d, { images: ["https://evil.example/x.jpg"] }).ok, false);
  assert.equal(applyDraftEdit(d, { images: [] }).ok, false);
  const r = applyDraftEdit(d, { images: ["https://x.com/c.jpg", "https://x.com/a.jpg"] });
  assert.ok(r.ok);
  if (!r.ok) return;
  const edited = { ...d, sections: r.sections };
  assert.deepEqual(renderDraft(edited).detailImages, ["https://x.com/c.jpg", "https://x.com/a.jpg"]);
  assert.ok(r.sections.some((s) => s.heading === ALL_IMAGES_HEADING));
  // 두 번째 편집에서 뺐던 b 를 다시 넣을 수 있다
  const pool = draftImagePool(edited);
  assert.ok(pool.all.includes("https://x.com/b.jpg"));
  const again = applyDraftEdit(edited, { images: ["https://x.com/b.jpg"], hero: "https://x.com/a.jpg" });
  assert.ok(again.ok);
  if (again.ok) assert.equal(renderDraft({ ...d, sections: again.sections }).heroImage, "https://x.com/a.jpg");
});

test("길이 한도는 사유로 거절한다", () => {
  const d = draft("supply:1@x");
  assert.match((applyDraftEdit(d, { summary: "가".repeat(301) }) as { reason: string }).reason, /300자/);
  assert.match((applyDraftEdit(d, { highlights: Array(9).fill("a") }) as { reason: string }).reason, /8줄/);
});

test("AI 재검증 줄은 이모지 대신 상태어", () => {
  const lines = reviewLines("🔴 [가격] 매입가가 올랐습니다\n⚠️ [사진] 배너 섞임\n· 참고\n→ 판매가 제안 1~2\n? 확인 못 함 — 시세\n✅ 화면 승인 (x)\n그냥 줄");
  assert.deepEqual(lines.map((l) => l.level), ["block", "warn", "note", "price", "unknown", "decision", "text"]);
  assert.equal(lines[0]?.text, "[가격] 매입가가 올랐습니다");
  assert.equal(lines[4]?.text, "시세", "상태어와 같은 말을 되풀이하지 않는다");
});

test("요청 모양 검사 · 경로 id 디코드", () => {
  assert.equal(parseEdit({ summary: 3 }).ok, false);
  assert.equal(parseEdit({ spec: { modelNo: 1 } }).ok, false);
  assert.equal(parseEdit({ images: ["a"], hero: "a" }).ok, true);
  const p = draftIdFromPath(`/api/v2/drafts/${encodeURIComponent("supply:12@2026-09-24")}/decision`);
  assert.deepEqual(p, { ok: true, id: "supply:12@2026-09-24" });
});

test("#28·#29·#34 — 읽기 전용 핸들로 목록·상세·앞뒤·미리보기(= 전송 HTML)", () => {
  const db = new DatabaseSync(DB_PATH);
  ensureSourcingSchema(db);
  for (const [i, id] of ["supply:1@2026-09-20", "supply:2@2026-09-21", "dome:3@2026-09-22"].entries()) {
    saveDraft(db, draft(id, { title: `수저통 ${i + 1}`, updatedAt: `2026-09-2${i}T00:00:00.000Z`, supplySource: id.startsWith("dome") ? "도매꾹" : "도매매" }));
    recordReview(db, id, "ai_reviewed", "🔴 [가격] 차단\n⚠️ [사진] 경고\n⚠️ [문구] 경고2", new Date(`2026-09-2${i}T00:00:00.000Z`));
  }
  saveSections(db, "dome:3@2026-09-22", SECTIONS, new Date("2026-09-23T00:00:00.000Z"));
  appendAccessLog(db, { name: "민수", action: "draft-edit", target: "supply:2@2026-09-21", detail: "요약" });
  db.close();

  const ro = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const list = buildDraftList(ro, "ai_reviewed", null);
    assert.equal(list.counts.ai_reviewed, 3);
    assert.deepEqual(list.rows.map((r) => r.id), ["dome:3@2026-09-22", "supply:2@2026-09-21", "supply:1@2026-09-20"]);
    const two = list.rows.find((r) => r.id === "supply:2@2026-09-21");
    assert.equal(two?.blockers, 1);
    assert.equal(two?.warnings, 2);
    assert.deepEqual(two?.handled && { name: two.handled.name, action: two.handled.action }, { name: "민수", action: "편집" });
    assert.equal(two?.heroImage, "https://x.com/main.jpg");
    assert.deepEqual(buildDraftList(ro, "ai_reviewed", "도매꾹").rows.length, 0, "검색은 상품명·키워드·id·상품번호");
    assert.deepEqual(buildDraftList(ro, "ai_reviewed", "dome:3").rows.map((r) => r.id), ["dome:3@2026-09-22"]);

    const detail = buildDraftDetail(ro, "supply:2@2026-09-21");
    assert.ok(detail);
    if (!detail) return;
    assert.deepEqual(detail.neighbors, { prev: "dome:3@2026-09-22", next: "supply:1@2026-09-20", index: 1, total: 3 });
    assert.equal(detail.draft.review[0]?.level, "block");
    const stored = readDraft(ro, "supply:2@2026-09-21");
    assert.ok(stored);
    if (!stored) return;
    assert.equal(detail.preview.html, renderDraft(stored).html, "미리보기 = 전송 HTML");
    assert.match(detail.registerHref, /^\/products\/new\?no=2&market=supply&draftId=/);
    assert.equal(buildDraftDetail(ro, "없음"), null);

    const edited = withEdit(stored, { summary: "새 요약" });
    assert.ok(edited.ok);
    if (edited.ok) assert.ok(previewOf(edited.draft).html.includes("새 요약"));
  } finally {
    ro.close();
  }
});

test("🔴 검수 화면 근거 문구 — 초안 가격이 임시값(floor)·옛 표본가(pool)일 때만 그 문구, 옛 confirmed 초안의 리뷰 0 등록가는 judgeSale 사유 그대로", async () => {
  const { draftSaleOf } = await import("../app/api/v2/_lib/drafts.ts");
  const matched = { title: "같은 수저통", price: 10_000, url: null, basis: "title" as const, priceEvidence: "listed" as const, reviewCount: 0 };
  const listed = draftSaleOf(draft("supply:9@x", { priceBasis: "confirmed", evidence: { ...draft("supply:9@x").evidence, matched } }));
  assert.equal(listed.basis, "unknown");
  assert.match(listed.basisLabel, /^판매가 미상 — 동일상품 같은 수저통 10,000원은 판매 흔적 없음\(리뷰 0건\) — 등록가일 뿐/);
  const floor = draftSaleOf(draft("supply:9@x", { priceBasis: "floor" }));
  assert.equal(floor.basisLabel, "판매가 미상 — 이 초안 가격은 최소마진가를 임시로 적은 값입니다(판매가 근거 아님)");
  const pool = draftSaleOf(draft("supply:9@x", { priceBasis: "pool" }));
  assert.match(pool.basisLabel, /옛 규칙의 키워드 전체 표본가/);
});
