import { dbStatus, starredPortfolio } from "@/lib/db";
import Pipeline from "./Pipeline";
import SourcingChrome from "./SourcingTabs";
import WorkerPanel from "./WorkerPanel";
import PortfolioCard from "./topics/PortfolioCard";
import { portfolioVerdict } from "@/lib/topicStats";
import { cachedSync } from "@/lib/coupangCache";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

/**
 * 소싱 홈 = 추천 후보 하나만. 키워드 원자료·변화 추세·카테고리는 상단 탭의
 * 별도 페이지다(대표님 2026-08-17 — 한 화면에 다 박지 말고 성격별로 분리).
 */
export default async function Sourcing() {
  ensureSourcingDb();
  // 38만행 GROUP BY 라 캐시한다 — 수집이 끝나면 scope='sourcing' 으로 비워진다
  const db = cachedSync("sourcing:dbStatus", () => dbStatus()).data;
  // 스냅샷이 하나도 없을 수 있다 — undefined 를 그대로 찍지 않는다(적대 검수 B-16)
  const lastDay = db.exists ? db.days.at(-1)?.d : undefined;
  // 확정(★) 포트폴리오 집중도 — 주제 탐색 탭 통합으로 여기(확정의 소비처)로 옮겨왔다.
  const pfRes = cachedSync("sourcing:starredPortfolio", () => starredPortfolio()).data;
  const verdict = portfolioVerdict(pfRes.ok ? pfRes.data : []);

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="picks"
        subtitle={
          db.exists
            ? `팔 수 있는 상품부터 봅니다 · 최근 수집 ${lastDay ?? "없음"}`
            : (db.reason ?? "적재된 데이터가 없습니다")
        }
      />
      <WorkerPanel />
      <PortfolioCard topics={verdict.topics} total={verdict.total} warning={verdict.warning} />
      <Pipeline />
    </div>
  );
}
