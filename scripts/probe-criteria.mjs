// 조건을 실데이터에 걸어 본다. 자동(조임) vs 검색(품)이 실제로 몇 건을 통과시키나.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts } = await import("../lib/productResolve.ts");
const { AUTO_CRITERIA, SEARCH_CRITERIA, applyCriteria } = await import("../lib/criteria.ts");
const { realProductDeps } = await import("./productDeps.mjs");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await realProductDeps();
const keyword = process.argv[2] ?? "칼꽂이";

for (const [label, criteria] of [["자동(조임)", AUTO_CRITERIA], ["검색(품)", SEARCH_CRITERIA]]) {
  const list = await resolveProducts(
    db,
    { keyword, limit: 30, minMarginRate: criteria.minMarginRate, sellPricePercentile: criteria.sellPricePercentile },
    deps,
  );
  if (!list.ok) { console.log(label, "실패", list.reason); continue; }
  const { passed, rejected, blockedBy } = applyCriteria(list.data, criteria);
  console.log(`\n[${label}] 후보 ${list.data.length} → 통과 ${passed.length} · 탈락 ${rejected.length}`);
  console.log("  걸린 조건:", Object.entries(blockedBy).map(([k, v]) => `${k} ${v}건`).join(" · ") || "없음");
  const unknownCount = {};
  for (const r of rejected) for (const u of r.verdict.unknown) unknownCount[u.field] = (unknownCount[u.field] ?? 0) + 1;
  console.log("  판정 불가:", Object.entries(unknownCount).map(([k, v]) => `${k} ${v}건`).join(" · ") || "없음");
  for (const p of passed.slice(0, 3)) {
    console.log(`  ✓ ${p.grade}${p.score} ${p.title.slice(0, 28)} 매입 ${p.supply.price.toLocaleString()} · ${p.margin ? (p.margin.rate*100).toFixed(1)+"%" : "~"+(p.suggested.marginRate*100).toFixed(1)+"%"}`);
  }
  for (const r of rejected.slice(0, 2)) {
    console.log(`  ✗ ${r.candidate.title.slice(0, 24)} — ${r.verdict.failures.map((f) => f.why).join(" / ").slice(0, 90)}`);
  }
}
db.close();
