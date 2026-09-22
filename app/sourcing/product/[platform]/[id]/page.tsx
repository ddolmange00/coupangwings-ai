import Link from "next/link";
import { isOverseasDiscoveryPlatform, isSourcePlatform } from "@/lib/multiSource";
import { sourceProductSnapshot } from "@/lib/multiSourceCache";
import ProductAnalysisWorkspace from "./ProductAnalysisWorkspace";
import OverseasDiscoveryWorkspace from "./OverseasDiscoveryWorkspace";

export const dynamic = "force-dynamic";

export default async function ProductAnalysisPage({
  params,
  searchParams,
}: {
  params: Promise<{ platform: string; id: string }>;
  searchParams: Promise<{ keyword?: string | string[] }>;
}) {
  const route = await params;
  const query = await searchParams;
  const keyword = (Array.isArray(query.keyword) ? query.keyword[0] : query.keyword)?.trim() ?? "";
  const snapshot = keyword && isSourcePlatform(route.platform)
    ? sourceProductSnapshot({ keyword, platform: route.platform, itemId: route.id })
    : null;

  if (!snapshot) {
    return (
      <section className="rounded-xl border border-[var(--border-subtle)] bg-white p-6">
        <p className="text-sm font-medium text-[var(--status-error)]">상품 스냅샷을 찾지 못했습니다</p>
        <h1 className="mt-2 text-xl font-semibold">검색 결과에서 상품을 다시 선택해 주십시오.</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">
          예전 설치본에서 수집한 결과이거나 캐시가 정리된 상품일 수 있습니다. 다시 검색하면 판매가·판매처·원문이 새 스냅샷으로 저장됩니다.
        </p>
        <Link href={keyword ? `/sourcing/keywords?q=${encodeURIComponent(keyword)}` : "/sourcing/keywords"} className="mt-5 inline-flex rounded-md bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--accent-hover)]">
          실상품 검색으로 돌아가기
        </Link>
      </section>
    );
  }

  if (isOverseasDiscoveryPlatform(snapshot.item.platform)) {
    return <OverseasDiscoveryWorkspace keyword={keyword} snapshot={snapshot} />;
  }
  return <ProductAnalysisWorkspace keyword={keyword} snapshot={snapshot} />;
}
