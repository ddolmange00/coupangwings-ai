// 상품 공급 함수를 실제 DB·실제 API 로 돌려본다. 지어낸 숫자로 화면을 설계하지 않는다.
// 사용: node --experimental-strip-types scripts/probe-products.mjs <키워드> [키워드...]
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, readMarketItems } = await import("../lib/productResolve.ts");
const { realProductDeps } = await import("./productDeps.mjs");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await realProductDeps();

for (const keyword of process.argv.slice(2)) {
  const market = readMarketItems(db, keyword);
  const result = await resolveProducts(db, { keyword, limit: 30, deepMatchLimit: 8 }, deps);
  console.log(`\n${"═".repeat(80)}\n${keyword} — 저장된 시장 표본 ${market.length}건`);
  if (!result.ok) { console.log("  실패:", result.reason); continue; }
  const rows = result.data;
  const live = rows.filter((r) => r.sale?.via === "live");
  const same = rows.filter((r) => r.sale?.confidence === "same");
  console.log(`  도매 ${rows.length}건 · 짝 ${rows.filter(r=>r.sale).length}건(직접검색 ${live.length}) · 동일추정 ${same.length} · 추천가 ${rows.filter(r=>r.suggested).length} · 해외 ${rows[0]?.overseas.length ?? 0}`);
  console.table(rows.slice(0, 8).map((r) => ({
    등급: r.grade ?? "미확정",
    점수: r.score,
    "도매 상품": r.title.slice(0, 20),
    매입: r.supply?.price?.toLocaleString(),
    "짝 / 추천가": r.sale ? r.sale.title.slice(0, 20) : "(추천가)",
    판매가: r.sale ? r.sale.price.toLocaleString() : (r.suggested ? r.suggested.price.toLocaleString() : "—"),
    신뢰: r.sale ? `${r.sale.confidence}/${r.sale.similarity.toFixed(2)}` : "제안",
    판매처: r.competition ? `${r.competition.sellerCount}곳` : "—",
    쿠팡가: r.competition?.coupangLowest?.toLocaleString() ?? "—",
    마진율: r.margin ? `${(r.margin.rate*100).toFixed(1)}%` : (r.suggested ? `~${(r.suggested.marginRate*100).toFixed(1)}%` : "—"),
  })));
}
db.close();
