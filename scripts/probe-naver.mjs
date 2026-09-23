// 네이버 공급자 실호출 ↔ 문서 대조.
//
// 🔴 이 프로브의 목적은 "붙었나"가 아니라 **"문서가 약속한 것이 실제로 오나"**다.
//    파서는 1차 문서(serpapi.com/naver-shopping-results)와 기존 크롤러
//    (rust/crawler/src/naver.rs:91, 옛 Python naver_shop.py:74)로 필드명을 맞춰 뒀지만, 실호출은 아직 못 했다.
//    여기서 어긋나면 아래 배선이 전부 헛돈다.
//
// 사용: node --experimental-strip-types scripts/probe-naver.mjs [상품제목] [키워드]
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { shopItemsForProduct, BrightDataPilotBudget } = await import("../lib/marketSearch.ts");
const { marketSourceLabel } = await import("../lib/marketSources.ts");
const { classifyMarket } = await import("../lib/productResolve.ts");
const { env } = await import("../lib/env.ts");

const title = process.argv[2] ?? "스텐 수저통 3구수저통 벽걸이겸용 물받이대";
const keyword = process.argv[3] ?? "수저통";
const e = env();

console.log("① 공급자 설정");
const bright = Boolean(e.BRIGHTDATA_API_KEY && e.BRIGHTDATA_SERP_ZONE);
console.log(`   Bright Data  ${bright ? "설정됨" : "미설정 (API_KEY / SERP_ZONE 둘 다 필요)"}`);
// 무료 한도(월 5,000 크레딧)를 얼마나 썼나. peek 은 소모하지 않는다.
const budget = new BrightDataPilotBudget().peek();
console.log(`                이번 달 ${budget.used.toLocaleString("ko-KR")}/${budget.limit.toLocaleString("ko-KR")}건 사용 · ${budget.remaining.toLocaleString("ko-KR")}건 남음`);
console.log(`                (무료 한도와 같은 상한이라 넘으면 코드가 먼저 멈춥니다 — 청구되지 않습니다)`);
console.log(`   SerpApi      ${e.SERPAPI_API_KEY ? "설정됨" : "미설정"}`);
if (!bright && !e.SERPAPI_API_KEY) {
  console.log("   → 네이버 공급자가 없어 사다리가 다나와로 내려갑니다. 별점·리뷰는 안 옵니다.");
}

console.log(`\n② 실호출 — "${title}" (앵커 ${keyword})`);
const started = Date.now();
const r = await shopItemsForProduct(title, 20, undefined, keyword);
const took = ((Date.now() - started) / 1000).toFixed(1);

if (!r.ok) {
  console.log(`   실패 (${took}초)`);
  for (const line of r.reason.split(" | ")) console.log(`     ${line.slice(0, 150)}`);
  process.exit(0);
}

const items = r.data.items;
console.log(`   출처 ${marketSourceLabel(r.data.source)} · ${items.length}건 · ${took}초`);

// 🔴 **성공했어도 사다리 전 칸을 보여준다.** 상위 공급자가 조용히 실패하고 다나와로 내려가면
//    "출처 다나와"만 보이고 왜 내려갔는지가 안 보인다 — 그게 거짓 정상이다(실측 2026-09-03:
//    Bright Data 를 "설정됨"으로 띄워 놓고 결과는 다나와였는데 사유가 어디에도 없었다).
console.log("   사다리:");
for (const a of r.data.attempts) {
  const mark = { success: "✅", failed: "🔴", skipped: "—" }[a.outcome] ?? "?";
  const detail = [a.status ? `HTTP ${a.status}` : null, a.reason].filter(Boolean).join(" · ");
  console.log(`     ${mark} ${marketSourceLabel(a.source).padEnd(16)} ${a.outcome}${detail ? ` — ${detail.slice(0, 200)}` : ""}`);
}

console.log("\n③ 필드 대조 — 문서가 약속한 것이 실제로 오나");
/** 문서 근거를 함께 적는다. 안 오면 어디를 다시 봐야 하는지가 바로 나온다. */
const FIELDS = [
  { key: "title", label: "상품명", doc: "productName / title", need: true },
  { key: "lowestPrice", label: "가격", doc: "discountedSalePrice / price / coupon_price", need: true },
  { key: "link", label: "링크", doc: "productClickUrl.pcUrl / link", need: true },
  { key: "mallName", label: "판매처", doc: "mallName / stores", need: false },
  { key: "rating", label: "별점", doc: "score(네이버) / rating(SerpApi)", need: false },
  { key: "reviewCount", label: "리뷰수", doc: "reviewCount / reviews", need: false },
  { key: "shippingFee", label: "배송비", doc: "deliveryFee / shipping / free_shipping", need: false },
  { key: "productId", label: "상품ID", doc: "nvMid / link 의 nv_mid", need: false },
];
const has = (v) => v != null && v !== "" && !(typeof v === "number" && v === 0 && true);
for (const f of FIELDS) {
  const n = items.filter((x) => {
    const v = x[f.key];
    return v != null && v !== "";
  }).length;
  const pct = items.length ? Math.round((n / items.length) * 100) : 0;
  const mark = n === 0 ? (f.need ? "🔴" : "—") : pct === 100 ? "✅" : "△";
  console.log(`   ${mark} ${f.label.padEnd(5)} ${String(n).padStart(3)}/${items.length} (${String(pct).padStart(3)}%)  ${f.doc}`);
}

const rated = items.filter((x) => x.rating != null);
if (rated.length) {
  const avg = rated.reduce((a, x) => a + x.rating, 0) / rated.length;
  const out = rated.filter((x) => x.rating < 0 || x.rating > 5);
  console.log(`\n   별점 평균 ${avg.toFixed(2)} · 5점 척도 밖 ${out.length}건${out.length ? " 🔴 척도가 다릅니다" : ""}`);
}

console.log("\n④ 표본 3건 (원문 그대로)");
for (const x of items.slice(0, 3)) {
  console.log(`   ${String(x.lowestPrice).padStart(8)}원 | ★${x.rating ?? "—"} 리뷰 ${x.reviewCount ?? "—"} | 배송 ${x.shippingFee ?? "—"} | ${(x.mallName || "판매처?").padEnd(10)} | ${x.title.slice(0, 32)}`);
}

console.log("\n⑤ 판정기까지 흐르나");
const rows = items
  .filter((x) => x.lowestPrice > 0)
  .map((x) => ({
    name: x.title, price: x.lowestPrice, source: r.data.source, link: x.link,
    productId: x.productId ?? null, rating: x.rating ?? null, reviewCount: x.reviewCount ?? null,
  }));
const { confirmed, band } = classifyMarket(title, rows, 0, keyword);
console.log(`   확정 짝 ${confirmed ? `있음 — ${confirmed.row.name.slice(0, 30)} (유사도 ${confirmed.similarity.toFixed(2)})` : "없음"}`);
if (band) {
  const withRating = band.samples.filter((s) => s.rating != null).length;
  console.log(`   밴드 ${band.samples.length}건 · 중앙값 ${band.median.toLocaleString("ko-KR")}원 · 별점 붙은 표본 ${withRating}건`);
  for (const s of band.samples.slice(0, 5)) {
    console.log(`     ★${String(s.rating ?? "—").padEnd(4)} 리뷰 ${String(s.reviewCount ?? "—").padStart(6)} | ${s.price.toLocaleString("ko-KR").padStart(9)}원 | ${s.title.slice(0, 30)}`);
  }
} else {
  console.log("   밴드 없음");
}
