// 조건 조절 화면 목업에 실제 후보를 주입한다. 조건을 움직였을 때의 반응을 진짜 데이터로 본다.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts } = await import("../lib/productResolve.ts");
const { AUTO_CRITERIA, SEARCH_CRITERIA } = await import("../lib/criteria.ts");

const [templatePath, outPath, ...keywords] = process.argv.slice(2);
const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const { realProductDeps } = await import("./productDeps.mjs");
const deps = await realProductDeps();

const sets = {};
for (const keyword of keywords) {
  // 조건 반응을 보려면 마진이 조건에 따라 달라지면 안 된다 —
  // 가장 느슨한 값으로 한 번 뽑아 두고 화면에서 조건만 바꿔 본다.
  const r = await resolveProducts(db, { keyword, limit: 30, minMarginRate: 0, sellPricePercentile: 0.25 }, deps);
  if (!r.ok) { console.log(`  건너뜀 ${keyword} — ${r.reason}`); continue; }
  sets[keyword] = r.data.map((c) => ({
    id: c.id,
    title: c.title,
    origin: c.origin,
    grade: c.grade,
    score: c.score,
    cost: c.supply?.price ?? null,
    moq: c.supply?.moq ?? null,
    shipFee: c.supply?.shipFee ?? null,
    marginRate: c.margin?.rate ?? c.suggested?.marginRate ?? null,
    sellPrice: c.sale?.price ?? c.suggested?.price ?? null,
    hasSale: Boolean(c.sale),
    basis: c.sale?.basis ?? null,
    searched: c.missing.some((m) => m.field === "sale" && !/아직 정밀 조회하지 않았습니다/.test(m.reason)),
  }));
  console.log(`  ${keyword} — 후보 ${sets[keyword].length}건`);
}
db.close();

const payload = { sets, auto: AUTO_CRITERIA, search: SEARCH_CRITERIA };
const template = fs.readFileSync(templatePath, "utf-8");
fs.writeFileSync(outPath, template.replace("__MOCKUP_DATA__", JSON.stringify(payload)), "utf-8");
console.log(`주입 완료 → ${outPath} (${Math.round(fs.statSync(outPath).size / 1024)}KB)`);
