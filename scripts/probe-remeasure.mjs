// 네이버를 붙인 뒤 **확정 짝이 실제로 늘었나** — 같은 3키워드 18건으로 재측정한다.
//
// 🔴 비교 기준(이전 실측 2026-09-03, 같은 키워드·같은 판정기):
//      다나와만 쓸 때 확정 2/18 · 검색 0건 4/18 · 유사도가 낮아 물을 것도 없음 4/18
//    그때와 지금 사이에 바뀐 것은 **시장 공급자**뿐이다(판정기 matchSignal 은 그대로).
//    밴드 정제(세트·이상치)는 그 뒤에 들어갔지만 확정 짝 판정에는 관여하지 않는다.
//
// 🔴 캐시를 반드시 먼저 비울 것 — 다나와 시절 결과가 남아 있으면 개선이 0으로 나온다.
//    DELETE FROM source_crawl_cache WHERE mode='market-search'
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { classifyMarket } = await import("../lib/productResolve.ts");
const { matchSignal } = await import("../lib/productMatch.ts");
const { withCache, TTL } = await import("../lib/cache.ts");
const { marketSourceLabel, BrightDataPilotBudget } = await import("../lib/marketSources.ts").then(async (m) => ({
  ...m,
  BrightDataPilotBudget: (await import("../lib/marketSearch.ts")).BrightDataPilotBudget,
}));
const marketSearch = await import("../lib/marketSearch.ts");
const dome = await import("../lib/domeggook.ts");

const keywords = process.argv.slice(2).length ? process.argv.slice(2) : ["칼꽂이", "수저통", "보냉가방"];
const perKeyword = 6;
const before = new BrightDataPilotBudget().peek();
const rows = [];

for (const keyword of keywords) {
  const supply = await dome.searchSupply(keyword, "supply", perKeyword);
  if (!supply.ok) { console.log(`${keyword} 도매 실패: ${supply.reason}`); continue; }
  for (const item of supply.data.items.slice(0, perKeyword)) {
    if (!item.price) continue;
    const { value: r } = await withCache("market-search", `${keyword}\n${item.title}`, TTL.marketSearch, () =>
      marketSearch.shopItemsForProduct(item.title, 20, undefined, keyword),
    );
    const row = { keyword, title: item.title, cost: item.price, source: null, found: 0, confirmed: null, best: null, rated: 0, reviewed: 0, fail: null };
    rows.push(row);
    if (!r.ok) { row.fail = r.reason.split(" | ").pop()?.slice(0, 70) ?? "실패"; continue; }

    row.source = r.data.source;
    const cands = r.data.items
      .filter((x) => x.lowestPrice > 0)
      .map((x) => ({
        name: x.title, price: x.lowestPrice, source: r.data.source, link: x.link,
        productId: x.productId ?? null, rating: x.rating ?? null, reviewCount: x.reviewCount ?? null,
      }));
    row.found = cands.length;
    row.rated = cands.filter((c) => c.rating != null).length;
    row.reviewed = cands.filter((c) => c.reviewCount != null).length;

    const { confirmed } = classifyMarket(item.title, cands, item.price, keyword);
    row.confirmed = confirmed;
    const corpus = cands.map((c) => c.name);
    row.best = cands.map((c) => matchSignal(item.title, c.name, keyword, corpus))
      .reduce((m, s) => Math.max(m, s.similarity), 0);
  }
}

const after = new BrightDataPilotBudget().peek();
const n = rows.length;
const ok = rows.filter((r) => r.confirmed);
const zero = rows.filter((r) => r.found === 0);
const naver = rows.filter((r) => r.source === "brightdata_naver");
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(0)}%` : "—");

console.log(`\n${"=".repeat(74)}`);
console.log(`표본 ${n}건 · 키워드 ${keywords.length}개 · Bright Data 크레딧 ${after.used - before.used}건 사용`);
console.log(`\n확정 짝  ${ok.length}/${n} (${pct(ok.length, n)})   ← 이전 실측(다나와만): 2/18 (11%)`);
console.log(`검색 0건 ${zero.length}/${n} (${pct(zero.length, n)})   ← 이전 실측: 4/18 (22%)`);
console.log(`\n출처별:`);
for (const src of [...new Set(rows.map((r) => r.source).filter(Boolean))]) {
  const g = rows.filter((r) => r.source === src);
  console.log(`  ${marketSourceLabel(src).padEnd(18)} ${g.length}건 · 확정 ${g.filter((r) => r.confirmed).length}건`);
}
if (naver.length) {
  const cand = naver.reduce((a, r) => a + r.found, 0);
  console.log(`\n품질 신호(네이버 후보 ${cand}건 기준):`);
  console.log(`  별점 있는 후보 ${naver.reduce((a, r) => a + r.rated, 0)}건 (${pct(naver.reduce((a, r) => a + r.rated, 0), cand)})`);
  console.log(`  리뷰 있는 후보 ${naver.reduce((a, r) => a + r.reviewed, 0)}건 (${pct(naver.reduce((a, r) => a + r.reviewed, 0), cand)})`);
}

console.log(`\n건별:`);
for (const r of rows) {
  const tag = r.confirmed ? "✅확정" : r.found === 0 ? "  0건" : r.fail ? " 실패" : "  미확정";
  const ratio = r.confirmed ? ` · ${(r.confirmed.row.price / r.cost).toFixed(1)}배` : "";
  console.log(`  ${tag} | ${(r.source ? marketSourceLabel(r.source) : "—").padEnd(16)} | 후보 ${String(r.found).padStart(2)} | 유사도 ${r.best == null ? "—  " : r.best.toFixed(2)} | ${r.title.slice(0, 30)}`);
  if (r.confirmed) console.log(`         ↳ ${r.confirmed.row.price.toLocaleString("ko-KR")}원${ratio} ★${r.confirmed.row.rating ?? "—"} 리뷰 ${r.confirmed.row.reviewCount ?? "—"} | ${r.confirmed.row.name.slice(0, 40)}`);
  if (r.fail) console.log(`         ↳ ${r.fail}`);
}
