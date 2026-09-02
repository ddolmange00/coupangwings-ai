// 상품 하나를 클릭했을 때 실제로 몇 초가 걸리는지 실측한다.
// 사용: node --experimental-strip-types scripts/probe-detail.mjs <키워드> <supply|dome> <상품번호>
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveProducts, resolveProductDetail, resolveOverseas, attachDomesticPrice } = await import("../lib/productResolve.ts");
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
const Q = { confirmed: "① 확정 — 같은 상품 확인", band: "② 시세 — 비슷한 상품들로 가격 결정", unknown: "③ 미지 — 아무도 안 팜", overseas: "④ 해외" };
console.log(`  ${Q[d.quadrant]}`);
console.log(`  등급 ${d.grade ?? "미확정"} ${d.score} · 짝 ${d.sale ? `유사도 ${d.sale.similarity.toFixed(2)} · ${d.sale.ratio.toFixed(1)}배 · "${d.sale.title.slice(0,26)}" ${d.sale.price.toLocaleString()}원` : "없음"}`);
if (d.band) {
  console.log(`  시세밴드 ${d.band.samples.length}건 · ${d.band.low.toLocaleString()}~${d.band.high.toLocaleString()}원 (중앙 ${d.band.median.toLocaleString()}) · 매입 대비 중앙 ${d.band.ratioMedian.toFixed(1)}배`);
  for (const x of d.band.samples.slice(0, 4)) console.log(`      ${x.similarity.toFixed(2)} ${x.price.toLocaleString().padStart(8)}원  ${x.title.slice(0, 40)}`);
}
if (d.suggested) console.log(`  권장가 ${d.suggested.low.toLocaleString()}~${d.suggested.high.toLocaleString()}원 (권장 ${d.suggested.price.toLocaleString()} · 손익하한 ${d.suggested.floor.toLocaleString()} · 마진 ${(d.suggested.marginRate*100).toFixed(1)}%)
          ${d.suggested.basis}`);
console.log(`  마진 ${d.margin ? (d.margin.rate * 100).toFixed(1) + "%" : "—"} · 판매가 출처 ${d.competition?.priceSource ?? "—"} · 판매처 ${d.competition?.sellerCount ?? "—"}곳 · 쿠팡 ${d.competition?.coupangLowest?.toLocaleString() ?? "—"}`);
console.log(`  상세재료 이미지 ${d.listing?.image ? "있음" : "없음"} · 옵션 ${d.listing?.optionCount} · 원산지 ${d.listing?.country} · 게이트 ${d.listing?.blockers.length}건`);
if (d.supplyComparison) {
  console.log(`  매입처 비교 ${d.supplyComparison.options.length}곳 · 최선 = ${d.supplyComparison.best?.source ?? "없음"}`);
  for (const o of d.supplyComparison.options) {
    const mark = o === d.supplyComparison.best ? "★" : " ";
    console.log(`   ${mark} ${o.source.padEnd(7)} 실질 ${String(o.landedCost).padStart(7)}${o.costIsFloor ? "^" : " "} · 별점 ${String(o.rating ?? "—").padStart(4)} 리뷰 ${String(o.reviewCount ?? "—").padStart(6)} · MOQ ${String(o.moq ?? "—").padStart(4)} · ${o.title.slice(0, 26)}`);
  }
  if (d.supplyComparison.bestReason) console.log(`     ↳ ${d.supplyComparison.bestReason}`);
  for (const e of d.supplyComparison.excluded) console.log(`   ✗ ${e.option.source} — ${e.why}`);
}
console.log(`  운영 ${d.operations?.model} · 초기발주금 ${d.operations?.initialCapital.toLocaleString()}원 · 재고 ${d.operations?.inventory} (${d.operations?.stockRisk}) · 계단가 ${d.operations?.tiers.length}구간`);
const t2 = Date.now();
const os = await resolveOverseas(keyword, deps);
console.log(`
해외  ${((Date.now() - t2) / 1000).toFixed(1)}초 — ${os.ok ? `${os.data.items.length}건 · 검색어 "${os.data.query}"${os.data.translated ? " (번역됨)" : ""}` : os.reason}`);
if (os.ok && os.data.items.length) {
  const withDom = await attachDomesticPrice(keyword, os.data.items, deps);
  for (const o of withDom.slice(0, 4)) {
    console.log(`  ${o.site} ${o.landedKrw?.toLocaleString() ?? "?"}원(관세반영) — ${o.title.slice(0, 40)}`);
    console.log(`      국내 ${o.domestic ? `${o.domestic.entryPrice.toLocaleString()}원에 걸면 마진 ${(o.domestic.marginRate*100).toFixed(1)}% ${o.domestic.worth ? "✓ 해볼 만함" : o.domestic.implausible ? `⚠ ${o.domestic.ratio.toFixed(0)}배 — 같은 물건인지 확인 필요` : "✗ 남는 게 없음"} (표본 ${o.domestic.sampleN}건 ${o.domestic.low.toLocaleString()}~${o.domestic.high.toLocaleString()})` : "시세 미확인"}`);
  }
}
db.close();
