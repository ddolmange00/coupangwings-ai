import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import {
  buildFieldDictionary,
  collectCategoryRanks,
  rankTargets,
  runFieldDictionaryBatch,
  syncCategoryTree,
  type DiscoveryDeps,
} from "../lib/categoryDiscovery.ts";
import type { DatalabCategoryNode } from "../lib/datalabCategories.ts";

const AT = new Date("2026-09-02T00:00:00.000Z");
const DATE = "2026-09-02";

/** 대분류 1 → 중분류 2 → 소분류 2 인 작은 트리. 대분류는 랭킹을 제공하지 않는다. */
const TREE: Record<string, DatalabCategoryNode> = {
  "500": node("500", "-1", "생활/건강", "생활/건강", 1, false, false, [
    summary("510", "공구", "생활/건강 > 공구", 2, false, true),
    summary("520", "반려", "생활/건강 > 반려", 2, false, true),
  ]),
  "510": node("510", "500", "공구", "생활/건강 > 공구", 2, false, true, [
    summary("511", "전동공구", "생활/건강 > 공구 > 전동공구", 3, true, true),
  ]),
  "520": node("520", "500", "반려", "생활/건강 > 반려", 2, false, true, [
    summary("521", "강아지 사료", "생활/건강 > 반려 > 강아지 사료", 3, true, true),
  ]),
  "511": node("511", "510", "전동공구", "생활/건강 > 공구 > 전동공구", 3, true, true, []),
  "521": node("521", "520", "강아지 사료", "생활/건강 > 반려 > 강아지 사료", 3, true, true, []),
};

function summary(cid: string, name: string, fullPath: string, level: number, leaf: boolean, rank: boolean) {
  return { cid, pid: "", name, fullPath, level, leaf, rankAvailable: rank };
}
function node(
  cid: string, pid: string, name: string, fullPath: string, level: number,
  leaf: boolean, rankAvailable: boolean, children: ReturnType<typeof summary>[],
): DatalabCategoryNode {
  return { cid, pid, name, fullPath, level, leaf, rankAvailable, parents: [], children };
}

const RANKS: Record<string, string[]> = {
  "511": ["전동드릴", "전동드라이버", "송풍기", "디월트임팩드릴"],
  "521": ["강아지사료", "로얄캐닌", "파미나사료", "전동드릴"], // 마지막은 분야 중복 검증용
  "510": ["예초기", "멀티탭"],
  "520": ["강아지사료"],
};

function deps(calls: string[] = []): DiscoveryDeps {
  return {
    now: () => AT,
    categoryNode: async (cid) => {
      calls.push(`node:${cid}`);
      const found = TREE[cid];
      return found ? { ok: true, data: found } : { ok: false, reason: `모르는 분야 ${cid}` };
    },
    categoryRanks: async (cid) => {
      calls.push(`ranks:${cid}`);
      const rows = RANKS[cid];
      if (!rows) return { ok: false, reason: "인기검색어를 제공하지 않습니다" };
      return {
        ok: true,
        data: { category: TREE[cid]?.fullPath ?? cid, date: DATE, rows: rows.map((keyword, i) => ({ rank: i + 1, keyword })) },
      };
    },
  };
}

function fresh(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  return db;
}

/** categoryRanks 는 실제로는 스스로 datalab_rank 에 쓴다. 테스트에서는 그 부분만 대신 넣는다. */
function seedRanks(db: DatabaseSync, cid: string) {
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)",
  );
  RANKS[cid].forEach((keyword, i) => stmt.run(DATE, cid, TREE[cid]?.fullPath ?? cid, i + 1, keyword));
}

test("분야 트리를 폭 우선으로 내려가며 적재한다", async () => {
  const db = fresh();
  const calls: string[] = [];
  const result = await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps(calls));

  assert.ok(result.visited >= 3, `대분류·중분류를 모두 조회해야 한다 — 실제 ${result.visited}`);
  const stored = db.prepare("SELECT cid, level, rank_available FROM category_node ORDER BY cid").all() as {
    cid: string; level: number; rank_available: number;
  }[];
  assert.deepEqual(stored.map((r) => r.cid), ["500", "510", "511", "520", "521"]);
  // 대분류는 랭킹을 제공하지 않는다 — 그 사실이 보존돼야 수집 대상에서 빠진다.
  assert.equal(stored.find((r) => r.cid === "500")!.rank_available, 0);
  assert.equal(stored.find((r) => r.cid === "511")!.rank_available, 1);
  db.close();
});

test("최근에 갱신된 분야는 다시 호출하지 않고 저장된 트리로 이어 간다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());

  const calls: string[] = [];
  const again = await syncCategoryTree(db, { roots: ["500"], maxLevel: 3, freshHours: 24 }, undefined, deps(calls));
  assert.equal(again.visited, 0, "하루 안에 다시 돌면 네트워크를 타지 않는다");
  assert.equal(calls.length, 0);

  // 신선도 창을 0으로 두면 전부 다시 본다.
  const refresh: string[] = [];
  const forced = await syncCategoryTree(db, { roots: ["500"], maxLevel: 3, freshHours: 0 }, undefined, deps(refresh));
  assert.ok(forced.visited > 0, "만료되면 다시 조회한다");
  db.close();
});

test("한 번의 실행량은 maxNodes 로 묶이고 남은 분야는 사유로 알린다", async () => {
  const db = fresh();
  const result = await syncCategoryTree(db, { roots: ["500"], maxLevel: 3, maxNodes: 2 }, undefined, deps());
  assert.equal(result.visited, 2);
  assert.match(result.note, /남은 분야/);
  db.close();
});

test("랭킹 대상은 말단부터 고르고 랭킹 미제공 분야는 제외한다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());

  const targets = rankTargets(db, { snapshotDate: DATE });
  assert.ok(!targets.some((t) => t.cid === "500"), "랭킹 미제공 대분류는 대상이 아니다");
  assert.equal(targets[0].level, 3, "말단(소분류)이 먼저다 — 대분류 랭킹은 너무 넓다");
  assert.deepEqual(
    targets.map((t) => t.cid).sort(),
    ["510", "511", "520", "521"],
  );
  db.close();
});

test("오늘 이미 받은 분야는 다시 대상에 오르지 않는다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());
  seedRanks(db, "511");

  const targets = rankTargets(db, { snapshotDate: DATE });
  assert.ok(!targets.some((t) => t.cid === "511"), "같은 날 두 번 부르지 않는다");
  // 날짜가 바뀌면 다시 대상이다.
  assert.ok(rankTargets(db, { snapshotDate: "2026-09-03" }).some((t) => t.cid === "511"));
  db.close();
});

test("집중 카테고리를 고르면 그 계보 밖 분야는 대상에서 빠진다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());
  // 트리에 없는 대분류를 집중으로 주면 아무것도 남지 않아야 한다.
  assert.equal(rankTargets(db, { snapshotDate: DATE, roots: ["999"] }).length, 0);
  // 공구 계보만 고르면 전동공구까지 따라온다.
  const 공구만 = rankTargets(db, { snapshotDate: DATE, roots: ["510"] }).map((t) => t.cid).sort();
  assert.deepEqual(공구만, ["510", "511"]);
  db.close();
});

test("수집 실패는 세어서 사유로 남기고 나머지를 계속 돈다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());
  const targets = rankTargets(db, { snapshotDate: DATE });
  // '500' 은 RANKS 에 없어 실패하지만 대상에 없으므로, 강제로 하나 섞어 실패 경로를 본다.
  const withBad = [...targets, { cid: "999", pid: "500", name: "없는분야", fullPath: "없는분야", level: 3, leaf: true, rankAvailable: true }];
  const result = await collectCategoryRanks(db, withBad, undefined, deps());
  assert.equal(result.failed, 1);
  assert.equal(result.collected, targets.length);
  assert.match(result.note, /첫 실패/);
  db.close();
});


function putRanks(db: DatabaseSync, date: string, cid: string, rows: [string, number][]) {
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO datalab_rank(snapshot_date, cid, category, rank, keyword) VALUES(?,?,?,?,?)",
  );
  for (const [keyword, rank] of rows) stmt.run(date, cid, TREE[cid]?.fullPath ?? cid, rank, keyword);
}

/** 배치(collectCategoryRanks)가 그 분야를 받았다는 기록 — 분야 사전의 재료는 이 기록이 있는 분야의 스냅샷뿐이다. */
function crawled(db: DatabaseSync, cid: string, at: string, status = "ok") {
  db.prepare(
    `INSERT INTO category_rank_crawl(cid, crawled_at, status, keywords, reason) VALUES(?, ?, ?, 0, NULL)
     ON CONFLICT(cid) DO UPDATE SET crawled_at=excluded.crawled_at, status=excluded.status`,
  ).run(cid, at, status);
}

test("🔴 분야 사전 — 가장 깊은 분야, 같은 깊이면 높은 순위, 비슷하면 애매함. 분야별 최신 스냅샷만 쓴다", () => {
  const db = fresh();
  putRanks(db, "2026-08-01", "511", [["옛날말", 1]]); // 511 의 옛 스냅샷 — 최신(09-02)이 있으니 쓰지 않는다
  putRanks(db, DATE, "510", [["송풍기", 1], ["예초기", 2]]); // 중분류(깊이 2)
  putRanks(db, DATE, "511", [["전동드릴", 1], ["송풍기", 3], ["사료겸용", 14]]); // 소분류(깊이 3)
  putRanks(db, DATE, "521", [["강아지사료", 1], ["전동드릴", 4], ["사료겸용", 10]]); // 소분류(깊이 3)
  for (const cid of ["510", "511", "521"]) crawled(db, cid, AT.toISOString());

  const built = buildFieldDictionary(db, AT.toISOString());
  assert.deepEqual(built, { keywords: 5, ambiguous: 1, fields: 3 });
  const rows = Object.fromEntries(
    (db.prepare("SELECT keyword, cid, level, rank, ambiguous, alternatives FROM keyword_field").all() as {
      keyword: string; cid: string; level: number; rank: number; ambiguous: number; alternatives: string | null;
    }[]).map((r) => [r.keyword, r]),
  );
  assert.equal(rows["송풍기"].cid, "511", "중분류 1위보다 소분류 3위 — 더 깊은 분야가 이긴다");
  assert.equal(rows["송풍기"].level, 3);
  assert.equal(rows["예초기"].cid, "510", "중분류에만 나온 말은 중분류");
  assert.deepEqual([rows["전동드릴"].cid, rows["전동드릴"].ambiguous], ["511", 0], "같은 깊이 1위 vs 4위 — 애매하지 않다");
  assert.deepEqual([rows["사료겸용"].cid, rows["사료겸용"].rank, rows["사료겸용"].ambiguous], ["521", 10, 1]);
  assert.deepEqual(JSON.parse(rows["사료겸용"].alternatives!), [{ cid: "511", path: "생활/건강 > 공구 > 전동공구", rank: 14 }]);
  assert.equal(rows["옛날말"], undefined, "분야의 옛 스냅샷은 재료가 아니다");

  assert.equal(rows["송풍기"].ambiguous, 0, "얕은 분야(510)가 고른 분야(511)의 조상이면 경쟁이 아니다");

  // 다시 만들면 통째로 갈아 끼운다 — 재료에서 빠진 키워드가 남지 않는다
  db.exec("DELETE FROM datalab_rank WHERE cid='510'");
  assert.equal(buildFieldDictionary(db, AT.toISOString()).keywords, 4);
  db.close();
});

test("🔴 분야 사전 재료는 배치 수집 스냅샷뿐 — 다음 날 화면 조회(1쪽 20위) 스냅샷이 500위를 덮지 않고, 배치 기록 없는 분야는 쓰지 않는다", () => {
  const db = fresh();
  const batch: [string, number][] = Array.from({ length: 30 }, (_, i) => [`말${i + 1}`, i + 1]);
  putRanks(db, DATE, "511", batch); // 배치가 09-02 에 받은 30위(실제는 500위)
  crawled(db, "511", AT.toISOString());
  putRanks(db, "2026-09-03", "511", batch.slice(0, 20)); // 다음 날 화면 즉석 조회 — 1쪽 20위만 적힌다
  putRanks(db, DATE, "521", [["강아지사료", 1]]); // 화면에서만 본 분야(배치 기록 없음)
  putRanks(db, DATE, "520", [["사료", 1]]);
  crawled(db, "520", AT.toISOString(), "failed"); // 배치가 실패한 분야

  const built = buildFieldDictionary(db, "2026-09-03T01:00:00.000Z");
  assert.deepEqual(built, { keywords: 30, ambiguous: 0, fields: 1 }, "511 은 배치의 30위 그대로, 521·520 은 재료가 아니다");
  assert.equal(
    (db.prepare("SELECT snapshot_date FROM keyword_field WHERE keyword='말1'").get() as { snapshot_date: string }).snapshot_date,
    DATE,
  );
  db.close();
});

test("분야 사전 애매함 — 다른 갈래의 얕은 분야에도 나오면 순위와 무관하게 표시(선택은 가장 깊은 분야 그대로), 경쟁 목록은 순위·cid 순", () => {
  const db = fresh();
  putRanks(db, DATE, "521", [["겸용말", 400]]); // 소분류(깊이 3) — 반려 > 강아지 사료
  putRanks(db, DATE, "510", [["겸용말", 1]]); // 중분류(깊이 2) — 공구: 521 의 조상이 아니다
  putRanks(db, DATE, "520", [["겸용말", 7]]); // 중분류(깊이 2) — 반려: 521 의 조상
  putRanks(db, DATE, "511", [["겸용말", 450]]); // 소분류(깊이 3) — 400 × 1.5 = 600 안
  for (const cid of ["510", "511", "520", "521"]) crawled(db, cid, AT.toISOString());

  buildFieldDictionary(db, AT.toISOString());
  const row = db.prepare("SELECT cid, rank, ambiguous, alternatives FROM keyword_field WHERE keyword='겸용말'").get() as {
    cid: string; rank: number; ambiguous: number; alternatives: string;
  };
  assert.deepEqual([row.cid, row.rank, row.ambiguous], ["521", 400, 1], "가장 깊은 분야 중 높은 순위가 이기되 애매함으로 표시한다");
  assert.deepEqual(JSON.parse(row.alternatives), [
    { cid: "510", path: "생활/건강 > 공구", rank: 1 },
    { cid: "511", path: "생활/건강 > 공구 > 전동공구", rank: 450 },
  ], "조상(520)은 빼고, 순위·cid 순");
  db.close();
});

test("🔴 배치 대상은 배치 수집 기록으로만 신선도를 잰다 — 오늘 화면에서 본 분야(datalab_rank 오늘 20위)도 500위 수집 대상이다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());
  putRanks(db, DATE, "511", [["전동드릴", 1]]); // 화면 즉석 조회
  const batch = rankTargets(db, { snapshotDate: DATE, freshSince: new Date(AT.getTime() - 7 * 86_400_000).toISOString() });
  assert.ok(batch.some((t) => t.cid === "511"));
  crawled(db, "511", AT.toISOString());
  const after = rankTargets(db, { snapshotDate: DATE, freshSince: new Date(AT.getTime() - 7 * 86_400_000).toISOString() });
  assert.ok(!after.some((t) => t.cid === "511"), "배치가 받은 분야는 7일 동안 빠진다");
  db.close();
});

test("🔴 차단·형식 변경 의심(halt)이면 사유를 남기고 멈춘다 — 남은 분야를 부르지 않는다", async () => {
  const db = fresh();
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());
  const targets = rankTargets(db, { snapshotDate: DATE }); // 511, 521, 510, 520
  const calls: string[] = [];
  const blocked: DiscoveryDeps = {
    ...deps(),
    categoryRanks: async (cid, options) => {
      calls.push(`${cid}:${options?.pages}`);
      if (cid === "521") return { ok: false, reason: "데이터랩 응답 403 — 차단됐을 수 있습니다", halt: true };
      return { ok: true, data: { category: TREE[cid].fullPath, date: DATE, rows: [{ rank: 1, keyword: "전동드릴" }] } };
    },
  };
  const result = await collectCategoryRanks(db, targets, undefined, blocked, { pages: 25 });
  assert.deepEqual(calls, ["511:25", "521:25"], "차단 뒤 510·520 은 부르지 않는다");
  assert.equal(result.collected, 1);
  assert.match(String(result.halted), /403/);
  assert.match(result.note, /중단\(차단·형식 변경 의심, 남은 2개 분야는 다음 실행\)/);
  const crawl = db.prepare("SELECT cid, status, keywords, reason FROM category_rank_crawl ORDER BY cid").all() as {
    cid: string; status: string; keywords: number; reason: string | null;
  }[];
  assert.deepEqual(crawl.map((r) => [r.cid, r.status, r.keywords]), [["511", "ok", 1], ["521", "failed", 0]]);
  assert.match(String(crawl[1].reason), /403/);

  // 갱신 주기(7일) 안에 받은 분야(511)는 빠지고, 안 받은 분야 → 실패한 분야 순으로 다시 돈다
  const next = rankTargets(db, {
    snapshotDate: "2026-09-03",
    freshSince: new Date(AT.getTime() - 7 * 86_400_000).toISOString(),
  });
  assert.deepEqual(next.map((t) => t.cid), ["510", "520", "521"]);
  // 7일이 지나면 511 도 다시 대상
  const later = rankTargets(db, { snapshotDate: "2026-09-10", freshSince: "2026-09-03T00:00:00.000Z" });
  assert.ok(later.some((t) => t.cid === "511"));
  db.close();
});

test("분야 사전 배치 — 트리를 펼치고 회당 상한만큼 500위를 받아 사전을 만든다. 트리 조회가 막히면 랭킹을 부르지 않는다", async () => {
  const db = fresh();
  const calls: string[] = [];
  const batchDeps: DiscoveryDeps = {
    ...deps(calls),
    categoryRanks: async (cid, options) => {
      calls.push(`ranks:${cid}:${options?.pages}`);
      const rows = (RANKS[cid] ?? []).map((keyword, i) => ({ rank: i + 1, keyword }));
      if (!rows.length) return { ok: false, reason: "인기검색어를 제공하지 않습니다" };
      putRanks(db, DATE, cid, rows.map((r) => [r.keyword, r.rank])); // 실제 categoryRanks 는 스스로 datalab_rank 에 쓴다
      return { ok: true, data: { category: TREE[cid].fullPath, date: DATE, rows } };
    },
  };
  // 배치의 트리 단계는 실제 대분류(ROOT_CIDS)부터 돈다 — 이 작은 트리의 뿌리 "500"은 거기 없으므로 먼저 적재해 둔다
  //    (실제 대분류 cid 는 이 시험 트리에 없어 "모르는 분야" 실패로 지나간다 — 차단(halt)이 아니라 멈추지 않는다).
  await syncCategoryTree(db, { roots: ["500"], maxLevel: 3 }, undefined, deps());
  const result = await runFieldDictionaryBatch(db, batchDeps, { fieldsPerRun: 3 });
  assert.equal(result.halted, null);
  assert.deepEqual(
    calls.filter((c) => c.startsWith("ranks:")),
    ["ranks:511:25", "ranks:521:25", "ranks:510:25"],
    "회당 3개 분야 · 깊은 분야 먼저 · 500위(25쪽)",
  );
  assert.equal(result.dictionary?.keywords, 9);
  assert.equal(
    (db.prepare("SELECT cid FROM keyword_field WHERE keyword='전동드릴'").get() as { cid: string }).cid,
    "511",
  );
  assert.match(result.note, /사전 9개 키워드/);

  const halted: DiscoveryDeps = {
    ...batchDeps,
    categoryNode: async () => ({ ok: false, reason: "네이버 분야 응답 403 — 차단됐을 수 있습니다", halt: true }),
    categoryRanks: async () => {
      throw new Error("트리 조회가 막혔는데 랭킹을 불렀다");
    },
  };
  const blocked = await runFieldDictionaryBatch(fresh(), halted);
  assert.match(String(blocked.halted), /403/);
  assert.equal(blocked.ranks, null);
  assert.match(blocked.note, /중단/);
  db.close();
});
