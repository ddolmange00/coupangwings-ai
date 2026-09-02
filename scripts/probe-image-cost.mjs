// 자동화 배치에 이미지 대조를 넣으면 얼마나 드는지 실측한다.
// 사진 대조 자체(fetch+해시)와, 그걸 얻으려고 추가로 부르는 다나와 상품페이지를 나눠 잰다.
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { hashImageUrl, compareProductImages } = await import("../lib/imageMatch.ts");
const { productOffers } = await import("../lib/marketSearch.ts");
const dome = await import("../lib/domeggook.ts");

const keyword = process.argv[2] ?? "칼꽂이";
const n = Number(process.argv[3] ?? 5);

const supply = await dome.searchSupply(keyword, "supply", n);
if (!supply.ok) throw new Error(supply.reason);

// 1) 해시만 — 캐시를 끄고 순수 비용을 본다(fetch + 디코드).
console.log("① 이미지 해시 순수 비용 (캐시 끔)");
let hashMs = 0, hashed = 0, failed = 0;
for (const item of supply.data.items.slice(0, n)) {
  if (!item.thumb) continue;
  const t = Date.now();
  const r = await hashImageUrl(item.thumb, fetch, null);
  hashMs += Date.now() - t;
  if (r.ok) hashed += 1; else failed += 1;
}
console.log(`   ${hashed}장 성공 · ${failed}장 실패 · 합 ${(hashMs / 1000).toFixed(1)}초 · 장당 ${(hashMs / Math.max(hashed + failed, 1) / 1000).toFixed(2)}초`);

// 2) 캐시 켜고 재실행 — 두 번째부터의 비용
const t2 = Date.now();
for (const item of supply.data.items.slice(0, n)) {
  if (item.thumb) await hashImageUrl(item.thumb);
}
console.log(`② 같은 사진 재해시(캐시 켬) — 합 ${((Date.now() - t2) / 1000).toFixed(2)}초`);

// 3) 시장 사진을 얻는 비용 = 다나와 상품페이지 1회(요청 간격 10초 포함)
console.log("③ 시장 사진 확보 비용 (다나와 상품페이지, robots 간격 포함)");
const t3 = Date.now();
const off = await productOffers("30983516");
console.log(`   판매처+사진 1건 ${((Date.now() - t3) / 1000).toFixed(1)}초 · 사진 ${off.ok && off.data.image ? "확보" : "없음"}`);

console.log("\n[배치 환산] 상품 1건당 추가 비용 =");
console.log(`   도매 사진 해시 ${(hashMs / Math.max(hashed + failed, 1) / 1000).toFixed(2)}초`);
console.log(`   + 시장 사진(다나와 상품페이지) 약 10초 — robots crawl-delay 가 지배한다`);
console.log(`   ⇒ 이미 판매처 목록을 부르는 경로라면 사진은 그 요청에 얹혀 추가 10초,`);
console.log(`      판매처 목록을 안 부르는 배치라면 상품당 10초가 통째로 는다.`);
