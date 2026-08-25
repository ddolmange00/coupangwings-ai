import Link from "next/link";
import { RefreshButton } from "@/app/RefreshControls";

/**
 * 소싱 상단 공통 크롬 — 제목·액션 버튼·탭 메뉴.
 *
 * 성격이 다른 화면(추천 후보 / 키워드 검색 / 변화 추세 / 카테고리)을 한 페이지에
 * 접어 넣지 않고 탭으로 분리한다(대표님 2026-08-17 — "접는 방식 말고 메뉴 목록으로").
 * 각 페이지가 active 를 명시한다 — 경로 추론으로 어긋나는 것보다 명시가 안전하다.
 */
export type SourcingTab = "picks" | "topics" | "keywords" | "trends" | "categories";

/**
 * 주제 탐색 탭은 키워드 검색 안의 "카테고리 탐색"으로 통합됐다(대표님 2026-08-26
 * "소주제가 따로따로 나오니 정신없다"). /sourcing/topics 는 리다이렉트만 남는다.
 */
const TABS: { key: SourcingTab; href: string; label: string }[] = [
  { key: "picks", href: "/sourcing", label: "추천 후보" },
  { key: "keywords", href: "/sourcing/keywords", label: "키워드 검색" },
  { key: "trends", href: "/sourcing/trends", label: "변화 추세" },
  { key: "categories", href: "/sourcing/categories", label: "카테고리 관리" },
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
          <h1 className="text-2xl font-semibold tracking-tight">소싱</h1>
          <p className="mt-1 text-sm text-neutral-500">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <a
            href="/api/price-compare/export"
            title="최신 스냅샷의 시장가 전체를 엑셀로 내려받습니다"
            className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800"
          >
            시장가 엑셀
          </a>
          <RefreshButton mode="collect" label="최신 수집" />
        </div>
      </div>

      <nav className="flex gap-1 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800">
        {TABS.map((tab) => (
          <Link
            key={tab.key}
            href={tab.href}
            className={`-mb-px whitespace-nowrap border-b-2 px-3.5 py-2 text-sm transition ${
              tab.key === active
                ? "border-neutral-900 font-semibold text-neutral-900 dark:border-white dark:text-white"
                : "border-transparent text-neutral-500 hover:border-neutral-300 hover:text-neutral-700 dark:hover:border-neutral-600 dark:hover:text-neutral-300"
            }`}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
