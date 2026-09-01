import SourcingChrome from "../SourcingTabs";
import DirectPreviewCard from "./DirectPreviewCard";
import NaverCategoryExplorer from "./NaverCategoryExplorer";

export const dynamic = "force-dynamic";

interface SearchParams {
  q?: string;
  cid?: string;
}

/**
 * 네이버 쇼핑의 실제 분야 계보→분야별 인기 검색어→실상품 순서로 좁혀 간다.
 * 광고 연관어로 카테고리를 추정하지 않고, 가격은 마지막 실상품 행에서만 조회한다.
 */
export default async function SourcingKeywords({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const cid = sp.cid?.trim() || "0";
  const q = sp.q?.trim() ?? "";
  const subtitle = q
    ? `“${q}”의 네이버·쿠팡 실상품을 원문 가격 그대로 확인합니다`
    : "네이버 쇼핑의 실제 카테고리를 좁혀 가며 분야별 인기 검색어를 확인합니다";

  return (
    <div className="space-y-8">
      <SourcingChrome
        active="keywords"
        subtitle={subtitle}
      />

      <form
        action="/sourcing/keywords"
        method="get"
        role="search"
        className="flex max-w-2xl items-center gap-2"
      >
        <label htmlFor="sourcing-keyword" className="sr-only">
          상품 키워드 검색
        </label>
        <input
          id="sourcing-keyword"
          type="search"
          name="q"
          defaultValue={q}
          placeholder="등록 상품 검색 — 예: 원목 화장대, 캠핑 테이블"
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--foreground)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)]"
        />
        {cid !== "0" && <input type="hidden" name="cid" value={cid} />}
        <button
          type="submit"
          className="min-h-11 shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-base font-semibold text-white transition hover:bg-[var(--accent-hover)] active:translate-y-px"
        >
          실상품 검색
        </button>
      </form>

      {q ? (
        <DirectPreviewCard q={q} context={{ cid }} />
      ) : (
        <NaverCategoryExplorer initialCid={cid} />
      )}
    </div>
  );
}
