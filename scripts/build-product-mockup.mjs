// 상품 목업에 실제 resolveProducts 출력을 주입한다. 지어낸 숫자로 승인을 받지 않는다.
// 사용: node --experimental-strip-types scripts/build-product-mockup.mjs <template> <out> <키워드...>
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, readMarketItems } = await import("../lib/productResolve.ts");
const { realProductDeps } = await import("./productDeps.mjs");

const [templatePath, outPath, ...keywords] = process.argv.slice(2);
if (!templatePath || !outPath || !keywords.length) {
  throw new Error("사용법: build-product-mockup.mjs <template> <out> <키워드...>");
}

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await realProductDeps();
const out = {};

for (const keyword of keywords) {
  const market = readMarketItems(db, keyword);
  const result = await resolveProducts(db, { keyword, limit: 30, deepMatchLimit: 10 }, deps);
  if (!result.ok) { console.log(`  건너뜀 ${keyword} — ${result.reason}`); continue; }
  out[keyword] = {
    market: market.map((m) => m.price),
    rows: result.data.map((r) => ({
      id: r.id, title: r.title, origin: r.origin, quadrant: r.quadrant,
      grade: r.grade, score: r.score, action: r.action,
      supply: r.supply, sale: r.sale, margin: r.margin,
      suggested: r.suggested, overseas: r.overseas, missing: r.missing,
      parts: r.scored.components.map((c) => ({
        l: c.label, v: c.value, w: c.weight, raw: c.raw, src: c.source, f: c.formula,
      })),
    })),
  };
  const rows = result.data;
  console.log(`  ${keyword} — 도매 ${rows.length} · 짝 ${rows.filter(r=>r.sale).length}(동일 ${rows.filter(r=>r.sale?.confidence==="same").length}) · 추천가 ${rows.filter(r=>r.suggested).length} · 해외 ${rows[0]?.overseas.length ?? 0}`);
}
db.close();

const template = fs.readFileSync(templatePath, "utf-8");
if (!template.includes("__MOCKUP_DATA__")) throw new Error("템플릿에 __MOCKUP_DATA__ 자리가 없습니다");
fs.writeFileSync(outPath, template.replace("__MOCKUP_DATA__", JSON.stringify(out)), "utf-8");
console.log(`주입 완료 → ${outPath} (${Math.round(fs.statSync(outPath).size / 1024)}KB)`);
