// 상품 상세 목업에 실제 resolveProductDetail 출력을 주입한다.
// 사용: node --experimental-strip-types scripts/build-detail-mockup.mjs <template> <out> <키워드> [건수]
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, resolveProductDetail, resolveOverseas, attachDomesticPrice, readMarketItems } =
  await import("../lib/productResolve.ts");
const { realProductDeps } = await import("./productDeps.mjs");

const [templatePath, outPath, keyword, countRaw, ...pins] = process.argv.slice(2);
const count = Number(countRaw ?? 3);
// pins = "supply:27630743" 처럼 반드시 포함할 상품. 확정 짝 사례를 목업에 담기 위한 것.
const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await realProductDeps();

const t0 = Date.now();
const list = await resolveProducts(db, { keyword, limit: 30 }, deps);
if (!list.ok) throw new Error(list.reason);
const listMs = Date.now() - t0;
console.log(`목록 ${(listMs / 1000).toFixed(1)}초 · ${list.data.length}건`);

const slimRow = (r) => ({
  id: r.id, title: r.title, origin: r.origin, quadrant: r.quadrant,
  grade: r.grade, score: r.score, action: r.action,
  band: r.band ?? null, listingImage: r.listing?.image ?? null, overseasQuery: r.overseasQuery ?? null, overseasTranslated: r.overseasTranslated ?? false,
  supply: r.supply, sale: r.sale, margin: r.margin, suggested: r.suggested,
  competition: r.competition, overseas: r.overseas, missing: r.missing,
  listing: r.listing ?? null, operations: r.operations ?? null,
  parts: r.scored.components.map((c) => ({ l: c.label, v: c.value, w: c.weight, raw: c.raw, src: c.source, f: c.formula })),
});

const details = {};
const timings = { listMs };
const pinned = pins.map((id) => list.data.find((r) => r.id === id)).filter(Boolean);
const picks = [...pinned, ...list.data.filter((r) => !pins.includes(r.id)).slice(0, Math.max(0, count - pinned.length))];
for (const row of picks) {
  const [origin, no] = row.id.split(":");
  const t1 = Date.now();
  const d = await resolveProductDetail(db, { keyword, origin, no }, deps);
  const detailMs = Date.now() - t1;
  if (!d.ok) { console.log(`  ${row.title.slice(0, 24)} — 실패 ${d.reason}`); continue; }
  const t2 = Date.now();
  const os = await resolveOverseas(keyword, deps);
  const withDomestic = os.ok ? await attachDomesticPrice(keyword, os.data.items, deps) : [];
  const overseasMs = Date.now() - t2;
  const full = {
    ...d.data,
    overseas: withDomestic,
    overseasQuery: os.ok ? os.data.query : null,
    overseasTranslated: os.ok ? os.data.translated : false,
  };
  details[row.id] = { ...slimRow(full), _ms: { detailMs, overseasMs } };
  console.log(`  ${row.title.slice(0, 24)} — 상세 ${(detailMs / 1000).toFixed(1)}초 · 해외 ${(overseasMs / 1000).toFixed(1)}초`);
  timings.detailMs = detailMs;
  timings.overseasMs = overseasMs;
}
db.close();

const payload = {
  keyword,
  timings,
  market: readMarketItems(new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true }), keyword).map((m) => m.price),
  rows: list.data.map(slimRow),
  details,
};
const template = fs.readFileSync(templatePath, "utf-8");
fs.writeFileSync(outPath, template.replace("__MOCKUP_DATA__", JSON.stringify(payload)), "utf-8");
console.log(`주입 완료 → ${outPath} (${Math.round(fs.statSync(outPath).size / 1024)}KB)`);
