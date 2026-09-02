// 규칙 정제 위에 LLM 을 얹으면 밴드가 더 좋아지나 — **한계 기여**를 잰다.
// 규칙(세트·이상치)은 이미 들어가 있으므로 여기서 재는 것은 LLM 이 추가로 하는 몫뿐이다.
import path from "node:path";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { classifyMarket, MIN_BAND_SAMPLES } = await import("../lib/productResolve.ts");
const { refineBand } = await import("../lib/matchAdjudicator.ts");
const { withCache, TTL } = await import("../lib/cache.ts");
const marketSearch = await import("../lib/marketSearch.ts");
const dome = await import("../lib/domeggook.ts");
const { llmChat } = await import("../lib/llm.ts");

const ask = async (system, user) => {
  const r = await llmChat(system, [{ role: "user", content: user }], { numPredict: 300, temperature: 0 });
  return r.text;
};
const won = (n) => Math.round(n).toLocaleString("ko-KR");
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

const shifts = [];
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
      .map((x) => ({ name: x.title, price: x.lowestPrice, source: r.data.source, link: x.link }));
    const { band } = classifyMarket(item.title, cands, item.price, keyword);
    if (!band) continue;

    const before = median(band.samples.map((s) => s.price));
    const ref = await refineBand(item.title, band.samples, MIN_BAND_SAMPLES, { ask });
    const after = median(ref.kept.map((s) => s.price));

    console.log(`\n  ▶ ${item.title.slice(0, 46)}  (매입 ${won(item.price)}원)`);
    if (ref.failure) { console.log(`    정제 못 함: ${ref.failure}`); continue; }
    const delta = before > 0 ? ((after - before) / before) * 100 : 0;
    shifts.push({ title: item.title, before, after, delta, removed: ref.removed.length, cost: item.price });
    console.log(`    중앙값 ${won(before)} → ${won(after)}원 (${delta >= 0 ? "+" : ""}${delta.toFixed(0)}%) · 배수 ${(before / item.price).toFixed(1)}x → ${(after / item.price).toFixed(1)}x`);
    for (const rm of ref.removed) console.log(`      − ${won(rm.item.price).padStart(8)}원 | ${rm.item.title.slice(0, 40)}  ← ${rm.why.slice(0, 30)}`);
    for (const k of ref.kept) console.log(`      ✓ ${won(k.price).padStart(8)}원 | ${k.title.slice(0, 44)}`);
  }
}

console.log(`\n${"=".repeat(78)}\n요약 — LLM 이 규칙 위에 추가로 한 몫`);
const moved = shifts.filter((s) => Math.abs(s.delta) >= 5);
console.log(`  정제된 밴드 ${shifts.length}건 · 뺀 항목 총 ${shifts.reduce((a, s) => a + s.removed, 0)}건`);
console.log(`  중앙값이 5% 이상 움직인 것 ${moved.length}건`);
if (shifts.length) {
  console.log(`  평균 변동 ${(shifts.reduce((a, s) => a + s.delta, 0) / shifts.length).toFixed(1)}%`);
  console.log(`  배수 중앙값 ${median(shifts.map((s) => s.before / s.cost)).toFixed(2)}x → ${median(shifts.map((s) => s.after / s.cost)).toFixed(2)}x`);
}
