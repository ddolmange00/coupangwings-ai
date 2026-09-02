// 네이버 공급자 배선 점검 — **키 없이 확인할 수 있는 데까지** 확인한다.
//   ① 공급자가 설정됐나 · ② 사다리에서 어떤 사유로 건너뛰나
//   ③ 키가 들어오면 별점·리뷰가 실제로 끝까지 흐르나(문서 페이로드로 모사)
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { parseSerpApiResponse, shopItemsForProduct } = await import("../lib/marketSearch.ts");
const { classifyMarket } = await import("../lib/productResolve.ts");
const { env } = await import("../lib/env.ts");

const e = env();
console.log("① 공급자 설정 상태");
console.log(`   BRIGHTDATA_API_KEY   ${e.BRIGHTDATA_API_KEY ? "있음" : "없음"}`);
console.log(`   BRIGHTDATA_SERP_ZONE ${e.BRIGHTDATA_SERP_ZONE ? "있음" : "없음"}`);
console.log(`   SERPAPI_API_KEY      ${e.SERPAPI_API_KEY ? "있음" : "없음"}`);

console.log("\n② 실제 사다리 (키워드 하나)");
const r = await shopItemsForProduct(process.argv[2] ?? "스텐 수저통", 20, undefined, process.argv[3] ?? "수저통");
if (r.ok) {
  const withRating = r.data.items.filter((x) => x.rating != null).length;
  const withReviews = r.data.items.filter((x) => x.reviewCount != null).length;
  console.log(`   출처 ${r.data.source} · ${r.data.items.length}건 · 별점 있는 것 ${withRating}건 · 리뷰 있는 것 ${withReviews}건`);
  for (const x of r.data.items.slice(0, 3)) {
    console.log(`     ${String(x.lowestPrice).padStart(8)}원 | ★${x.rating ?? "—"} 리뷰 ${x.reviewCount ?? "—"} | ${x.mallName || "판매처?"} | ${x.title.slice(0, 34)}`);
  }
} else {
  console.log(`   실패 — ${r.reason.slice(0, 400)}`);
}

console.log("\n③ 키가 들어왔을 때 별점이 끝까지 흐르나 (1차 문서 페이로드로 모사)");
const items = parseSerpApiResponse({
  shopping_results: [
    { title: "스텐 수저통 물빠짐 3구", price: 12_900, shipping: 3_000, rating: 4.7, reviews: 1_204, stores: "생활공작소" },
    { title: "스텐 수저통 걸이형 타공", price: 9_800, free_shipping: true, rating: 4.9, reviews: 88, stores: "리빙마켓" },
    { title: "스텐 수저통 2구 세트", price: 15_400, rating: 3.1, reviews: 640, stores: "저가몰" },
    { title: "수저통 대형", price: 11_000, stores: "무명몰" },
  ],
});
const rows = items.map((x) => ({
  name: x.title, price: x.lowestPrice, source: "serpapi_naver", link: x.link,
  rating: x.rating ?? null, reviewCount: x.reviewCount ?? null,
}));
const { band } = classifyMarket("스텐 수저통 3구수저통 물받이대", rows, 5_000, "수저통");
console.log(`   파서 → ${items.length}건 (별점 ${items.filter((x) => x.rating != null).length}건 · 판매처 ${items.filter((x) => x.mallName).length}건)`);
if (band) {
  console.log(`   밴드 표본 ${band.samples.length}건 · 중앙값 ${band.median.toLocaleString("ko-KR")}원`);
  for (const s of band.samples) console.log(`     ★${s.rating ?? "—"} 리뷰 ${s.reviewCount ?? "—"} | ${s.price.toLocaleString("ko-KR")}원 | ${s.title.slice(0, 30)}`);
} else {
  console.log("   밴드 없음");
}
