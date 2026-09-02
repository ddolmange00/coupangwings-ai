// 짝의 신뢰도별로 "시장가 ÷ 매입가" 배수가 어떻게 다른지 실측한다.
// 같은 상품이면 배수가 유통 구조 안에 있어야 하고, 다른 상품이면 아무 값이나 나온다.
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { shopItemsForProduct } = await import("../lib/marketSearch.ts");
const { matchSignal } = await import("../lib/productMatch.ts");
const dome = await import("../lib/domeggook.ts");

const keywords = process.argv.slice(2);
const rows = [];
for (const keyword of keywords) {
  const supply = await dome.searchSupply(keyword, "supply", 12);
  if (!supply.ok) { console.log(keyword, supply.reason); continue; }
  for (const item of supply.data.items.slice(0, 5)) {
    if (!item.price) continue;
    const live = await shopItemsForProduct(item.title, 20, undefined, keyword);
    if (!live.ok) continue;
    const corpus = live.data.items.map((x) => x.title);
    for (const x of live.data.items) {
      const m = matchSignal(item.title, x.title, keyword, corpus);
      if (!m.confidence || !x.lowestPrice) continue;
      rows.push({ keyword, conf: m.confidence, sim: m.similarity, brand: m.brandHit,
        cost: item.price, price: x.lowestPrice, ratio: x.lowestPrice / item.price,
        a: item.title.slice(0, 28), b: x.title.slice(0, 28) });
    }
  }
}
const stat = (list) => {
  if (!list.length) return "표본 없음";
  const r = list.map((x) => x.ratio).sort((a, b) => a - b);
  const q = (p) => r[Math.floor(r.length * p)] ?? r[r.length - 1];
  return `n=${r.length} 중앙 ${q(.5).toFixed(2)}배 · p10 ${q(.1).toFixed(2)} · p90 ${q(.9).toFixed(2)} · 최대 ${r[r.length-1].toFixed(2)}`;
};
console.log("\n동일확인(same) :", stat(rows.filter((x) => x.conf === "same")));
console.log("동종(comparable):", stat(rows.filter((x) => x.conf === "comparable")));
console.log("\n배수 5 이상인 짝 (같은 상품일 리 없는 것):");
for (const x of rows.filter((x) => x.ratio >= 5).slice(0, 10)) {
  console.log(`  ${x.ratio.toFixed(1)}배 [${x.conf}/${x.sim.toFixed(2)}] ${x.cost.toLocaleString()} → ${x.price.toLocaleString()}`);
  console.log(`        도매: ${x.a}\n        시장: ${x.b}`);
}
