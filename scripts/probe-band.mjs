// 밴드에 실제로 뭐가 들어 있나 — 89% 의 상품이 이 값으로 가격을 받는다.
// 확정 짝은 2/18 뿐이므로 정확도의 실체는 여기다.
import path from "node:path";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { classifyMarket } = await import("../lib/productResolve.ts");
const { withCache, TTL } = await import("../lib/cache.ts");
const marketSearch = await import("../lib/marketSearch.ts");
const dome = await import("../lib/domeggook.ts");

const won = (n) => Math.round(n).toLocaleString("ko-KR");
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

for (const keyword of process.argv.slice(2)) {
  const supply = await dome.searchSupply(keyword, "supply", 6);
  if (!supply.ok) { console.log(`${keyword} 실패: ${supply.reason}`); continue; }
  console.log(`\n${"=".repeat(78)}\n■ ${keyword}`);
  for (const item of supply.data.items.slice(0, 6)) {
    if (!item.price) continue;
    const { value: r } = await withCache("market-search", `${keyword}\n${item.title}`, TTL.marketSearch, () =>
      marketSearch.shopItemsForProduct(item.title, 20, undefined, keyword),
    );
    if (!r.ok) continue;
    const cands = r.data.items.filter((x) => x.lowestPrice > 0)
      .map((x) => ({ name: x.title, price: x.lowestPrice, source: r.data.source, link: x.link, productId: x.productId }));
    const { band } = classifyMarket(item.title, cands, item.price, keyword);
    console.log(`\n  ▶ ${item.title.slice(0, 46)}\n    매입 ${won(item.price)}원 · 후보 ${cands.length}건`);
    if (!band) { console.log("    밴드 없음"); continue; }
    const ps = band.samples.map((s) => s.price);
    console.log(`    밴드 표본 ${band.samples.length}건 · 중앙값 ${won(median(ps))}원 · ${won(Math.min(...ps))}~${won(Math.max(...ps))}원 · 배수 ${(median(ps) / item.price).toFixed(1)}x`);
    for (const s of band.samples) {
      console.log(`      ${s.similarity.toFixed(2)} | ${won(s.price).padStart(8)}원 | ${s.title.slice(0, 48)}`);
    }
  }
}
