// 상품 하나를 클릭했을 때 실제로 몇 초가 걸리는지 실측한다.
// 사용: node --experimental-strip-types scripts/probe-detail.mjs <키워드> <supply|dome> <상품번호>
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, resolveProductDetail, resolveOverseas } = await import("../lib/productResolve.ts");
const { realProductDeps } = await import("./productDeps.mjs");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await realProductDeps();
const keyword = process.argv[2] ?? "칼꽂이";

const t0 = Date.now();
const list = await resolveProducts(db, { keyword, limit: 30 }, deps);
console.log(`목록  ${((Date.now() - t0) / 1000).toFixed(1)}초 — ${list.ok ? list.data.length + "건" : list.reason}`);
if (!list.ok) process.exit(0);
console.table(list.data.slice(0, 6).map((r) => ({
  등급: r.grade ?? "—", 점수: r.score,
  상품: r.title.slice(0, 26), 매입: r.supply?.price?.toLocaleString(),
  추천가: r.suggested?.price?.toLocaleString() ?? "—",
  "추천가 마진": r.suggested ? `${(r.suggested.marginRate * 100).toFixed(1)}%` : "—",
})));

const pick = list.data[0];
const [origin, no] = pick.id.split(":");
const t1 = Date.now();
const detail = await resolveProductDetail(db, { keyword, origin, no }, deps);
console.log(`\n상세  ${((Date.now() - t1) / 1000).toFixed(1)}초 — "${pick.title.slice(0, 30)}"`);
if (!detail.ok) { console.log("  실패:", detail.reason); process.exit(0); }
const d = detail.data;
console.log(`  등급 ${d.grade ?? "미확정"} ${d.score} · 짝 ${d.sale ? `${d.sale.confidence}/${d.sale.similarity.toFixed(2)} "${d.sale.title.slice(0,28)}" ${d.sale.price.toLocaleString()}원` : "없음"}`);
console.log(`  마진 ${d.margin ? (d.margin.rate * 100).toFixed(1) + "%" : "—"} · 판매가 출처 ${d.competition?.priceSource ?? "—"} · 판매처 ${d.competition?.sellerCount ?? "—"}곳 · 쿠팡 ${d.competition?.coupangLowest?.toLocaleString() ?? "—"}`);
console.log(`  상세재료 이미지 ${d.listing?.image ? "있음" : "없음"} · 옵션 ${d.listing?.optionCount} · 원산지 ${d.listing?.country} · 게이트 ${d.listing?.blockers.length}건`);
console.log(`  운영 ${d.operations?.model} · 초기발주금 ${d.operations?.initialCapital.toLocaleString()}원 · 재고 ${d.operations?.inventory} (${d.operations?.stockRisk}) · 계단가 ${d.operations?.tiers.length}구간`);
const t2 = Date.now();
const os = await resolveOverseas(keyword, deps);
console.log(`
해외  ${((Date.now() - t2) / 1000).toFixed(1)}초 — ${os.ok ? os.data.length + "건" : os.reason}`);
db.close();
