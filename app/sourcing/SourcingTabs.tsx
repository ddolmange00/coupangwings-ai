import Link from "next/link";
import { RefreshButton } from "@/app/RefreshControls";

/**
 * 소싱 상단 공통 크롬 — 큰 업무 화면만 남긴다.
 * 추천 키워드는 오늘 추천에 포함하고, 키워드/상품 분석은 같은 문맥의 드로어로 연다.
 * 직접 검색·카테고리·조건·승인 대기처럼 독립 작업만 탭으로 둔다.
 */
export type SourcingTab = "picks" | "topics" | "keywords" | "categories" | "criteria" | "drafts";

/**
 * 주제 탐색 탭은 키워드 검색 안의 "카테고리 탐색"으로 통합됐다(대표님 2026-08-26
 * "소주제가 따로따로 나오니 정신없다"). /sourcing/topics 는 리다이렉트만 남는다.
 */
const TABS: { key: SourcingTab; href: string; label: string }[] = [
  { key: "picks", href: "/sourcing", label: "오늘 추천" },
  { key: "keywords", href: "/sourcing/keywords", label: "키워드 검색" },
  { key: "categories", href: "/sourcing/categories", label: "카테고리" },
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
          <h1 className="text-2xl font-semibold tracking-[-0.01em]">소싱</h1>
          <p className="mt-1 max-w-[70ch] text-sm leading-5 text-[var(--text-secondary)] dark:text-neutral-400">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <a
            href="/api/price-compare/export"
            title="최신 스냅샷의 시장가 전체를 엑셀로 내려받습니다"
            className="inline-flex min-h-11 items-center border-b border-neutral-300 px-2 py-2 text-sm hover:border-[var(--accent)] hover:text-[var(--accent)] dark:border-neutral-700"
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
