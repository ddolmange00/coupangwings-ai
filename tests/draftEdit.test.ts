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
const { saveDraft, saveSections, recordReview, readDraft, listDrafts, changeDraftTrash, beginDraftRegistration, endDraftRegistration } = await import("../lib/productDraft.ts");
const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
const { resetDraftApprovalFiles, safeFileName, syncApprovalFolder } = await import("../lib/approvalQueue.ts");
const { appendAccessLog } = await import("../lib/worker.ts");
const { DB_PATH } = await import("../lib/db.ts");
const { buildDraftList, buildDraftDetail, reviewLines, withEdit, previewOf, parseEdit, parseRegistrationPreview, draftIdFromPath } = await import("../app/api/v2/_lib/drafts.ts");
type ProductDraft = import("../lib/productDraft.ts").ProductDraft;
type DraftSection = import("../lib/productDraft.ts").DraftSection;

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SECTIONS: DraftSection[] = [
  { kind: "hero", heading: "스텐 수저통 3구", body: "물빠짐 스텐 수저통입니다.", from: "generated" },
  { kind: "spec", heading: "상품 정보", from: "supply", body: "원산지 · 중국\n모델 · K-3", data: { 원산지: "중국", 모델: "K-3" } },
  { kind: "option", heading: "선택 옵션", body: "5가지 옵션 중에서 고르실 수 있습니다.", from: "supply" },
  { kind: "caution", heading: "주의", body: "화기 가까이 두지 마십시오", from: "supply" },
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

test("강조 문구 전체 삭제는 자동 주의 문구를 되살리지 않는다", () => {
  const d = draft("supply:1@clear");
  for (const initial of [d, { ...d, sections: [...SECTIONS, { kind: "highlight", heading: "강조 문구", body: "사람 문구", from: "human" } as DraftSection] }]) {
    const edit = applyDraftEdit(initial, { highlights: [] });
    assert.ok(edit.ok);
    if (!edit.ok) continue;
    assert.deepEqual(renderDraft({ ...initial, sections: edit.sections }).highlights, []);
    assert.ok(!renderDraft({ ...initial, sections: edit.sections }).html.includes("5가지 옵션"));
    assert.ok(!renderDraft({ ...initial, sections: edit.sections }).html.includes("화기 가까이"));
  }
});

test("대표사진만 바꾼 후 원래 대표사진을 다시 선택할 수 있다", () => {
  const d = draft("supply:1@hero");
  const edit = applyDraftEdit(d, { hero: "https://x.com/a.jpg" });
  assert.ok(edit.ok);
  if (!edit.ok) return;
  const next = { ...d, sections: edit.sections };
  assert.ok(draftImagePool(next).all.includes("https://x.com/main.jpg"));
  assert.ok(applyDraftEdit(next, { hero: "https://x.com/main.jpg" }).ok);
});

test("등록 미리보기는 create와 같은 title·spec·supplier·사진 override와 지문을 쓴다", () => {
  const d = draft("supply:1@preview");
  const parsed = parseRegistrationPreview({ title: "새 상품명", spec: { modelNo: "K-NEW", madeIn: "" }, supplier: "확인된 공급사", images: ["https://x.com/a.jpg"], saleComposition: [{ label: "블랙", units: 3 }] });
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const preview = previewOf(d, parsed.override);
  const sent = renderDraft(d, parsed.override);
  assert.equal(preview.html, sent.html);
  assert.equal(preview.htmlDigest, sent.htmlDigest);
  assert.match(preview.html, /새 상품명/);
  assert.match(preview.html, /K-NEW/);
  assert.equal(preview.spec.madeIn, "중국", "등록의 빈 override는 저장 초안 값을 지우지 않는다");
  assert.notEqual(preview.htmlDigest, previewOf(d).htmlDigest, "최종 입력 변경은 지문을 바꾼다");
});

test("공급 5옵션 중 2선택 × 1·3개 구성: 미리보기와 서버 검증 아이템의 HTML·지문 일치", async () => {
  const { buildOptionItems } = await import("../lib/coupangAttributes.ts");
  const { buildDetailHtml } = await import("../lib/detailPage.ts");
  const { detailHtmlDigest } = await import("../lib/draftRender.ts");
  const { parseSaleComposition } = await import("../ui/src/lib/api/contract/saleComposition.ts");
  const labels = ["블랙", "화이트", "그린", "레드", "핑크"];
  const options = { sets: [{ name: "색상", values: labels }], items: labels.map((label, i) => ({ key: String(i), label, values: [label], addPrice: 0, stock: 20, sellable: true, hidden: false })) };
  const picks = options.items.slice(0, 2).flatMap((item) => [1, 3].map((units) => ({ key: item.key, label: item.label, units, sellPrice: 10_000 * units })));
  const built = buildOptionItems({ options, optionsError: null, picks, setAttributes: ["색상"],
    metaByName: new Map([["색상", { attributeTypeName: "색상" }], ["수량", { attributeTypeName: "수량", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개"] }]]),
    perSale: 1, resaleMinimum: null, baseCost: 5000,
  });
  assert.ok(built.ok, built.ok ? "" : built.reason);
  if (!built.ok) return;
  const d = draft("supply:1@composed");
  const saleComposition = picks.map(({ label, units }) => ({ label, units }));
  const raw = { title: d.title, spec: { modelNo: "K-3" }, supplier: "확인된 공급사", saleComposition };
  const previewInput = parseRegistrationPreview(raw);
  assert.ok(previewInput.ok);
  if (!previewInput.ok) return;
  const preview = previewOf(d, previewInput.override);
  const finalComposition = parseSaleComposition(built.items);
  assert.ok(finalComposition.ok);
  if (!finalComposition.ok) return;
  // create와 동일하게 초안 병합 입력을 보존하고 검증된 OptionItemPlan으로만 최종 구성 안내를 만든다.
  const prepared = renderDraft(d, { title: raw.title, spec: raw.spec, supplier: raw.supplier });
  const html = buildDetailHtml({ ...prepared.input, saleComposition: finalComposition.value });
  assert.equal(preview.html, html);
  assert.equal(preview.htmlDigest, detailHtmlDigest(html));
  assert.deepEqual(finalComposition.value, [{ label: "블랙", units: 1 }, { label: "블랙", units: 3 }, { label: "화이트", units: 1 }, { label: "화이트", units: 3 }]);
  assert.match(html, /판매 구성 안내/);
  assert.doesNotMatch(html, /그린|레드|핑크|5가지 옵션/);
  const deselected = renderDraft(d, { ...previewInput.override, saleComposition: saleComposition.slice(0, 2) });
  const changedUnits = renderDraft(d, { ...previewInput.override, saleComposition: [{ label: "블랙", units: 2 }, ...saleComposition.slice(1)] });
  assert.notEqual(deselected.htmlDigest, preview.htmlDigest, "옵션 해제는 이전 미리보기 지문을 무효화한다");
  assert.notEqual(changedUnits.htmlDigest, preview.htmlDigest, "수량 변경도 최종 HTML에 반영된다");
});

test("구성 미리보기는 빈 선택·잘못된 수량·중복을 거절하고 옵션명 HTML을 이스케이프한다", () => {
  for (const saleComposition of [undefined, [], [{ label: "블랙", units: 0 }], [{ label: "블랙", units: 1 }, { label: "블랙", units: 1 }]]) {
    assert.equal(parseRegistrationPreview({ title: "상품", spec: {}, saleComposition }).ok, false);
  }
  const parsed = parseRegistrationPreview({ title: "상품", spec: {}, saleComposition: [{ label: '<img src=x onerror="bad()">', units: 1 }] });
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const html = previewOf(draft("supply:1@escaped"), parsed.override).html;
  assert.match(html, /&lt;img src=x onerror=&quot;bad\(\)&quot;&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
});

test("휴지통은 초안·근거를 보존하며 복원 후 재승인 — 등록 이력·진행 중 등록 보호", () => {
  const db = new DatabaseSync(":memory:");
  try {
    ensureSourcingSchema(db);
    const d = draft("supply:1@trash");
    saveDraft(db, d);
    recordReview(db, d.id, "approved", "사람 승인");
    assert.equal(beginDraftRegistration(d.id), true);
    assert.equal(changeDraftTrash(db, d.id, false, "시험").ok, false);
    endDraftRegistration(d.id);
    assert.deepEqual(changeDraftTrash(db, d.id, false, "시험"), { ok: true, status: "trashed" });
    assert.deepEqual(readDraft(db, d.id)?.sections, d.sections);
    assert.deepEqual(readDraft(db, d.id)?.evidence, d.evidence);
    assert.equal(listDrafts(db).length, 0);
    assert.equal(buildDraftList(db, "trashed", null).rows.length, 1);
    assert.equal(saveDraft(db, d).saved, false, "자동 수집으로 되살리지 않는다");
    assert.throws(() => recordReview(db, d.id, "approved", "다른 경로 승인"), /휴지통/);
    assert.deepEqual(changeDraftTrash(db, d.id, true, "시험"), { ok: true, status: "ai_reviewed" });
    recordReview(db, d.id, "listed", "쿠팡 등록 이력");
    assert.equal(changeDraftTrash(db, d.id, false, "시험").ok, false);
    assert.equal(readDraft(db, d.id)?.status, "listed");
    const fresh = draft("supply:2@trash");
    saveDraft(db, fresh);
    changeDraftTrash(db, fresh.id, false, null);
    assert.deepEqual(changeDraftTrash(db, fresh.id, true, null), { ok: true, status: "draft" });
  } finally { endDraftRegistration("supply:1@trash"); db.close(); }
});

test("휴지통 복원은 예전 승인 파일을 대기로 바꿔 폴더 동기화의 자동 재승인을 막는다", () => {
  const db = new DatabaseSync(":memory:");
  const folder = path.join(dir, "trash-approval");
  const day = path.join(folder, "2026-10-09");
  fs.mkdirSync(day, { recursive: true });
  try {
    ensureSourcingSchema(db);
    const d = draft("supply:1@folder-trash");
    saveDraft(db, d);
    recordReview(db, d.id, "approved", "사람 승인");
    const files = [path.join(folder, `${safeFileName(d.id)}.md`), path.join(day, `${safeFileName(d.id)}.md`), path.join(day, "renamed-draft.md")];
    for (const file of files) fs.writeFileSync(file, `승인: 승인함\n초안ID: ${d.id}\n보존할 내용`, "utf-8");
    changeDraftTrash(db, d.id, false, "시험");
    assert.deepEqual(syncApprovalFolder(db, folder).approved, []);
    resetDraftApprovalFiles(d.id, folder);
    changeDraftTrash(db, d.id, true, "시험");
    assert.deepEqual(syncApprovalFolder(db, folder).approved, []);
    assert.equal(readDraft(db, d.id)?.status, "ai_reviewed");
    for (const file of files) assert.equal(fs.readFileSync(file, "utf-8"), `승인: 대기\n초안ID: ${d.id}\n보존할 내용`);
  } finally { db.close(); }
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

test("🔴 검수 화면 근거 문구 — 초안 가격이 임시값(floor)·옛 표본가(pool)일 때만 그 문구, 옛 confirmed 초안의 리뷰 0 동일상품가는 동일상품 기준 그대로(대표님 2026-10-18)", async () => {
  const { draftSaleOf } = await import("../app/api/v2/_lib/drafts.ts");
  const matched = { title: "모벵스턴 스텐 수저통 3구", price: 10_000, url: null, basis: "title" as const, priceEvidence: "listed" as const, reviewCount: 0 };
  const listed = draftSaleOf(draft("supply:9@x", { title: matched.title, priceBasis: "confirmed", evidence: { ...draft("supply:9@x").evidence, matched } }));
  // 판매 흔적 규칙 폐기 — 리뷰 0 이어도 같은 물건이 그 값에 걸려 있으니 동일상품이 기준이고, 리뷰 0 은 문구로만 남는다
  assert.equal(listed.basis, "same");
  assert.match(listed.basisLabel, /^동일상품 최저가 · .*모벵스턴 스텐 수저통 3구.* · 리뷰 0건\(그래도 같은 물건이 이 값에 걸려 있다\)$/);
  const floor = draftSaleOf(draft("supply:9@x", { priceBasis: "floor" }));
  assert.equal(floor.basisLabel, "판매가 미상 — 이 초안 가격은 최소마진가를 임시로 적은 값입니다(판매가 근거 아님)");
  const pool = draftSaleOf(draft("supply:9@x", { priceBasis: "pool" }));
  assert.match(pool.basisLabel, /옛 규칙의 키워드 전체 표본가/);
});

test("옛 초안의 C배송비 0 기록은 검수 원가·목록 마진에 그대로 재사용하지 않는다", async () => {
  const { detailOf, listRow } = await import("../app/api/v2/_lib/drafts.ts");
  const old = draft("supply:10@x", {
    title: "모벵스턴 스텐 수저통 3구", priceBasis: "confirmed", supplyCost: 5_000, marginRate: .7,
    evidence: { ...draft("supply:10@x").evidence,
      cost: { unit: 5_000, shipFee: 3_000, shipBearer: "C", shipBorne: 0 },
      matched: { title: "모벵스턴 스텐 수저통 3구", price: 10_000, url: null, basis: "title", priceEvidence: "sold", reviewCount: 20 },
    },
  });
  const detail = detailOf(old), row = listRow(old, null);
  assert.deepEqual([detail.supplyCost, detail.sale.realCost, detail.sale.shipBorne, row.supplyCost], [8_000, 8_000, 3_000, 8_000]);
  // 실원가 8,000원(상품 5,000 + 고객 무료배송 3,000) · 판매가 10,000원 → 마진 약 8% — 위탁 최소마진 10% 미달이라 비추천.
  // 옛 기록(배송비 부담 0)을 그대로 썼다면 38%가 나와 추천이 된다 — 그 값이 아니라 현재 원가로 잰 값이어야 한다.
  assert.equal(detail.sale.judgement, "비추천");
  assert.ok(detail.marginRate != null && detail.marginRate > 0 && detail.marginRate < 0.1, `배송비를 비용에 넣은 마진 ${detail.marginRate}`);
  assert.equal(row.marginRate, detail.marginRate);
  assert.notEqual(row.marginRate, .7, "저장된 과대마진 대신 현재 원가·판매가 기준으로 계산");
});
