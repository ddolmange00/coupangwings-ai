import { DatabaseSync } from "node:sqlite";
import SourcingChrome from "../SourcingTabs";
import CriteriaWorkbench from "./CriteriaWorkbench";
import { dataPath } from "@/lib/paths";

export const dynamic = "force-dynamic";

/**
 * 소싱 조건 — 자동 추출과 검색이 **같은 잣대**를 쓰는 자리.
 *
 * 조건이 코드 상수로 박혀 있던 것을 여기로 꺼냈다. 자동 기본값(마진 25%·등급 A·근거 사진)은
 * 실측이 아니라 **사업 판단**이라 대표님이 바꿔야 하고, 그래서 화면에 그대로 노출한다.
 */
function sampleKeywords(): string[] {
  // 조건을 시험해 볼 키워드 — 도매 매물이 실제로 있는 것만 고른다(빈 화면에 조건을 걸어봐야 소용없다).
  try {
    const db = new DatabaseSync(dataPath("sourcing.db"), { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT keyword FROM supply_daily
           WHERE supply_count > 0 AND min_cost > 0
             AND snapshot_date = (SELECT MAX(snapshot_date) FROM supply_daily WHERE supply_count > 0)
           GROUP BY keyword ORDER BY supply_count DESC LIMIT 12`,
        )
        .all() as unknown as { keyword: string }[];
      return rows.map((r) => r.keyword);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export default async function SourcingCriteriaPage() {
  const keywords = sampleKeywords();
  return (
    <div className="space-y-6">
      <SourcingChrome
        active="criteria"
        subtitle="자동 추출과 검색이 같은 잣대를 씁니다 — 조건을 움직이면 무엇이 막고 있는지 바로 보입니다"
      />
      {keywords.length === 0 ? (
        <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--text-secondary)]">
          조건을 시험할 키워드가 없습니다 — 도매 매물이 수집된 키워드가 아직 없습니다.
          먼저 소싱 수집을 한 번 돌리십시오.
        </p>
      ) : (
        <CriteriaWorkbench keywords={keywords} />
      )}
    </div>
  );
}
