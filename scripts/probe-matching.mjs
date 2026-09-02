// 짝 매칭 정확도 — 현행(키워드 표본 40건) vs 개선(상품별 직접검색 + 브랜드 신호 + 앵커 사다리).
// 사용: node --experimental-strip-types scripts/probe-matching.mjs <키워드> [건수]
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { readMarketItems, pairWithMarket } = await import("../lib/productResolve.ts");
const { shopItemsForProduct, productSearchQueries } = await import("../lib/marketSearch.ts");
const { matchSignal, leadBrand } = await import("../lib/productMatch.ts");
const dome = await import("../lib/domeggook.ts");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const keyword = process.argv[2] ?? "칼꽂이";
const take = Number(process.argv[3] ?? 6);

const pool = readMarketItems(db, keyword);
const supply = await dome.searchSupply(keyword, "supply", 20);
if (!supply.ok) throw new Error(supply.reason);

console.log(`키워드 "${keyword}" — 저장된 시장 표본 ${pool.length}건\n`);
let poolHit = 0;
let liveHit = 0;
let liveSame = 0;
let n = 0;

for (const item of supply.data.items.slice(0, take)) {
  n += 1;
  console.log("─".repeat(78));
  console.log(`도매: ${item.title.slice(0, 60)}`);
  console.log(`      브랜드 추정: ${leadBrand(item.title) ?? "(없음 — 제목만으로는 특정 불가 부류)"}`);

  const a = pairWithMarket(item.title, pool);
  if (a) poolHit += 1;
  console.log(`  현행  ${a ? `${a.similarity.toFixed(2)} ${a.row.name.slice(0, 40)} (${a.row.price.toLocaleString()}원)` : "짝 없음"}`);

  const live = await shopItemsForProduct(item.title, 20, undefined, keyword);
  if (!live.ok) {
    console.log(`  개선  검색 실패 — ${live.reason.slice(0, 90)}`);
    continue;
  }
  const scored = live.data.items
    .map((x) => ({ x, m: matchSignal(item.title, x.title) }))
    .filter((r) => r.m.confidence)
    .sort((p, q) => (q.m.brandHit ? 1 : 0) - (p.m.brandHit ? 1 : 0) || q.m.similarity - p.m.similarity);
  const b = scored[0];
  if (b) liveHit += 1;
  if (b?.m.confidence === "same") liveSame += 1;
  console.log(`  개선  사다리 ${JSON.stringify(productSearchQueries(item.title, keyword).slice(0, 3))}`);
  console.log(
    `        ${b ? `${b.m.similarity.toFixed(2)}${b.m.brandHit ? " +브랜드일치" : ""} [${b.m.confidence}] ${b.x.title.slice(0, 40)} (${b.x.lowestPrice?.toLocaleString()}원)` : `후보 ${live.data.items.length}건 전부 유사도 미달 — 짝 없음으로 둔다`}`,
  );
}
console.log("═".repeat(78));
console.log(`상품 ${n}건 — 현행 짝 ${poolHit}건 · 개선 짝 ${liveHit}건(그중 동일추정 ${liveSame}건)`);
db.close();
