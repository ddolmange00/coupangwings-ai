import SourcingChrome from "../SourcingTabs";
import KeywordWorkbench from "./KeywordWorkbench";

export const dynamic = "force-dynamic";

interface SearchParams {
  q?: string;
  cid?: string;
}

/**
 * 키워드 작업대 — 직접 검색·분야 드릴다운·스냅샷 목록이 한 화면·한 공급 함수를 쓴다.
 *
 * 이전에는 DirectPreviewCard / NaverCategoryExplorer / KeywordOpportunityList 가
 * 각자 다른 API 를 불러 서로 다른 모양을 만들었다(실사 2026-09-02: 화면 4개 ·
 * keyword-preview / keyword-bids / datalab-rank / keyword-products). 데이터 계약을 먼저
 * 못 박고(lib/keywordResolve.ts) 공급을 /api/keywords/resolve 하나로 모은 뒤 화면을 합쳤다.
 *
 * 🔴 가격은 이 화면에 없다. 키워드에는 가격이 없기 때문이다 —
 *    매입가·판매가·마진은 상품을 고른 뒤 상품 화면에서 나온다.
 */
export default async function SourcingKeywords({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const cid = sp.cid?.trim() ?? "";

  return (
    <div className="space-y-6">
      <SourcingChrome
        active="keywords"
        subtitle="수요·경쟁·매입 가능성을 근거와 함께 보고, 팔 만한 키워드부터 좁혀 갑니다"
      />
      <KeywordWorkbench initialQuery={q} initialCid={cid} />
    </div>
  );
}
