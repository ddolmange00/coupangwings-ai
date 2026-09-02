// 확정 짝이 왜 안 나오나 — 가설 셋을 구분한다.
//  H1 검색이 0건이다(사다리·소스 문제)
//  H2 검색은 되는데 후보가 전부 다른 물건이다(시장 대응물 부재)
//  H3 노브랜드 도매 상품이 시장에 개별 등록돼 있지 않다(브랜드 유무로 갈린다)
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { classifyMarket } = await import("../lib/productResolve.ts");
const { leadBrand, matchSignal } = await import("../lib/productMatch.ts");
const { withCache, TTL } = await import("../lib/cache.ts");
const marketSearch = await import("../lib/marketSearch.ts");
const dome = await import("../lib/domeggook.ts");

const keywords = process.argv.slice(2);
const perKeyword = 6;
const rows = [];

for (const keyword of keywords) {
  const supply = await dome.searchSupply(keyword, "supply", perKeyword);
  if (!supply.ok) { console.log(`${keyword} 도매 실패: ${supply.reason}`); continue; }
  for (const item of supply.data.items.slice(0, perKeyword)) {
    if (!item.price) continue;
    const { value: r } = await withCache("market-search", `${keyword}\n${item.title}`, TTL.marketSearch, () =>
      marketSearch.shopItemsForProduct(item.title, 20, undefined, keyword),
    );
    const brand = leadBrand(item.title, keyword);
    if (!r.ok) {
      rows.push({ keyword, title: item.title, brand, found: 0, best: null, confirmed: false, band: false, fail: r.reason });
      continue;
    }
    const cands = r.data.items.filter((x) => x.lowestPrice > 0)
      .map((x) => ({ name: x.title, price: x.lowestPrice, source: r.data.source, link: x.link, productId: x.productId }));
    const { confirmed, band } = classifyMarket(item.title, cands, item.price, keyword);
    const corpus = cands.map((c) => c.name);
    const best = cands.map((c) => matchSignal(item.title, c.name, keyword, corpus))
      .reduce((m, s) => (s.similarity > (m?.similarity ?? -1) ? s : m), null);
    // 시장 후보 중 브랜드가 붙은 비율 — 다나와가 브랜드 공산품 위주인지 본다
    const branded = cands.filter((c) => leadBrand(c.name, keyword)).length;
    rows.push({
      keyword, title: item.title, brand, found: cands.length,
      best: best?.similarity ?? null, brandHit: best?.brandHit ?? false,
      confirmed: Boolean(confirmed), band: Boolean(band),
      marketBrandedShare: cands.length ? branded / cands.length : null, fail: null,
    });
  }
}

const n = rows.length;
const zero = rows.filter((r) => r.found === 0);
const withBrand = rows.filter((r) => r.brand);
const noBrand = rows.filter((r) => !r.brand);
const rate = (list) => (list.length ? `${list.filter((r) => r.confirmed).length}/${list.length}` : "0/0");
const avg = (list, k) => { const v = list.map((r) => r[k]).filter((x) => x != null); return v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(2) : "—"; };

console.log(`\n표본 ${n}건 · 키워드 ${keywords.length}개`);
console.log(`\n[H1] 검색 0건 : ${zero.length}건 (${((zero.length / n) * 100).toFixed(0)}%)`);
for (const z of zero.slice(0, 4)) console.log(`      ${z.title.slice(0, 34)} — ${String(z.fail ?? "결과 없음").slice(0, 60)}`);
console.log(`\n[H2] 검색은 됐는데 확정 못 함 : ${rows.filter((r) => r.found > 0 && !r.confirmed).length}건`);
console.log(`      최고 유사도 평균 ${avg(rows.filter((r) => r.found > 0), "best")} · 밴드는 잡힌 것 ${rows.filter((r) => r.band).length}건`);
console.log(`\n[H3] 브랜드 유무로 갈리나`);
console.log(`      도매 상품에 브랜드 있음 ${withBrand.length}건 → 확정 ${rate(withBrand)} · 최고유사도 평균 ${avg(withBrand, "best")}`);
console.log(`      브랜드 없음        ${noBrand.length}건 → 확정 ${rate(noBrand)} · 최고유사도 평균 ${avg(noBrand, "best")}`);
console.log(`\n[참고] 시장(다나와) 후보 중 브랜드가 붙은 비율 평균 ${avg(rows.filter((r) => r.found > 0), "marketBrandedShare")}`);
console.log(`\n전체 확정률 ${rate(rows)}`);
console.log("\n건별:");
for (const r of rows) {
  console.log(`  ${r.confirmed ? "확정" : r.band ? "밴드" : r.found === 0 ? "0건" : "미확정"} | 브랜드 ${(r.brand ?? "—").padEnd(8)} | 후보 ${String(r.found).padStart(2)} | 유사도 ${r.best == null ? "—" : r.best.toFixed(2)} | ${r.title.slice(0, 34)}`);
}
