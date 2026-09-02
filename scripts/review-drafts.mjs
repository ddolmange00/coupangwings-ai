// 초안 검수 — 대표님 구상(2026-09-03)의 실행부.
//   "이 상세페이지를 데이터베이스에 저장해서 클로드 자동화 시켜서 매일 몇시 어느 데이터베이스
//    확인해서 실제 타당한지 보고 상세페이지 개선해줘"
//
// 🔴 **다시 조회해서 대조한다.** 초안 문장만 읽고 다듬는 것은 윤문이지 검수가 아니다.
// 🔴 **가격을 자동으로 덮지 않는다.** 제안을 review_notes 에 적고 상태만 옮긴다 —
//    사람이 승인한 초안을 자동으로 바꾸면 승인이 무의미해진다.
//
// 사용: node --experimental-strip-types scripts/review-drafts.mjs [--limit 20] [--apply]
//   --apply 를 주면 blocker 가 있는 초안을 dropped 로 내린다. 안 주면 기록만 한다.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { listDrafts, recordReview } = await import("../lib/productDraft.ts");
const { reviewDraft, reviewNote } = await import("../lib/draftReview.ts");
const { doubtBand } = await import("../lib/matchAdjudicator.ts");
const { classifyMarket, readMarketItems } = await import("../lib/productResolve.ts");
const { withCache, TTL } = await import("../lib/cache.ts");
const marketSearch = await import("../lib/marketSearch.ts");
const dome = await import("../lib/domeggook.ts");
const { llmChat } = await import("../lib/llm.ts");

const args = process.argv.slice(2);
const limit = Number(args[args.indexOf("--limit") + 1]) || 20;
const apply = args.includes("--apply");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"));
const drafts = listDrafts(db, "draft", limit);
console.log(`검수 대상 ${drafts.length}건${apply ? " (--apply: 상태를 실제로 옮깁니다)" : " (기록만 — 옮기려면 --apply)"}`);

/** LLM 이 없으면 밴드 검사만 건너뛴다 — 검수 전체가 죽지 않는다. */
let llmOk = true;
const ask = async (system, user) => {
  const r = await llmChat(system, [{ role: "user", content: user }], { numPredict: 120, temperature: 0 });
  return r.text;
};

const deps = {
  fetchSupply: async (no, source) => {
    const market = source === "도매매" ? "supply" : "dome";
    const r = await dome.supplyDetail(no, market);
    // 🔴 조회 실패를 품절로 읽지 않는다. 던지면 검수는 "못 봤다"로 남긴다 —
    //    타임아웃 한 번에 멀쩡한 초안이 dropped 되면 안 된다.
    if (!r.ok) throw new Error(r.reason);
    const price = market === "supply" ? r.data.priceSupply : r.data.priceDome;
    return {
      // 재고가 실제 판정 근거다. 사유 문자열을 정규식으로 맞히지 않는다.
      alive: r.data.inventory > 0,
      price: price > 0 ? price : null,
      shipFee: r.data.shippingFee ?? null,
      shipBearer: r.data.shippingBearer ?? null,
    };
  },

  fetchMarket: async (title, keyword) => {
    // 🔴 초안을 만들 때와 **같은 경로·같은 규칙**으로 다시 낸다. 다른 잣대로 재면 대조가 아니다.
    //    ① 상품 제목으로 직접 검색 → ② 실패하면 키워드 표본 풀(초안이 fallback 으로 쓰는 자리).
    //    실측(2026-09-03): "[홈앤비전]걸이형 타공 스텐 사각 수저통"은 ①이 사다리 6칸 전부 0건이라
    //    검수가 "시세를 못 찾았다"고 했는데, 초안은 ②로 값을 내고 있었다 —
    //    같은 상품을 두고 생산자와 검수가 서로 다른 말을 하던 자리다.
    const { value: r } = await withCache("market-search", `${keyword}\n${title}`, TTL.marketSearch, () =>
      marketSearch.shopItemsForProduct(title, 20, undefined, keyword),
    );
    if (r.ok) {
      const cands = r.data.items
        .filter((x) => x.lowestPrice > 0)
        .map((x) => ({ name: x.title, price: x.lowestPrice, source: r.data.source, link: x.link }));
      const { confirmed, band } = classifyMarket(title, cands, 0, keyword);
      if (confirmed) return { median: confirmed.row.price, sampleN: 1 };
      if (band) return { median: band.median, sampleN: band.samples.length };
    }
    const pool = readMarketItems(db, keyword);
    if (pool.length < 3) return null;
    const prices = pool.map((x) => x.price).sort((a, b) => a - b);
    // 🔴 저장된 표본이라 **지금 값이 아니다.** 언제 것인지 함께 넘겨 검수가 그렇게 말하게 한다.
    const asOf = db
      .prepare("SELECT MAX(snapshot_date) d FROM market_item WHERE keyword=?")
      .get(keyword)?.d;
    return { median: prices[Math.floor(prices.length / 2)], sampleN: prices.length, asOf: asOf || undefined };
  },

  doubtBand: async (title, samples) => {
    if (!llmOk) return { suspect: [], failures: ["LLM 을 쓸 수 없어 건너뜁니다"] };
    try {
      const d = await doubtBand(title, samples, { ask });
      return { suspect: d.suspect, failures: d.failures };
    } catch (error) {
      llmOk = false;
      return { suspect: [], failures: [`LLM 실패로 이후 건도 건너뜁니다 — ${error.message}`] };
    }
  },
};

const tally = { ok: 0, fix: 0, drop: 0 };
for (const d of drafts) {
  const review = await reviewDraft(d, deps);
  tally[review.verdict]++;
  const note = reviewNote(review);
  const mark = { ok: "○", fix: "△", drop: "✕" }[review.verdict];
  console.log(`\n${mark} ${d.title.slice(0, 44)}`);
  console.log(`   매입 ${d.supplySource} ${d.supplyCost.toLocaleString("ko-KR")}원 · 판매 ${d.price.mid.toLocaleString("ko-KR")}원 · 근거 ${d.priceBasis}`);
  for (const line of note.split("\n")) console.log(`   ${line}`);

  if (apply) {
    // 🔴 blocker 만 내린다. fix 는 사람이 볼 차례라 ai_reviewed 로 올린다.
    recordReview(db, d.id, review.verdict === "drop" ? "dropped" : "ai_reviewed", note);
  }
}

console.log(`\n${"─".repeat(60)}`);
console.log(`그대로 ${tally.ok} · 고칠 것 있음 ${tally.fix} · 접어야 함 ${tally.drop}`);
if (!apply && drafts.length) console.log("상태를 실제로 옮기려면 --apply 를 붙이십시오.");
db.close();
