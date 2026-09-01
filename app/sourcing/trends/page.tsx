import SourcingChrome from "../SourcingTabs";
import BuzzPanel from "./BuzzPanel";
import LiveTrendPanel from "./LiveTrendPanel";

export const dynamic = "force-dynamic";

/**
 * 인기와 방향을 분리한다.
 * keyword_daily의 월간 검색량 추정치를 날짜끼리 빼는 계산은 값이 매일 동일해 추세 근거가
 * 아니므로 이 화면에서 사용하지 않는다. 변화 방향은 API HUB 12개월 시계열만 쓴다.
 */
export default function SourcingTrends() {
  return (
    <div className="space-y-8">
      <SourcingChrome
        active="trends"
        subtitle="현재 인기 순위와 12개월 상승·하락 방향을 분리해 유망 키워드를 발견합니다"
      />

      <section aria-labelledby="trend-reading" className="border-y border-[var(--border-subtle)] py-4">
        <h2 id="trend-reading" className="text-lg font-semibold">판정 기준</h2>
        <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <strong className="font-semibold text-[var(--accent-hover)]">인기</strong>
            <p className="mt-1 leading-5 text-[var(--text-secondary)]">지금 네이버 쇼핑 상위에 있는 절대 순위입니다.</p>
          </div>
          <div>
            <strong className="font-semibold text-[var(--accent-hover)]">상승 · 하락 · 안정</strong>
            <p className="mt-1 leading-5 text-[var(--text-secondary)]">최근 2개월을 이전 6개월과 비교한 공식 API HUB 방향입니다.</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="trend-sources">
        <div className="mb-4">
          <p className="text-sm font-medium text-[var(--accent-hover)]">외부 발견 신호</p>
          <h2 id="trend-sources" className="mt-1 text-lg font-semibold">인기 키워드와 실시간 후보</h2>
          <p className="mt-1 max-w-[70ch] text-sm leading-5 text-[var(--text-secondary)]">
            네이버는 쇼핑 수요와 12개월 방향, 구글은 이슈·시즌성 조기 신호로만 사용합니다.
          </p>
        </div>
        <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]">
          <BuzzPanel />
          <LiveTrendPanel />
        </div>
      </section>
    </div>
  );
}
