import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  classifyShopChannel,
  compareSheets,
  filterPriceBand,
  storedToCompareItem,
  summarizePlatforms,
  toCompareItem,
  toSpreadsheetXml,
} from "../lib/priceCompare.ts";
import { collectMarketStage } from "../lib/sourcingPipeline.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";

test("스마트스토어·쿠팡 링크를 채널로 나눈다", () => {
  assert.equal(
    classifyShopChannel({
      mallName: "판매자A",
      link: "https://smartstore.naver.com/shop/products/1",
    }),
    "smartstore",
  );
  assert.equal(classifyShopChannel({ mallName: "네이버 스마트스토어", link: "" }), "smartstore");
  assert.equal(classifyShopChannel({ mallName: "쿠팡", link: "https://www.coupang.com/vp/1" }), "coupang");
  assert.equal(classifyShopChannel({ mallName: "공식몰", link: "https://brand.example.com/p/1" }), "other");
});

test("플랫폼 요약은 최저·최고·평균·중위를 낸다", () => {
  const summary = summarizePlatforms([
    { platform: "naver", title: "A", price: 10_000, mallName: "몰", link: "", productId: "1" },
    { platform: "naver", title: "B", price: 20_000, mallName: "몰", link: "", productId: "2" },
    { platform: "smartstore", title: "C", price: 12_000, mallName: "스마트스토어", link: "", productId: "3" },
  ]);
  assert.deepEqual(
    summary.map((row) => ({ platform: row.platform, count: row.count, min: row.min, median: row.median })),
    [
      { platform: "naver", count: 2, min: 10_000, median: 15_000 },
      { platform: "smartstore", count: 1, min: 12_000, median: 12_000 },
    ],
  );
});

test("가격대 필터는 5천~10만 구간만 남긴다", () => {
  const rows = filterPriceBand([
    { platform: "naver", title: "저가", price: 4_000, mallName: "", link: "", productId: "1" },
    { platform: "naver", title: "적정", price: 9_000, mallName: "", link: "", productId: "2" },
    { platform: "naver", title: "고가", price: 120_000, mallName: "", link: "", productId: "3" },
  ]);
  assert.deepEqual(rows.map((row) => row.title), ["적정"]);
});

test("저장분 채널이 비어 있으면 링크에서 다시 분류한다", () => {
  const item = storedToCompareItem({
    name: "무선이어폰",
    price: 19_900,
    mall_name: "가게",
    link: "https://smartstore.naver.com/a/products/1",
    product_id: "1",
    channel: "",
  });
  assert.equal(item?.platform, "smartstore");
  assert.equal(toCompareItem({
    title: "무선이어폰",
    lowestPrice: 19_900,
    mallName: "가게",
    link: "https://smartstore.naver.com/a/products/1",
    image: "",
    productId: "1",
  })?.platform, "smartstore");
});

test("엑셀 XML에 요약 시트와 숫자가 들어간다", () => {
  const items = [
    { platform: "naver" as const, title: "상품A", price: 10_000, mallName: "몰", link: "https://a", productId: "1" },
    { platform: "smartstore" as const, title: "상품B", price: 12_000, mallName: "스토어", link: "https://b", productId: "2" },
  ];
  const xml = toSpreadsheetXml(compareSheets({
    keyword: "무선이어폰",
    summaries: summarizePlatforms(items),
    items,
  }));
  assert.match(xml, /ss:Name="요약"/);
  assert.match(xml, /네이버쇼핑/);
  assert.match(xml, /스마트스토어/);
  assert.match(xml, /ss:Type="Number">10000/);
});

test("시장가 수집은 mall·channel을 남기고 스마트스토어 구간 시세를 따로 쓴다", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE watchlist (
      keyword TEXT PRIMARY KEY,
      added_date TEXT, reason TEXT, seed TEXT,
      base_qc INTEGER, base_depth REAL,
      active INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'candidate'
    );
    CREATE TABLE collect_run (
      run_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tier TEXT, snapshot_date TEXT, seeds_total INTEGER DEFAULT 0,
      seeds_ok INTEGER DEFAULT 0, seeds_failed INTEGER DEFAULT 0,
      rows_written INTEGER DEFAULT 0, started_at TEXT, finished_at TEXT, error_text TEXT
    );
    CREATE TABLE collect_error (run_id INTEGER, target TEXT, reason TEXT, at TEXT);
  `);
  ensureSourcingSchema(db);
  db.prepare(
    `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
     VALUES('무선이어폰','2026-08-13','t','seed',10000,6,1,'confirmed')`,
  ).run();
  const result = await collectMarketStage(db, "2026-08-13", {
    searchSupply: async () => ({ ok: false, status: null, reason: "unused" }),
    shopItems: async () => ({
      ok: true,
      data: {
        total: 4,
        platformTotal: null,
        source: "serpapi_naver",
        attempts: [],
        items: [
          { title: "공식", link: "https://brand.example.com/1", image: "", lowestPrice: 20_000, mallName: "공식몰", productId: "1" },
          { title: "스토어1", link: "https://smartstore.naver.com/a/1", image: "", lowestPrice: 15_000, mallName: "가게", productId: "2" },
          { title: "스토어2", link: "https://smartstore.naver.com/b/1", image: "", lowestPrice: 16_000, mallName: "가게", productId: "3" },
          { title: "스토어3", link: "https://smartstore.naver.com/c/1", image: "", lowestPrice: 17_000, mallName: "가게", productId: "4" },
        ],
      },
    }),
    delay: async () => undefined,
    now: () => new Date("2026-08-13T00:00:00Z"),
  });
  assert.equal(result.failed, 0);
  const channels = db.prepare("SELECT channel, COUNT(*) n FROM market_item GROUP BY channel").all() as {
    channel: string;
    n: number;
  }[];
  assert.deepEqual(
    new Map(channels.map((row) => [row.channel, row.n])),
    new Map([["naver", 1], ["smartstore", 3]]),
  );
  const sources = db.prepare("SELECT source FROM market_price ORDER BY source").all() as { source: string }[];
  assert.deepEqual(sources.map((row) => row.source), ["serpapi_naver", "smartstore"]);
  const mall = db.prepare("SELECT mall_name FROM market_item WHERE name='공식'").get() as { mall_name: string };
  assert.equal(mall.mall_name, "공식몰");
  db.close();
});
