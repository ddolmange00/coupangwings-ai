import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import {
  collectCategoryRanks,
  discoveredKeywords,
  rankTargets,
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

test("발굴 키워드는 소속이 확정되고, 여러 분야에 걸리면 순위가 높은 분야를 남긴다", () => {
  const db = fresh();
  seedRanks(db, "511"); // 전동드릴 1위
  seedRanks(db, "521"); // 전동드릴 4위 (같은 키워드가 다른 분야에도)

  const found = discoveredKeywords(db, { snapshotDate: DATE });
  const drill = found.find((k) => k.keyword === "전동드릴")!;
  assert.equal(drill.cid, "511", "1위로 잡힌 분야가 그 키워드의 대표 소속이다");
  assert.equal(drill.rank, 1);
  assert.match(drill.categoryPath, /전동공구/);

  // 모든 키워드가 분야 경로를 갖는다 — 이게 시드 상속 오염을 없애는 지점이다.
  for (const row of found) {
    assert.ok(row.categoryPath.length > 0, `${row.keyword}에 분야 경로가 없다`);
    assert.ok(row.cid.length > 0);
  }
  db.close();
});
