// 상세 → 초안 → 상세페이지 조각까지 실데이터로 돌려 본다.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, resolveProductDetail } = await import("../lib/productResolve.ts");
const { draftFrom, saveDraft, saveSections, readDraft, listDrafts } = await import("../lib/productDraft.ts");
const { buildSections } = await import("../lib/draftCopy.ts");
const { classifyDetailImages, sharedImages } = await import("../lib/detailPage.ts");
const domeApi = await import("../lib/domeggook.ts");
const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
const { llmChat } = await import("../lib/llm.ts");
const { realProductDeps } = await import("./productDeps.mjs");
const { PRODUCT_MARGIN_POLICY } = await import("../lib/sourcingPolicy.ts");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"));
ensureSourcingSchema(db);
const deps = await realProductDeps();
const keyword = process.argv[2] ?? "칼꽂이";
const take = Number(process.argv[3] ?? 2);

/** 같은 공급사의 공통 배너를 가리려면 상품 여러 개를 봐야 한다 — 번호와 함께 모은다. */
const seenImages = [];

const list = await resolveProducts(db, { keyword, limit: 30, minMarginRate: 0 }, deps);
if (!list.ok) throw new Error(list.reason);
console.log(`목록 ${list.data.length}건 · 상위 ${take}건으로 초안을 만든다\n`);

for (const row of list.data.slice(0, take)) {
  const [origin, no] = row.id.split(":");
  const d = await resolveProductDetail(db, { keyword, origin, no, minMarginRate: PRODUCT_MARGIN_POLICY.minimum }, deps);
  if (!d.ok) { console.log(`  ✗ ${row.title.slice(0, 24)} — ${d.reason}`); continue; }

  let imageNote = "";
  const draft = draftFrom(d.data, keyword);
  if (!draft) { console.log(`  ✗ ${row.title.slice(0, 24)} — 초안 불가(살 곳 또는 가격 없음)`); continue; }

  const saved = saveDraft(db, draft);
  const facts = {
    optionCount: d.data.listing?.optionCount ?? 1,
    country: d.data.listing?.country ?? "",
    manufacturer: d.data.listing?.manufacturer ?? "",
    model: d.data.listing?.model ?? null,
    categoryPath: d.data.listing?.categoryPath ?? [],
    shipFee: d.data.supply?.shipFee ?? null,
    shipBearer: d.data.supply?.shipBearer ?? null,
    returnShippingFee: d.data.operations?.returnShippingFee ?? null,
    marketTitles: (d.data.band?.samples ?? []).map((s) => s.title),
    // 🔴 사용권이 없으면 사진을 아예 안 싣는다. 공급사가 허락하지 않은 이미지를 쓰면
    //    저작권 문제이고, listing.blockers 가 이미 그 사유로 등록을 막는다.
    mainImage: d.data.listing?.imageReusable ? (d.data.listing?.image ?? null) : null,
    detailImages: [],
  };
  if (d.data.listing?.imageReusable) {
    const raw = await domeApi.detailImages(no, origin);
    if (raw.ok) {
      seenImages.push({ no, urls: raw.data });
      const picked = classifyDetailImages(raw.data, sharedImages(seenImages));
      facts.detailImages = picked.product;
      imageNote = `사진 ${picked.product.length}장 (원본 ${raw.data.length}장 중)`;
    } else {
      imageNote = `상세 사진 조회 실패 — ${raw.reason.slice(0, 40)}`;
    }
  } else {
    imageNote = "이미지 사용권 없음 — 사진을 싣지 않았습니다";
  }
  const built = await buildSections(draft, facts, {
    write: async (system, user) => (await llmChat(system, [{ role: "user", content: user }], { timeoutMs: 60_000, maxTokens: 200 })).text,
  });
  if (built.sections.length) saveSections(db, draft.id, built.sections);

  console.log(`  ▶ ${draft.title.slice(0, 30)}`);
  console.log(`     매입 ${draft.supplySource} ${draft.supplyCost.toLocaleString()}원 · 판매 ${draft.price.low.toLocaleString()}~${draft.price.high.toLocaleString()} (권장 ${draft.price.mid.toLocaleString()}) · 근거 ${draft.priceBasis} · 마진 ${draft.marginRate == null ? "—" : (draft.marginRate * 100).toFixed(1) + "%"}`);
  console.log(`     저장 ${saved.saved ? "됨" : "안 됨(" + saved.reason + ")"} · 조각 ${built.sections.length}개 · ${imageNote}${built.reason ? " · " + built.reason.slice(0, 60) : ""}`);
  for (const s of built.sections) console.log(`       [${s.from === "generated" ? "AI" : "원문"}] ${s.kind.padEnd(9)} ${s.body.replace(/\n/g, " / ").slice(0, 62)}`);
}

console.log(`\nDB 초안 ${listDrafts(db).length}건 (draft ${listDrafts(db, "draft").length})`);
db.close();
