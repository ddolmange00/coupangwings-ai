// 자동 S급 추출 전체를 실측한다 — 몇 건을 보고, 몇 건을 열고, 몇 건이 남고, 얼마나 걸리나.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, resolveProductDetail } = await import("../lib/productResolve.ts");
const { AUTO_CRITERIA, extractTopProducts } = await import("../lib/criteria.ts");
const { loadCriteria } = await import("../lib/criteriaStore.ts");
const { realProductDeps } = await import("./productDeps.mjs");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await realProductDeps();
const keyword = process.argv[2] ?? "칼꽂이";
const maxOpen = Number(process.argv[3] ?? 3);

const criteria = loadCriteria("auto");
console.log(`조건(auto): 마진 ${(criteria.minMarginRate*100).toFixed(0)}%↑ · 매입 ${criteria.cost.min?.toLocaleString()}~${criteria.cost.max?.toLocaleString()} · 근거 ${criteria.evidence} · 등급 ${criteria.minGrade}↑ · MOQ ${criteria.maxMoq}↓`);

const t0 = Date.now();
const list = await resolveProducts(db, { keyword, limit: 30, minMarginRate: criteria.minMarginRate, sellPricePercentile: criteria.sellPricePercentile }, deps);
if (!list.ok) throw new Error(list.reason);
console.log(`목록 ${((Date.now()-t0)/1000).toFixed(1)}초 · ${list.data.length}건`);

const result = await extractTopProducts(
  list.data,
  criteria,
  async (c) => {
    const [origin, no] = c.id.split(":");
    const r = await resolveProductDetail(db, { keyword, origin, no, minMarginRate: criteria.minMarginRate, sellPricePercentile: criteria.sellPricePercentile }, deps);
    return r.ok ? r.data : null;
  },
  { maxOpen },
);

console.log(`\n▶ 훑음 ${result.scanned} · 염 ${result.opened} · S급 ${result.picked.length} · ${(result.tookMs/1000).toFixed(1)}초`);
console.log("  걸린 조건:", Object.entries(result.blockedBy).map(([k,v]) => `${k} ${v}건`).join(" · ") || "없음");
for (const p of result.picked) {
  console.log(`  ★ ${p.grade}${p.score} ${p.title.slice(0,30)}`);
  console.log(`      매입 ${p.supply.price.toLocaleString()} → ${p.sale ? `${p.sale.price.toLocaleString()}(${p.competition?.priceSource})` : "추천 "+p.suggested?.price.toLocaleString()} · 마진 ${p.margin ? (p.margin.rate*100).toFixed(1)+"%" : "~"+(p.suggested?.marginRate*100).toFixed(1)+"%"} · 근거 ${p.sale?.basis ?? "추천가"}`);
}
console.log("\n  열어보고 떨어진 것:");
for (const r of result.rejected.filter((x) => /확인|이미지|사진|상세/.test(x.why)).slice(0, 6)) {
  console.log(`    ✗ ${r.title.slice(0,26)} — ${r.why.slice(0,100)}`);
}
db.close();
