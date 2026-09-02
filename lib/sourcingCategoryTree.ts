import fs from "node:fs";
import path from "node:path";
import { coupangGet, PATHS } from "./coupang.ts";
import { dataPath } from "./paths.ts";
import { parseCategoryTree, type CoupangCategoryNode } from "./sourcingSeeds.ts";

const CACHE_PATH = () => dataPath("coupang_categories.json");

export interface CategoryTreeResult {
  tree: CoupangCategoryNode;
  source: "live" | "cache";
  note: string | null;
}

function readCache(): CoupangCategoryNode {
  return parseCategoryTree(JSON.parse(fs.readFileSync(CACHE_PATH(), "utf-8")) as unknown);
}

function writeCache(tree: CoupangCategoryNode): void {
  const file = CACHE_PATH();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(tree)}\n`, "utf-8");
  fs.renameSync(temp, file);
}

/** 최신 전체 트리를 우선하고, 장애 때만 마지막으로 검증된 로컬 캐시를 쓴다. */
export async function loadCoupangCategoryTree(): Promise<CategoryTreeResult> {
  const live = await coupangGet<unknown>(PATHS.categories);
  if (live.ok) {
    const tree = parseCategoryTree(live.data);
    writeCache(tree);
    return { tree, source: "live", note: null };
  }

  try {
    const tree = readCache();
    return {
      tree,
      source: "cache",
      note: `쿠팡 카테고리 갱신 실패 — 마지막 정상 캐시 사용: ${live.reason}`,
    };
  } catch (cacheError) {
    throw new Error(
      `전체 카테고리를 불러오지 못했습니다 — 쿠팡 API: ${live.reason}; 캐시: ${
        cacheError instanceof Error ? cacheError.message : String(cacheError)
      }`,
    );
  }
}
