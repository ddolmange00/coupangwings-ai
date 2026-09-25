import assert from "node:assert/strict";
import test from "node:test";
import { isDatalabCid, parseDatalabCategoryNode } from "../lib/datalabCategories.ts";

test("네이버 분야 응답의 실제 계보와 하위 카테고리를 보존한다", () => {
  const node = parseDatalabCategoryNode({
    cid: 50000148,
    pid: 50000006,
    name: "음료",
    fullPath: "식품 > 음료",
    level: 2,
    leaf: false,
    sblogUse: true,
    parents: [
      { cid: 0, name: "전체" },
      { cid: 50000006, name: "식품" },
    ],
    childList: [
      {
        cid: 50001082,
        pid: 50000148,
        name: "차류",
        fullPath: "식품 > 음료 > 차류",
        level: 3,
        leaf: false,
        svcUse: true,
        sblogUse: true,
      },
      {
        cid: 999,
        pid: 50000148,
        name: "삭제 분야",
        level: 3,
        deleted: true,
      },
    ],
  });

  assert.equal(node.cid, "50000148");
  assert.deepEqual(node.parents.map((row) => row.name), ["전체", "식품"]);
  assert.deepEqual(node.children.map((row) => [row.cid, row.name, row.fullPath]), [
    ["50001082", "차류", "식품 > 음료 > 차류"],
  ]);
});

test("카테고리 API에는 숫자 cid만 허용한다", () => {
  assert.equal(isDatalabCid("50001082"), true);
  assert.equal(isDatalabCid("0"), true);
  assert.equal(isDatalabCid("50001082&next=1"), false);
  assert.equal(isDatalabCid("차류"), false);
});

test("필수 식별자나 이름이 없는 분야 응답은 거부한다", () => {
  assert.throws(() => parseDatalabCategoryNode({ cid: "abc", pid: 0, name: "식품" }), /cid/);
  assert.throws(() => parseDatalabCategoryNode({ cid: 1, pid: 0, name: "" }), /이름/);
});

/**
 * 인기검색어 쪽 넘김 — fetch 를 가짜로 바꿔 실제 네트워크 없이 본다(호출 간격 3초는 그대로라 몇 초 걸린다).
 * 실측 계약(2026-09-24): page=N 은 (N-1)*20+1 위부터 20건, 마지막 쪽 다음은 ranks: [].
 */
test("🔴 쪽을 이어 받다가 20건보다 적은 쪽에서 멈추고, 받은 순위를 datalab_rank 에 적는다", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-datalab-"));
  process.env.KAIBRA_DATA_DIR = dir;
  const { categoryRanks } = await import("../lib/datalabCrawl.ts");
  const realFetch = globalThis.fetch;
  const pages: string[] = [];
  const page = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ rank: from + i, keyword: `키워드${from + i}` }));
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes("getCategory.naver")) {
      return new Response(JSON.stringify({ cid: 70000001, pid: 0, name: "시험분야", fullPath: "시험분야", level: 1, leaf: true }));
    }
    const body = new URLSearchParams(String(init?.body));
    const cid = body.get("cid");
    const p = Number(body.get("page"));
    pages.push(`${cid}:${p}`);
    if (cid === "70000001") {
      return new Response(JSON.stringify({ returnCode: 0, ranks: p === 1 ? page(1, 20) : p === 2 ? page(21, 5) : [] }));
    }
    // 2쪽인데 1위부터 온다 — 쪽 넘김 계약이 바뀐 것
    return new Response(JSON.stringify({ returnCode: 0, ranks: page(1, 20) }));
  }) as typeof fetch;
  try {
    const got = await categoryRanks("70000001", { pages: 25 });
    assert.ok(got.ok, got.ok ? "" : got.reason);
    if (!got.ok) return;
    assert.deepEqual(pages, ["70000001:1", "70000001:2"], "2쪽이 5건이라 3쪽은 부르지 않는다");
    assert.equal(got.data.rows.length, 25);
    assert.equal(got.data.rows.at(-1)?.rank, 25);
    const db = new DatabaseSync(path.join(dir, "sourcing.db"));
    const stored = db.prepare("SELECT COUNT(*) AS n, MAX(rank) AS top FROM datalab_rank WHERE cid='70000001'").get() as { n: number; top: number };
    db.close();
    assert.deepEqual([Number(stored.n), Number(stored.top)], [25, 25]);

    const broken = await categoryRanks("70000002", { pages: 25 });
    assert.equal(broken.ok, false);
    if (broken.ok) return;
    assert.equal(broken.halt, true, "형식 변경 의심은 순회를 멈추라는 신호를 싣는다");
    assert.match(broken.reason, /2쪽이 21위가 아니라 1위부터/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

/**
 * 내용만 비운 차단·키 이름 변경 — 빈 쪽·걸러진 행을 "마지막 쪽"으로 읽으면 성공(ok)으로 적혀 배치가 그 분야를 7일 동안 다시 받지 않는다.
 * 같은 가짜 fetch 로 호출 간격(직렬 큐)과 화면 분야 조회의 무대기도 본다.
 */
test("🔴 returnCode≠0·걸러진 행·목표 전 빈 쪽은 halt — 성공으로 적지 않는다. 동시 호출도 간격을 지키고, 화면 분야 조회는 기다리지 않는다", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  process.env.KAIBRA_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-datalab-"));
  const { categoryNode, categoryRanks } = await import("../lib/datalabCrawl.ts");
  const realFetch = globalThis.fetch;
  const rankCalls: { cid: string; page: number; at: number }[] = [];
  const full = (from: number) => Array.from({ length: 20 }, (_, i) => ({ rank: from + i, keyword: `말${from + i}` }));
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes("getCategory.naver")) {
      const cid = Number(new URL(String(url)).searchParams.get("cid"));
      return new Response(JSON.stringify({ cid, pid: 0, name: `분야${cid}`, fullPath: `분야${cid}`, level: 1, leaf: true }));
    }
    const body = new URLSearchParams(String(init?.body));
    const cid = String(body.get("cid"));
    const p = Number(body.get("page"));
    rankCalls.push({ cid, page: p, at: Date.now() });
    const ok = (ranks: unknown[]) => new Response(JSON.stringify({ returnCode: 0, ranks }));
    switch (cid) {
      case "70000003": // 재현 A — 2쪽이 내용만 비운 차단
        return p === 1 ? ok(full(1)) : new Response(JSON.stringify({ returnCode: 1, ranks: [] }));
      case "70000004": // 재현 B — 키 이름이 바뀐 20건
        return ok(full(1).map((r) => ({ rank: r.rank, kw: r.keyword })));
      case "70000005": // 변형 — 20건 중 1건 keyword 가 비었다
        return ok(full(1).map((r, i) => (i === 7 ? { rank: r.rank, keyword: "" } : r)));
      case "70000006": // 1쪽이 꽉 찼는데 2쪽이 빈 쪽(returnCode 0) — 목표 500위 전
        return ok(p === 1 ? full(1) : []);
      default:
        return ok([]);
    }
  }) as typeof fetch;
  const stored = (cid: string) => {
    const db = new DatabaseSync(path.join(String(process.env.KAIBRA_DATA_DIR), "sourcing.db"));
    try {
      return Number((db.prepare("SELECT COUNT(*) AS n FROM datalab_rank WHERE cid=?").get(cid) as { n: number }).n);
    } finally {
      db.close();
    }
  };
  try {
    const a = await categoryRanks("70000003", { pages: 25 });
    assert.equal(a.ok, false);
    if (a.ok) return;
    assert.equal(a.halt, true);
    assert.match(a.reason, /2쪽 응답의 returnCode 가 0 이 아닙니다\(1\)/);
    assert.equal(stored("70000003"), 0, "받던 1쪽도 적지 않는다 — 성공으로 남지 않는다");

    // 재현 B·변형을 동시에 — 직렬 큐라 두 랭킹 호출이 같은 시각에 함께 나가지 않는다
    const [b, variant] = await Promise.all([categoryRanks("70000004"), categoryRanks("70000005")]);
    assert.ok(!b.ok && b.halt, "키 이름이 바뀐 20건은 '빈 랭킹'이 아니라 halt");
    if (!b.ok) assert.match(b.reason, /1쪽 20건 중 20건에 순위·키워드가 없습니다/);
    assert.ok(!variant.ok && variant.halt, "한 건만 비어도 19건 쪽을 마지막 쪽으로 읽지 않는다");
    if (!variant.ok) assert.match(variant.reason, /1쪽 20건 중 1건에 순위·키워드가 없습니다/);
    const [first, second] = rankCalls.filter((c) => c.cid === "70000004" || c.cid === "70000005");
    assert.ok(Math.abs(second.at - first.at) >= 2_900, `동시 호출 간격 ${second.at - first.at}ms — 3초를 지켜야 한다`);

    const empty = await categoryRanks("70000006", { pages: 25 });
    assert.ok(!empty.ok && empty.halt);
    if (!empty.ok) assert.match(empty.reason, /2쪽이 비었습니다 — 20위에서 끊겨 목표 500위에 못 미칩니다/);

    // 화면의 분야 조회(paced 없음)는 방금 랭킹을 불렀어도 간격을 기다리지 않는다
    const started = Date.now();
    const node = await categoryNode("70000009");
    assert.ok(node.ok);
    assert.ok(Date.now() - started < 1_000, `화면 분야 조회가 ${Date.now() - started}ms 기다렸다`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
