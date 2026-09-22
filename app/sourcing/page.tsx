import { dbStatus, starredPortfolio } from "@/lib/db";
import Pipeline from "./Pipeline";
import SourcingChrome from "./SourcingTabs";
import WorkerPanel from "./WorkerPanel";
import PortfolioCard from "./topics/PortfolioCard";
import KeywordRecommendations from "./KeywordRecommendations";
import { portfolioVerdict } from "@/lib/topicStats";
import { cachedSync } from "@/lib/coupangCache";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

/**
 * 소싱 홈 = 오늘 추천 작업대.
 * 추천 키워드를 여기서 바로 보고, 분석은 드로어에서 열며 상품 모니터까지 같은 문맥을 유지한다.
 * 직접 키워드 검색과 카테고리 관리는 별도 진입점으로 남기되 분석 페이지를 따로 늘리지 않는다.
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
      <KeywordRecommendations />
      <PortfolioCard topics={verdict.topics} total={verdict.total} warning={verdict.warning} />
      <Pipeline />
    </div>
  );
}
