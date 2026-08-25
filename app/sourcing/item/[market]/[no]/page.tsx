import Link from "next/link";
import { productByNo } from "@/lib/db";
import ItemPanel from "./ItemPanel";
import { ensureSourcingDb } from "@/lib/sourcingCollector";

export const dynamic = "force-dynamic";

/**
 * 상품 상세 — 소싱의 **종착점**.
 *
 * 🔴 대표님 방향(2026-08-03): "핵심은 그 제품이야. 그 제품의 원가, 판매가, 마진이 핵심."
 *    카테고리 > 소주제 > 키워드 는 여기 오기 위한 경로이고, 결정은 이 화면에서 난다.
 */
export default async function ItemDetail({
  params,
}: {
  params: Promise<{ market: string; no: string }>;
}) {
  ensureSourcingDb();
  // ⚠️ params 는 퍼센트 인코딩된 채로 온다(실측) — 안전 디코드
  const p = await params;
  const market = safeDecode(p.market) === "dome" ? "dome" : "supply";
  const no = safeDecode(p.no);

  // 저장된 대조 이력(있으면 먼저 보여주고, 버튼은 "다시 대조"가 된다)
  const saved = productByNo(no);
  const history = saved.ok ? saved.data : [];
  const latest = history[0] ?? null;
  const keyword = (latest as { keyword?: string } | null)?.keyword ?? null;


  return (
    <div className="space-y-6">
      <div>
        {/* 브레드크럼 — 카테고리 > 소주제 > 키워드 > 상품 경로 감각 */}
        <nav className="flex flex-wrap items-center gap-1 text-xs text-neutral-500">
          <Link href="/sourcing" className="hover:underline">
            소싱 탐색기
          </Link>
          {keyword && (
            <>
              <span className="text-neutral-300">›</span>
              <Link href={`/sourcing/${encodeURIComponent(keyword)}`} className="hover:underline">
                {keyword}
              </Link>
            </>
          )}
          <span className="text-neutral-300">›</span>
          <span className="text-neutral-700 dark:text-neutral-300">상품 {no}</span>
        </nav>

        <h1 className="mt-1.5 text-2xl font-semibold tracking-tight">
          {latest?.name ?? `도매꾹 상품 ${no}`}
        </h1>
        <p className="mt-1 text-sm text-neutral-500">
          {market === "dome" ? "사입 (도매꾹)" : "위탁 (도매매)"} · 상품번호 {no}
          {!saved.ok && ` · 저장분 조회 실패: ${saved.reason}`}
        </p>
      </div>

      <ItemPanel
        no={no}
        market={market}
        keyword={keyword}
        saved={
          latest
            ? {
                name: latest.name,
                cost: latest.cost,
                market_source: latest.market_source,
                market_name: latest.market_name,
                market_price: latest.market_price,
                similarity: latest.similarity,
                verdict: latest.verdict,
                verdict_note: latest.verdict_note,
                margin: latest.margin,
                margin_rate: latest.margin_rate,
                matched_date: latest.matched_date,
              }
            : null
        }
      />
    </div>
  );
}

/** 잘못된 escape 로 500 이 나지 않게 — 실패하면 원문 그대로 */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
