import { loadCoupangCategoryTree } from "@/lib/sourcingCategoryTree";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface CategoryBranch {
  name: string;
  /** 중분류 — 각각 소분류 이름 목록을 갖는다(선택 단위는 이름 문자열) */
  children: { name: string; children: string[] }[];
}

/**
 * 수집 범위 선택기용 쿠팡 카테고리 계층(대분류 → 중분류 → 소분류 이름).
 * 선택값은 이름 문자열이고, 수집 필터(filterSeedsByFocus)가 경로 부분일치로 매칭한다 —
 * 대분류를 고르면 그 가지 전체가, 중분류를 고르면 그 아래만 걸린다.
 */
export async function GET() {
  try {
    const { tree, note } = await loadCoupangCategoryTree();
    const roots: CategoryBranch[] = [];
    for (const d1 of tree.child ?? []) {
      if (d1.status && d1.status !== "ACTIVE") continue;
      roots.push({
        name: d1.name,
        children: (d1.child ?? [])
          .filter((d2) => !d2.status || d2.status === "ACTIVE")
          .map((d2) => ({
            name: d2.name,
            children: (d2.child ?? [])
              .filter((d3) => !d3.status || d3.status === "ACTIVE")
              .map((d3) => d3.name),
          })),
      });
    }
    return Response.json({ ok: true, roots, note });
  } catch (error) {
    return Response.json({
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
