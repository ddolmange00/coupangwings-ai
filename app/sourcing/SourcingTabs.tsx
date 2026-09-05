import Link from "next/link";
import { RefreshButton } from "@/app/RefreshControls";

/**
 * 소싱 상단 공통 크롬 — 제목·액션 버튼·탭 메뉴.
 *
 * 성격이 다른 화면(추천 후보 / 키워드 검색 / 인기·추세 / 카테고리)을 한 페이지에
 * 접어 넣지 않고 탭으로 분리한다(대표님 2026-08-17 — "접는 방식 말고 메뉴 목록으로").
 * 각 페이지가 active 를 명시한다 — 경로 추론으로 어긋나는 것보다 명시가 안전하다.
 */
export type SourcingTab = "picks" | "topics" | "keywords" | "trends" | "categories" | "criteria" | "drafts";

/**
 * 주제 탐색 탭은 키워드 검색 안의 "카테고리 탐색"으로 통합됐다(대표님 2026-08-26
 * "소주제가 따로따로 나오니 정신없다"). /sourcing/topics 는 리다이렉트만 남는다.
 */
const TABS: { key: SourcingTab; href: string; label: string }[] = [
  { key: "picks", href: "/sourcing", label: "추천 후보" },
  { key: "keywords", href: "/sourcing/keywords", label: "키워드 검색" },
  { key: "trends", href: "/sourcing/trends", label: "인기·추세" },
  { key: "categories", href: "/sourcing/categories", label: "카테고리 관리" },
  // 조건은 자동 추출과 검색이 공유한다 — 한 자리에서 정해야 잣대가 갈라지지 않는다.
  { key: "criteria", href: "/sourcing/criteria", label: "소싱 조건" },
  // 매일 자동 소싱이 낸 상세페이지 초안 — 사람 승인이 여기서 일어난다(3층 사람 승인).
  { key: "drafts", href: "/sourcing/drafts", label: "승인 대기" },
];

export default function SourcingChrome({
  active,
  subtitle,
}: {
  active: SourcingTab;
  subtitle: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.01em]">소싱 탐색기</h1>
          <p className="mt-1 max-w-[70ch] text-base leading-6 text-[var(--text-secondary)] dark:text-neutral-400">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <a
            href="/api/price-compare/export"
            title="최신 스냅샷의 시장가 전체를 엑셀로 내려받습니다"
            className="inline-flex min-h-11 items-center rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800"
          >
            시장가 엑셀
          </a>
          <RefreshButton mode="collect" label="최신 수집" />
        </div>
      </div>

      <nav aria-label="소싱 메뉴" className="flex gap-1 overflow-x-auto border-b border-[var(--border-subtle)] dark:border-neutral-800">
        {TABS.map((tab) => (
          <Link
            key={tab.key}
            href={tab.href}
            className={`-mb-px inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 py-2 text-sm transition ${
              tab.key === active
                ? "border-[var(--accent)] font-semibold text-[var(--accent-hover)] dark:border-teal-400 dark:text-teal-300"
                : "border-transparent text-[var(--text-secondary)] hover:border-neutral-300 hover:text-neutral-800 dark:text-neutral-400 dark:hover:border-neutral-600 dark:hover:text-neutral-200"
            }`}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
