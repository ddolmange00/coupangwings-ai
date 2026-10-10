/** 운영 DB 쓰기·외부 요청 없이 저장 가격 근거를 재검사한다. 전체 DB/원문 복사 없음. */
import { DatabaseSync } from "node:sqlite";
import { statSync, writeFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { matchSignal, packSpec, specConflict } from "../lib/productMatch.ts";
import { priceBand, type MarketRow } from "../lib/productResolve.ts";
import { offerTerms } from "../lib/marketOffer.ts";

const dbPath = process.argv[2];
if (!dbPath) throw new Error("Usage: node --experimental-strip-types scripts/audit-product-evidence.ts <database> [report.json]");
const db = new DatabaseSync(resolve(dbPath), { readOnly: true });
try {
  const counts = Object.fromEntries(["keyword_daily", "market_item", "market_price", "product_match", "product_draft", "keyword_score", "collect_run", "ops_order_line", "ops_return_line", "ops_revenue_line"]
    .map((table) => [table, (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]));
  const query = (sql: string) => db.prepare(sql).all();
  const matches = query("SELECT * FROM product_match ORDER BY matched_date DESC, id DESC") as unknown as {
    id: number; matched_date: string; keyword: string; dome_no: string; dome_name: string;
    dome_price: number; deli_fee: number | null; deli_who: string | null;
    market_name: string | null; market_price: number | null; verdict: string; margin_rate: number | null;
  }[];
  const currentSignals = matches.filter((r) => r.market_name && (r.market_price ?? 0) > 0)
    .map((r) => ({ old: r.verdict, current: matchSignal(r.dome_name, r.market_name!, r.keyword).confidence ?? "none" }));
  const transitions: Record<string, number> = {};
  for (const row of currentSignals) {
    const key = `${row.old} -> ${row.current}`;
    transitions[key] = (transitions[key] ?? 0) + 1;
  }
  const sampleQuery = db.prepare(`SELECT source, name, price, link, product_id AS productId,
    review_count AS reviewCount, shipping_fee AS shippingFee, mall_name AS mallName
    FROM market_item WHERE keyword=? AND snapshot_date=?`);
  const examples = [1407, 587, 738].map((id) => {
    const r = matches.find((row) => row.id === id);
    if (!r || !r.market_name) return null;
    const sample = sampleQuery.all(r.keyword, r.matched_date) as unknown as MarketRow[];
    const band = priceBand(r.dome_name, sample, r.dome_price, r.keyword);
    return {
      ...r,
      // matched row가 남긴 원문 제목만 재검증. 당시 전체 직접검색 corpus/공급 API 응답 재현은 아니다.
      currentSignal: matchSignal(r.dome_name, r.market_name, r.keyword),
      sourceQuantity: packSpec(r.dome_name), marketQuantity: packSpec(r.market_name),
      specificationConflict: specConflict(r.dome_name, r.market_name),
      keywordMarketRows: sample.length,
      recalculatedKeywordBand: band ? { n: band.sampleN, median: band.median, shipped: band.shipped, excluded: band.excluded } : null,
    };
  });
  const offerConditions: Record<string, number> = {};
  for (const row of db.prepare("SELECT source,name FROM market_item").iterate() as Iterable<{ source: string; name: string }>) {
    const terms = offerTerms(row.name);
    const condition = terms.price ?? terms.condition;
    if (!condition) continue;
    const key = `${row.source}:${condition}`;
    offerConditions[key] = (offerConditions[key] ?? 0) + 1;
  }
  const report = {
    checkedAt: new Date().toISOString(), mode: "read-only", databaseBytes: statSync(dbPath).size,
    counts,
    matchDates: query("SELECT MIN(matched_date) AS first, MAX(matched_date) AS last FROM product_match"),
    matchIntegrity: query(`SELECT COUNT(*) AS n, SUM(verdict='matched') AS matched, SUM(cost_source='detail') AS detailCost,
      SUM(market_review_count IS NOT NULL) AS reviewKnown, SUM(market_shipping_fee IS NOT NULL) AS shippingKnown,
      SUM(predicted_price>0) AS predicted, SUM(margin_rate>0.5) AS over50pct, SUM(margin_rate < -1) AS belowMinus100pct FROM product_match`),
    savedSamples: query(`SELECT COUNT(*) AS n, SUM(json_array_length(predicted_samples)<predicted_n) AS truncated,
      SUM(json_array_length(predicted_samples)>=predicted_n) AS complete
      FROM product_match WHERE predicted_n>0 AND json_valid(predicted_samples)`),
    marketCoverage: query(`SELECT source, COUNT(*) AS n, MIN(snapshot_date) AS first, MAX(snapshot_date) AS last,
      SUM(price<=0) AS invalidPrice, SUM(shipping_fee IS NOT NULL) AS shippingKnown,
      SUM(review_count IS NOT NULL) AS reviewKnown, SUM(product_id<>'') AS productIdKnown FROM market_item GROUP BY source`),
    draftStates: query("SELECT status, COUNT(*) AS n FROM product_draft GROUP BY status"),
    transitions, examples, offerConditions,
    limits: ["저장된 후보 1건의 현재 규칙 검사이며 당시 전체 검색 응답 재실행이 아니다", "키워드 표본 band는 동일 날짜만 사용했다", "정답 라벨·주문 실적이 없으므로 정확도/수익 개선율을 뜻하지 않는다", "운영 저장행은 변경하지 않았다"],
  };
  const output = `${JSON.stringify(report, null, 2)}\n`;
  if (process.argv[3]) {
    const reportPath = resolve(process.argv[3]);
    if (extname(reportPath).toLowerCase() !== ".json" || reportPath.toLowerCase() === resolve(dbPath).toLowerCase()) throw new Error("별도의 .json 보고서 경로를 지정하십시오");
    writeFileSync(reportPath, output, "utf8");
    console.log(JSON.stringify({ report: process.argv[3], counts, transitions }));
  } else console.log(output);
} finally { db.close(); }
