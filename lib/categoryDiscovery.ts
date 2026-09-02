import type { DatabaseSync } from "node:sqlite";
import { categoryNode as liveCategoryNode, categoryRanks as liveCategoryRanks } from "./datalabCrawl.ts";
import { DATALAB_CATEGORIES, type DatalabCategoryNode } from "./datalabCategories.ts";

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

type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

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
  ) => Promise<Result<{ category: string; date: string; rows: { rank: number; keyword: string }[] }>>;
  now: () => Date;
}

export const defaultDiscoveryDeps: DiscoveryDeps = {
  categoryNode: liveCategoryNode,
  categoryRanks: liveCategoryRanks,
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
): Promise<{ visited: number; stored: number; note: string }> {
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
    note:
      `분야 트리 — ${visited.toLocaleString("ko-KR")}개 조회, ${stored.toLocaleString("ko-KR")}개 적재` +
      (queue.length ? ` · 남은 분야 ${queue.length.toLocaleString("ko-KR")}개는 다음 실행에서` : "") +
      (failure ? ` · 첫 실패: ${failure}` : ""),
  };
}

/**
 * 랭킹 수집 대상 — **말단에 가까운 분야부터** 고른다.
 * 대분류 랭킹은 "텀블러·비데·금고"처럼 너무 넓어 상품 발굴에 쓰기 어렵다.
 * 오늘 이미 받은 분야는 제외해 같은 날 두 번 부르지 않는다.
 */
export function rankTargets(
  db: DatabaseSync,
  options: { roots?: string[]; snapshotDate: string; limit?: number } = { snapshotDate: "" },
): CategoryRow[] {
  const limit = options.limit ?? 100;
  const roots = options.roots?.length ? options.roots : null;
  const rows = db
    .prepare(
      `SELECT n.cid, n.pid, n.name, n.full_path, n.level, n.leaf, n.rank_available
       FROM category_node n
       WHERE n.rank_available = 1
         AND NOT EXISTS (
           SELECT 1 FROM datalab_rank r WHERE r.cid = n.cid AND r.snapshot_date = ?
         )
       ORDER BY n.level DESC, n.cid
       LIMIT ?`,
    )
    .all(options.snapshotDate, limit) as {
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
 * 저장은 categoryRanks 가 datalab_rank 에 이미 수행하므로 여기서는 순회와 집계만 맡는다.
 */
export async function collectCategoryRanks(
  db: DatabaseSync,
  targets: CategoryRow[],
  onProgress?: (progress: DiscoveryProgress) => void,
  deps: DiscoveryDeps = defaultDiscoveryDeps,
): Promise<{ collected: number; keywords: number; failed: number; note: string }> {
  let collected = 0;
  let keywords = 0;
  let failed = 0;
  let firstFailure: string | null = null;

  for (const [index, target] of targets.entries()) {
    onProgress?.({ phase: "ranks", done: index, total: targets.length, current: target.fullPath });
    const result = await deps.categoryRanks(target.cid);
    if (!result.ok) {
      failed += 1;
      firstFailure ??= `${target.name}: ${result.reason}`;
      continue;
    }
    collected += 1;
    keywords += result.data.rows.length;
  }

  return {
    collected,
    keywords,
    failed,
    note:
      `분야 인기검색어 — ${collected.toLocaleString("ko-KR")}개 분야에서 ${keywords.toLocaleString("ko-KR")}개 수집` +
      (failed ? ` · 실패 ${failed}개` : "") +
      (firstFailure ? ` · 첫 실패: ${firstFailure}` : ""),
  };
}

export interface DiscoveredKeyword {
  keyword: string;
  cid: string;
  categoryPath: string;
  rank: number;
  snapshotDate: string;
}

/**
 * 분야 랭킹으로 발굴된 키워드 — **소속이 확정된** 목록이다.
 * 같은 키워드가 여러 분야에 걸리면 순위가 높은 쪽(더 대표적인 분야)을 남긴다.
 */
export function discoveredKeywords(
  db: DatabaseSync,
  options: { snapshotDate: string; roots?: string[]; limit?: number },
): DiscoveredKeyword[] {
  const rows = db
    .prepare(
      `SELECT r.keyword, r.cid, r.category, r.rank, r.snapshot_date
       FROM datalab_rank r
       WHERE r.snapshot_date = ?
       ORDER BY r.rank ASC
       LIMIT ?`,
    )
    .all(options.snapshotDate, options.limit ?? 5_000) as {
    keyword: string;
    cid: string;
    category: string;
    rank: number;
    snapshot_date: string;
  }[];

  const best = new Map<string, DiscoveredKeyword>();
  for (const row of rows) {
    const existing = best.get(row.keyword);
    if (existing && existing.rank <= row.rank) continue;
    best.set(row.keyword, {
      keyword: row.keyword,
      cid: row.cid,
      categoryPath: row.category,
      rank: row.rank,
      snapshotDate: row.snapshot_date,
    });
  }
  return [...best.values()].sort((a, b) => a.rank - b.rank);
}
