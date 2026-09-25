import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  categoryNode as liveCategoryNode,
  categoryRanks as liveCategoryRanks,
  RANK_MAX_PAGES,
} from "./datalabCrawl.ts";
import { DATALAB_CATEGORIES, type DatalabCategoryNode } from "./datalabCategories.ts";
import { dataPath } from "./paths.ts";
import { ensureSourcingSchema } from "./sourcingSchema.ts";

/**
 * 분야에서 키워드를 **내려받는** 발굴 경로.
 *
 * 지금까지는 시드를 골라 검색광고 키워드도구로 연관어를 확장하고, 그 키워드에 시드의
 * 카테고리를 상속시켰다. 그런데 키워드도구가 주는 것은 "이 시드의 하위 상품"이 아니라
 * "이 시드와 **함께 검색되는** 말"이다. 실측(2026-09-02)이 그 결과를 보여준다:
 *
 *   시드 "전동공구"   → 무선청소기 · 예초기 · NC · 카메라 · 아날로그시계 · 고추건조기
 *   시드 "강아지간식" → 닭가슴살 · 닭갈비 · 닭도리탕 · 오리백숙
 *
 * 카테고리를 소분류까지 정확히 좁혀도 확장 단계에서 오염된다(시드 상속 오염률 79.7%).
 * 같은 분야를 네이버 분야 랭킹으로 받으면 다르다:
 *
 *   분야 "전동공구"(50001027)  → 전동드릴 · 전동드라이버 · 송풍기 · 디월트임팩드릴 …(14/14 정상)
 *   분야 "강아지 사료"(50006630) → 강아지사료 · 로얄캐닌 · 파미나사료 …(14/14 정상)
 *
 * 네이버가 이미 그 분야로 분류해 둔 검색어라 **키워드와 소속이 동시에 확정**되고,
 * 분류 단계 자체가 사라진다.
 */

/** halt = 차단·형식 변경 의심(lib/datalabCrawl.ts) — 순회를 그 자리에서 멈춘다 */
type Result<T> = { ok: true; data: T } | { ok: false; reason: string; halt?: boolean };

export interface CategoryRow {
  cid: string;
  pid: string;
  name: string;
  fullPath: string;
  level: number;
  leaf: boolean;
  rankAvailable: boolean;
}

export interface DiscoveryDeps {
  categoryNode: (cid: string) => Promise<Result<DatalabCategoryNode>>;
  categoryRanks: (
    cid: string,
    options?: { pages?: number },
  ) => Promise<Result<{ category: string; date: string; rows: { rank: number; keyword: string }[] }>>;
  now: () => Date;
}

/** 이 파일의 순회(분야 사전 배치)는 분야를 연달아 부르므로 분야 조회도 호출 간격을 지킨다(paced) — 화면 조회는 간격 없이 부른다. */
export const defaultDiscoveryDeps: DiscoveryDeps = {
  categoryNode: (cid) => liveCategoryNode(cid, { paced: true }),
  categoryRanks: (cid, options) => liveCategoryRanks(cid, { ...options, paced: true }),
  now: () => new Date(),
};

export type DiscoveryPhase = "tree" | "ranks";

export interface DiscoveryProgress {
  phase: DiscoveryPhase;
  done: number;
  total: number;
  current: string;
}

/** 대분류 12개 — 트리 순회의 기본 출발점. */
export const ROOT_CIDS = DATALAB_CATEGORIES.map((c) => c.cid);

/**
 * 🔴 `updated_at` 은 "**이 분야의 자식까지 펼쳤다**"는 뜻이지 "이 행을 안다"가 아니다.
 *    부모를 펼치면서 자식 요약도 함께 적재하는데, 그때 자식에 시각을 찍어버리면 그 자식은
 *    "이미 최신"으로 판정돼 **영원히 펼쳐지지 않는다**(실측: 루트 1개만 방문하고 끝났다).
 *    그래서 펼친 노드에만 시각을 남기고, 자식은 빈 문자열로 넣어 미확장 상태를 표시한다.
 */
function upsertNodes(db: DatabaseSync, rows: CategoryRow[], at: string): void {
  if (!rows.length) return;
  const upsert = db.prepare(`
    INSERT INTO category_node(cid, pid, name, full_path, level, leaf, rank_available, updated_at)
    VALUES(@cid, @pid, @name, @fullPath, @level, @leaf, @rankAvailable, @at)
    ON CONFLICT(cid) DO UPDATE SET
      pid=excluded.pid, name=excluded.name, full_path=excluded.full_path,
      level=excluded.level, leaf=excluded.leaf,
      rank_available=excluded.rank_available,
      updated_at=CASE WHEN excluded.updated_at = '' THEN category_node.updated_at
                      ELSE excluded.updated_at END
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      upsert.run({
        cid: row.cid,
        pid: row.pid,
        name: row.name,
        fullPath: row.fullPath,
        level: row.level,
        leaf: row.leaf ? 1 : 0,
        rankAvailable: row.rankAvailable ? 1 : 0,
        at,
      });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * 분야 트리를 폭 우선으로 내려가며 적재한다.
 *
 * 🔴 전 분야를 매번 훑지 않는다. 대분류 12 × 중분류 ~30 × 소분류 ~15 ≈ 5,400 분야이고
 *    호출 간격이 3초라 전량이면 4시간을 넘는다. maxNodes 로 한 번의 실행량을 묶고,
 *    최근에 갱신된 노드는 건너뛰어 여러 밤에 나눠 채운다.
 */
export async function syncCategoryTree(
  db: DatabaseSync,
  options: {
    roots?: string[];
    maxLevel?: number;
    maxNodes?: number;
    /** 이 시간 안에 갱신된 노드는 다시 부르지 않는다. */
    freshHours?: number;
  } = {},
  onProgress?: (progress: DiscoveryProgress) => void,
  deps: DiscoveryDeps = defaultDiscoveryDeps,
): Promise<{ visited: number; stored: number; halted: string | null; note: string }> {
  const roots = options.roots?.length ? options.roots : ROOT_CIDS;
  const maxLevel = options.maxLevel ?? 3;
  const maxNodes = options.maxNodes ?? 200;
  const freshMs = (options.freshHours ?? 24 * 7) * 3_600_000;
  const at = deps.now().toISOString();
  const freshBefore = new Date(deps.now().getTime() - freshMs).toISOString();

  const isFresh = db.prepare("SELECT updated_at FROM category_node WHERE cid=?");
  const queue = [...roots];
  const seen = new Set<string>();
  let visited = 0;
  let stored = 0;
  let failure: string | null = null;
  let halted: string | null = null;

  while (queue.length && visited < maxNodes) {
    const cid = queue.shift()!;
    if (seen.has(cid)) continue;
    seen.add(cid);

    const cached = isFresh.get(cid) as { updated_at: string } | undefined;
    if (cached && cached.updated_at > freshBefore) {
      // 이미 최신이면 호출하지 않되, 자식은 저장된 트리에서 이어 간다.
      const children = db
        .prepare("SELECT cid, level FROM category_node WHERE pid=?")
        .all(cid) as { cid: string; level: number }[];
      for (const child of children) if (child.level < maxLevel) queue.push(child.cid);
      continue;
    }

    const node = await deps.categoryNode(cid);
    visited += 1;
    if (!node.ok) {
      failure ??= `${cid}: ${node.reason}`;
      // 차단·형식 변경이 의심되면 남은 분야를 부르지 않는다(호출을 더 쌓지 않는다).
      if (node.halt) {
        halted = `${cid}: ${node.reason}`;
        break;
      }
      continue;
    }
    onProgress?.({ phase: "tree", done: visited, total: Math.min(maxNodes, visited + queue.length), current: node.data.fullPath });

    // 펼친 노드에만 시각을 남긴다. 자식은 아직 자기 자식을 모르므로 미확장('')이다.
    upsertNodes(
      db,
      [
        {
          cid: node.data.cid,
          pid: node.data.pid,
          name: node.data.name,
          fullPath: node.data.fullPath,
          level: node.data.level,
          leaf: node.data.leaf,
          rankAvailable: node.data.rankAvailable,
        },
      ],
      at,
    );
    const children: CategoryRow[] = node.data.children.map((child) => ({
      cid: child.cid,
      pid: node.data.cid,
      name: child.name,
      fullPath: child.fullPath || `${node.data.fullPath} > ${child.name}`,
      level: child.level || node.data.level + 1,
      leaf: child.leaf,
      rankAvailable: child.rankAvailable,
    }));
    upsertNodes(db, children, "");
    stored += children.length + 1;

    for (const child of node.data.children) {
      if ((child.level || node.data.level + 1) < maxLevel) queue.push(child.cid);
    }
  }

  return {
    visited,
    stored,
    halted,
    note:
      `분야 트리 — ${visited.toLocaleString("ko-KR")}개 조회, ${stored.toLocaleString("ko-KR")}개 적재` +
      (queue.length ? ` · 남은 분야 ${queue.length.toLocaleString("ko-KR")}개는 다음 실행에서` : "") +
      (halted ? ` · 중단(차단·형식 변경 의심): ${halted}` : failure ? ` · 첫 실패: ${failure}` : ""),
  };
}

/**
 * 랭킹 수집 대상 — **말단에 가까운 분야부터** 고른다.
 * 대분류 랭킹은 "텀블러·비데·금고"처럼 너무 넓어 상품 발굴에 쓰기 어렵다.
 * 오늘 이미 받은 분야(datalab_rank 에 오늘 스냅샷)는 제외해 같은 날 두 번 부르지 않는다.
 * freshSince 를 주면(분야 사전 배치) 신선도는 **배치 수집 기록**(category_rank_crawl status=ok)으로만 잰다 — 그 시각 뒤에
 * 500위를 받아 둔 분야를 빼고, 한 번도 안 받은 분야 → 가장 오래전에 받은 분야 순으로 돈다(여러 날에 걸쳐 한 바퀴).
 * 🔴 이때 datalab_rank 의 오늘 스냅샷으로는 빼지 않는다: 화면의 즉석 조회(/api/datalab-rank, 1쪽 20위)도 거기 적으므로
 *    화면에서 한 번 본 분야가 그날 500위 수집에서 빠진다.
 */
export function rankTargets(
  db: DatabaseSync,
  options: { roots?: string[]; snapshotDate: string; limit?: number; freshSince?: string } = { snapshotDate: "" },
): CategoryRow[] {
  const limit = options.limit ?? 100;
  const roots = options.roots?.length ? options.roots : null;
  const rows = db
    .prepare(
      `SELECT n.cid, n.pid, n.name, n.full_path, n.level, n.leaf, n.rank_available
       FROM category_node n
       LEFT JOIN category_rank_crawl cr ON cr.cid = n.cid
       WHERE n.rank_available = 1
         AND (@freshSince IS NOT NULL OR NOT EXISTS (
           SELECT 1 FROM datalab_rank r WHERE r.cid = n.cid AND r.snapshot_date = @snapshotDate
         ))
         AND (@freshSince IS NULL OR cr.cid IS NULL OR cr.status <> 'ok' OR cr.crawled_at < @freshSince)
       ORDER BY (cr.cid IS NOT NULL), cr.crawled_at, n.level DESC, n.cid
       LIMIT @limit`,
    )
    .all({ snapshotDate: options.snapshotDate, freshSince: options.freshSince ?? null, limit }) as {
    cid: string;
    pid: string;
    name: string;
    full_path: string;
    level: number;
    leaf: number;
    rank_available: number;
  }[];
  const mapped = rows.map((row) => ({
    cid: row.cid,
    pid: row.pid,
    name: row.name,
    fullPath: row.full_path,
    level: row.level,
    leaf: row.leaf === 1,
    rankAvailable: row.rank_available === 1,
  }));
  if (!roots) return mapped;
  // 집중 카테고리를 골랐으면 그 대분류 계보에 속한 것만 남긴다.
  const allowed = new Set(roots);
  const parentOf = db.prepare("SELECT pid FROM category_node WHERE cid=?");
  return mapped.filter((row) => {
    let cursor: string | undefined = row.cid;
    for (let hop = 0; hop < 8 && cursor; hop += 1) {
      if (allowed.has(cursor)) return true;
      cursor = (parentOf.get(cursor) as { pid: string } | undefined)?.pid;
      if (!cursor || cursor === "-1" || cursor === "0") break;
    }
    return false;
  });
}

/**
 * 선택된 분야의 인기검색어를 받아 적재한다.
 * 저장은 categoryRanks 가 datalab_rank 에 이미 수행하므로 여기서는 순회·집계와 분야별 수집 기록(category_rank_crawl)만 맡는다.
 * 수집 기록 status='ok' 가 곧 "이 분야의 이 날 스냅샷은 배치가 받은 것"이라는 표시다 — 분야 사전(buildFieldDictionary)의 재료가
 * 이것으로 정해진다. 실패로 덮이면 그 분야는 다음 성공 전까지 사전 재료에서 빠진다(옛 성공 시각을 따로 두지 않는다).
 * 🔴 차단·형식 변경 의심(halt) 실패를 만나면 사유를 남기고 **그 자리에서 멈춘다** — 남은 분야를 부르지 않는다.
 *    그 밖의 실패(인기검색어 미제공·빈 랭킹)는 사유를 적고 다음 분야로 간다.
 */
export async function collectCategoryRanks(
  db: DatabaseSync,
  targets: CategoryRow[],
  onProgress?: (progress: DiscoveryProgress) => void,
  deps: DiscoveryDeps = defaultDiscoveryDeps,
  options: { pages?: number } = {},
): Promise<{ collected: number; keywords: number; failed: number; halted: string | null; note: string }> {
  let collected = 0;
  let keywords = 0;
  let failed = 0;
  let firstFailure: string | null = null;
  let halted: string | null = null;
  const record = db.prepare(
    `INSERT INTO category_rank_crawl(cid, crawled_at, status, keywords, reason) VALUES(?, ?, ?, ?, ?)
     ON CONFLICT(cid) DO UPDATE SET crawled_at=excluded.crawled_at, status=excluded.status,
       keywords=excluded.keywords, reason=excluded.reason`,
  );

  for (const [index, target] of targets.entries()) {
    onProgress?.({ phase: "ranks", done: index, total: targets.length, current: target.fullPath });
    const result = await deps.categoryRanks(target.cid, { pages: options.pages ?? 1 });
    const at = deps.now().toISOString();
    if (!result.ok) {
      failed += 1;
      firstFailure ??= `${target.name}: ${result.reason}`;
      record.run(target.cid, at, "failed", 0, result.reason.slice(0, 300));
      if (result.halt) {
        halted = `${target.name}(${target.cid}): ${result.reason}`;
        break;
      }
      continue;
    }
    record.run(target.cid, at, "ok", result.data.rows.length, null);
    collected += 1;
    keywords += result.data.rows.length;
  }

  return {
    collected,
    keywords,
    failed,
    halted,
    note:
      `분야 인기검색어 — ${collected.toLocaleString("ko-KR")}개 분야에서 ${keywords.toLocaleString("ko-KR")}개 수집` +
      (failed ? ` · 실패 ${failed}개` : "") +
      (halted
        ? ` · 중단(차단·형식 변경 의심, 남은 ${(targets.length - collected - failed).toLocaleString("ko-KR")}개 분야는 다음 실행): ${halted}`
        : firstFailure
          ? ` · 첫 실패: ${firstFailure}`
          : ""),
  };
}

/**
 * 같은 깊이의 다른 분야 순위가 1등 분야 순위의 이 배수 안이면 "애매함"으로 표시한다 [가정 1.5 — 실측 근거 없음].
 * 예: 1등 분야에서 10위면, 같은 깊이 다른 분야에서 15위 안에 들 때.
 */
export const FIELD_AMBIGUOUS_RANK_RATIO = 1.5;

/**
 * 🔴 **분야 사전을 다시 만든다** — 키워드 → 네이버 분야 하나(keyword_field).
 *    재료 = 분야별 **배치 수집 스냅샷** — category_rank_crawl status='ok' 인 분야마다, 그 수집 날짜(crawled_at 의 날짜) 이하에서
 *    가장 최근의 datalab_rank 스냅샷(분야마다 받은 날이 다르다 — 여러 날에 걸쳐 한 바퀴 돈다).
 *    🔴 datalab_rank 의 최신 스냅샷을 그대로 쓰지 않는다: 화면의 즉석 조회(1쪽 20위)도 거기 적어서, 배치 다음 날 화면에서
 *       한 번 보면 그 20건짜리가 최신이 되어 분야 키워드가 500 → 20 으로 줄었다. 배치가 받은 적 없는 분야는 재료가 아니다.
 *    여러 분야에 나오면 **가장 깊은 분야**(경로 단계 수), 같은 깊이면 **순위가 높은 분야**, 그래도 같으면 cid 순.
 *    애매함(ambiguous=1 + 경쟁 분야 목록, 순위·cid 순) — 선택은 위 규칙 그대로 두고 표시만 한다:
 *      ① 같은 깊이의 다른 분야 순위가 FIELD_AMBIGUOUS_RANK_RATIO 안
 *      ② 더 얕은 분야에도 나오는데 그 분야가 고른 분야의 조상이 아님(깊이가 달라 순위를 견줄 수 없다 — 가장 깊은 분야가
 *         순위와 무관하게 이기므로, 다른 갈래의 얕은 분야 1위도 표시 없이 지던 것을 드러낸다). 조상 분야는 하위 분야 검색어가
 *         함께 오르는 것이라 경쟁이 아니다.
 *    표를 통째로 갈아 끼운다(재료에서 사라진 키워드가 남지 않게).
 */
export function buildFieldDictionary(
  db: DatabaseSync,
  builtAt: string,
): { keywords: number; ambiguous: number; fields: number } {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DELETE FROM keyword_field");
    db.prepare(
      `WITH latest AS (
         SELECT cr.cid,
                (SELECT MAX(r.snapshot_date) FROM datalab_rank r
                  WHERE r.cid = cr.cid AND r.snapshot_date <= substr(cr.crawled_at, 1, 10)) AS d
           FROM category_rank_crawl cr
          WHERE cr.status = 'ok'
       ),
       cand AS (
         SELECT r.keyword, r.cid, r.category AS full_path, r.rank, r.snapshot_date,
                (LENGTH(r.category) - LENGTH(REPLACE(r.category, ' > ', ''))) / 3 + 1 AS level
           FROM datalab_rank r JOIN latest l ON l.cid = r.cid AND l.d = r.snapshot_date
       ),
       ranked AS (
         SELECT cand.*, ROW_NUMBER() OVER (PARTITION BY keyword ORDER BY level DESC, rank ASC, cid ASC) AS rn
           FROM cand
       ),
       rivals AS (
         SELECT b.keyword,
                json_group_array(json_object('cid', c.cid, 'path', c.full_path, 'rank', c.rank) ORDER BY c.rank, c.cid) AS list
           FROM ranked b
           JOIN cand c ON c.keyword = b.keyword AND c.cid <> b.cid
                      AND ((c.level = b.level AND c.rank <= b.rank * @ratio)
                           OR (c.level < b.level
                               AND substr(b.full_path, 1, length(c.full_path) + 3) <> c.full_path || ' > '))
          WHERE b.rn = 1
          GROUP BY b.keyword
       )
       INSERT INTO keyword_field(keyword, cid, full_path, level, rank, snapshot_date, ambiguous, alternatives, built_at)
       SELECT b.keyword, b.cid, b.full_path, b.level, b.rank, b.snapshot_date,
              CASE WHEN v.keyword IS NULL THEN 0 ELSE 1 END, v.list, @builtAt
         FROM ranked b LEFT JOIN rivals v ON v.keyword = b.keyword
        WHERE b.rn = 1`,
    ).run({ ratio: FIELD_AMBIGUOUS_RANK_RATIO, builtAt });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const counts = db
    .prepare(
      "SELECT COUNT(*) AS keywords, COALESCE(SUM(ambiguous), 0) AS ambiguous, COUNT(DISTINCT cid) AS fields FROM keyword_field",
    )
    .get() as { keywords: number; ambiguous: number; fields: number };
  return { keywords: Number(counts.keywords), ambiguous: Number(counts.ambiguous), fields: Number(counts.fields) };
}

/**
 * 분야 사전 배치의 한 번 실행량 [가정 — 데이터랩 호출 한도 수치는 미확인].
 * 분야 1개 = 인기검색어 최대 25쪽(500위) = 호출 최대 25번(+분야 조회 1번), 호출 간격 3초(lib/datalabCrawl.ts THROTTLE_MS).
 * 40분야 × 25쪽 ≈ 1,000호출 ≈ 50분. 트리는 한 번에 100분야까지 펼친다(≈5분).
 */
export const FIELD_DICTIONARY_BATCH = {
  fieldsPerRun: 40,
  pages: RANK_MAX_PAGES,
  freshDays: 7,
  treeNodesPerRun: 100,
  /** 3 = 대분류·중분류를 펼쳐 소분류까지 안다(소분류는 펼치지 않는다) */
  maxLevel: 3,
};

export interface FieldDictionaryBatchResult {
  tree: { visited: number; halted: string | null };
  ranks: { collected: number; keywords: number; failed: number; halted: string | null } | null;
  dictionary: { keywords: number; ambiguous: number; fields: number } | null;
  /** 차단·형식 변경 의심으로 멈췄으면 그 사유 */
  halted: string | null;
  note: string;
}

/**
 * 🔴 **분야 사전 배치** — 트리를 조금 펼치고(treeNodesPerRun), 500위를 안 받았거나 7일이 지난 분야를
 *    회당 fieldsPerRun 개까지 받고(한 번도 안 받은 분야 → 오래된 분야, 깊은 분야 먼저), 사전을 다시 만든다.
 *    트리·랭킹 어느 쪽이든 차단·형식 변경 의심이면 거기서 멈추고 사유를 돌려준다(다음 실행이 다시 시도한다).
 */
export async function runFieldDictionaryBatch(
  db: DatabaseSync,
  deps: DiscoveryDeps = defaultDiscoveryDeps,
  options: Partial<typeof FIELD_DICTIONARY_BATCH> = {},
): Promise<FieldDictionaryBatchResult> {
  const plan = { ...FIELD_DICTIONARY_BATCH, ...options };
  const now = deps.now();
  const tree = await syncCategoryTree(
    db,
    { maxNodes: plan.treeNodesPerRun, maxLevel: plan.maxLevel, freshHours: plan.freshDays * 24 },
    undefined,
    deps,
  );
  if (tree.halted) {
    return {
      tree: { visited: tree.visited, halted: tree.halted },
      ranks: null,
      dictionary: null,
      halted: tree.halted,
      note: `분야 사전 — 중단: ${tree.note}`,
    };
  }
  const targets = rankTargets(db, {
    snapshotDate: now.toISOString().slice(0, 10),
    limit: plan.fieldsPerRun,
    freshSince: new Date(now.getTime() - plan.freshDays * 86_400_000).toISOString(),
  });
  const ranks = await collectCategoryRanks(db, targets, undefined, deps, { pages: plan.pages });
  const dictionary = ranks.collected > 0 ? buildFieldDictionary(db, deps.now().toISOString()) : null;
  return {
    tree: { visited: tree.visited, halted: null },
    ranks: { collected: ranks.collected, keywords: ranks.keywords, failed: ranks.failed, halted: ranks.halted },
    dictionary,
    halted: ranks.halted,
    note:
      `분야 사전 — ${tree.note} · ${ranks.note}` +
      (dictionary
        ? ` · 사전 ${dictionary.keywords.toLocaleString("ko-KR")}개 키워드(분야 ${dictionary.fields.toLocaleString("ko-KR")}개, 애매 ${dictionary.ambiguous.toLocaleString("ko-KR")}개)`
        : " · 새로 받은 분야가 없어 사전은 그대로"),
  };
}

const BATCH_KEY = Symbol.for("kaibra.fieldDictionaryBatch");
const batchState = globalThis as unknown as Record<symbol, Promise<string> | undefined>;

/**
 * 분야 사전 배치를 한 번 건다. 이미 돌고 있으면 새로 걸지 않는다.
 * 🔴 지금은 부르는 곳이 없다(2026-09-25) — keyword_field 소비자가 없어 수집 끝 자동 호출(lib/collectionStart.ts)을 뺐다. 소비자 연결 시 배선.
 * 데이터 폴더의 sourcing.db 를 열어 쓰고, 결과·중단 사유를 한 줄 문장으로 돌려준다(호출자가 로그에 남긴다).
 */
export function startFieldDictionaryBatch(): Promise<string> {
  const running = batchState[BATCH_KEY];
  if (running) return Promise.resolve("분야 사전 — 이미 도는 중이라 새로 걸지 않았습니다");
  const job = (async () => {
    const dbPath = dataPath("sourcing.db");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA busy_timeout=5000");
      ensureSourcingSchema(db);
      return (await runFieldDictionaryBatch(db)).note;
    } finally {
      db.close();
    }
  })().finally(() => {
    batchState[BATCH_KEY] = undefined;
  });
  batchState[BATCH_KEY] = job;
  return job;
}
