import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";
import {
  addWatchCandidate,
  blockedReason,
  isWatchStatus,
  setWatchStatus,
} from "../lib/watchCandidates.ts";

// legalGate 등이 확장자 없는 상대 import를 쓰므로 node ESM 해석을 보태 준다(watch.test.ts와 같은 패턴).
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".")) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const DATE = "2026-08-25";

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  // 🔴 keyword_daily 는 수집기(collector) 소유 테이블이라 ensureSourcingSchema 가 만들지 않는다.
  //    화면·단건 경로와 같은 열 모양을 테스트에서도 그대로 맞춘다(sourcingPipeline.test.ts 참조).
  db.exec(`
    CREATE TABLE keyword_daily (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      pc_qc INTEGER NOT NULL DEFAULT 0,
      mobile_qc INTEGER NOT NULL DEFAULT 0,
      total_qc INTEGER NOT NULL DEFAULT 0,
      comp_idx TEXT NOT NULL DEFAULT '',
      pl_avg_depth REAL NOT NULL DEFAULT 0,
      mobile_clk REAL NOT NULL DEFAULT 0,
      pc_clk REAL NOT NULL DEFAULT 0,
      mobile_ctr REAL NOT NULL DEFAULT 0,
      pc_ctr REAL NOT NULL DEFAULT 0,
      seed TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (snapshot_date, keyword)
    );
  `);
  ensureSourcingSchema(db);
  return db;
}

test("후보 추가는 수요 데이터를 적재하고 watchlist에 candidate로 올린다", async () => {
  const db = database();
  const result = await addWatchCandidate(db, "발효청", DATE, {
    keywordTool: async () => ({
      ok: true as const,
      data: [
        {
          relKeyword: "발효청",
          monthlyPcQcCnt: 1_000,
          monthlyMobileQcCnt: 9_000,
          plAvgDepth: 6,
          compIdx: "중간",
          monthlyAvePcClkCnt: 12,
          monthlyAveMobileClkCnt: 120,
          monthlyAvePcCtr: 1.1,
          monthlyAveMobileCtr: 1.2,
        },
      ],
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "candidate");
  assert.equal(result.totalQc, 10_000);
  assert.equal(result.depth, 6);

  const daily = db.prepare(
    "SELECT total_qc,seed FROM keyword_daily WHERE snapshot_date=? AND keyword=?",
  ).get(DATE, "발효청") as { total_qc: number; seed: string };
  assert.equal(daily.total_qc, 10_000);
  assert.equal(daily.seed, "직접 추가");

  const watch = db.prepare(
    "SELECT status,active FROM watchlist WHERE keyword='발효청'",
  ).get() as { status: string; active: number };
  assert.equal(watch.status, "candidate");
  assert.equal(watch.active, 1);
  db.close();
});

test("이미 판정된 후보는 상태를 되돌리지 않는다", async () => {
  const db = database();
  db.prepare(
    `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
     VALUES('발효청',?,'','생활용품',5_000,6,0,'rejected')`,
  ).run(DATE);

  const result = await addWatchCandidate(db, "발효청", DATE, {
    keywordTool: async () => ({
      ok: true as const,
      data: [
        {
          relKeyword: "발효청",
          monthlyPcQcCnt: 100,
          monthlyMobileQcCnt: 100,
          plAvgDepth: 6,
          compIdx: "",
          monthlyAvePcClkCnt: 0,
          monthlyAveMobileClkCnt: 0,
          monthlyAvePcCtr: 0,
          monthlyAveMobileCtr: 0,
        },
      ],
    }),
  });
  assert.equal(result.status, "existing");
  const watch = db.prepare("SELECT status FROM watchlist WHERE keyword='발효청'").get() as {
    status: string;
  };
  assert.equal(watch.status, "rejected");
  db.close();
});

test("키워드 도구가 빈 응답이면 실패로 돌아온다", async () => {
  const db = database();
  const result = await addWatchCandidate(db, "발효청", DATE, {
    keywordTool: async () => ({ ok: true as const, data: [] }),
  });
  assert.equal(result.ok, false);
  db.close();
});

test("excluded 가드 — 제외 행은 활성화되지 않고 사유를 말한다", async () => {
  const db = database();
  db.prepare(
    `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
     VALUES('발효청',?,'','생활용품',5_000,6,0,'excluded')`,
  ).run(DATE);

  const result = await addWatchCandidate(db, "발효청", DATE, {
    keywordTool: async () => ({
      ok: true as const,
      data: [
        {
          relKeyword: "발효청",
          monthlyPcQcCnt: 500,
          monthlyMobileQcCnt: 500,
          plAvgDepth: 6,
          compIdx: "",
          monthlyAvePcClkCnt: 0,
          monthlyAveMobileClkCnt: 0,
          monthlyAvePcCtr: 0,
          monthlyAveMobileCtr: 0,
        },
      ],
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "excluded");
  const watch = db.prepare("SELECT active FROM watchlist WHERE keyword='발효청'").get() as {
    active: number;
  };
  assert.equal(watch.active, 0);
  db.close();
});

test("키워드 도구 실패는 수요 0이 아니라 실패로 돌아온다", async () => {
  const db = database();
  const result = await addWatchCandidate(db, "발효청", DATE, {
    keywordTool: async () => ({ ok: false as const, status: 401, reason: "인증 실패" }),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /인증 실패/);
  const daily = db.prepare("SELECT COUNT(*) AS n FROM keyword_daily").get() as { n: number };
  assert.equal(daily.n, 0);
  db.close();
});

test("취급 불가 키워드는 조회 전에 차단된다", async () => {
  const db = database();
  const block = blockedReason("전자담배 기포드롭");
  if (block) {
    let called = 0;
    const result = await addWatchCandidate(db, "전자담배 기포드롭", DATE, {
      keywordTool: async () => {
        called += 1;
        return { ok: true as const, data: [] };
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, "blocked");
    assert.equal(called, 0, "차단 시 외부 API를 호출하지 않는다");
  }
  db.close();
});

test("사용자 판단 저장 — 화이트리스트와 미존재 키워드 거절", () => {
  const db = database();
  db.prepare(
    `INSERT INTO watchlist(keyword,added_date,reason,seed,base_qc,base_depth,active,status)
     VALUES('발효청',?,'','생활용품',5_000,6,1,'candidate')`,
  ).run(DATE);

  assert.equal(isWatchStatus("starred"), true);
  assert.equal(isWatchStatus("hacked"), false);

  assert.equal(setWatchStatus(db, "발효청", "starred"), true);
  assert.equal(setWatchStatus(db, "없는키워드", "starred"), false);
  const row = db.prepare("SELECT status,gate_note FROM watchlist WHERE keyword='발효청'").get() as {
    status: string;
    gate_note: string | null;
  };
  assert.equal(row.status, "starred");
  assert.equal(row.gate_note, null);
  db.close();
});
