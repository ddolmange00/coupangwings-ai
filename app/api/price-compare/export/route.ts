import { NextRequest } from "next/server";
import { coupangPrices } from "@/lib/exa";
import { latestMarketItems, latestSnapshotMarketItems } from "@/lib/db";
import { shopItems } from "@/lib/marketSearch";
import {
  compareSheets,
  storedToCompareItem,
  summarizePlatforms,
  toCompareItem,
  toSpreadsheetXml,
  type CompareItem,
  type SpreadsheetSheet,
} from "@/lib/priceCompare";

export const dynamic = "force-dynamic";

function ymd(date = new Date()): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
}

function fileResponse(filename: string, xml: string) {
  return new Response(xml, {
    headers: {
      "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

async function liveItems(keyword: string): Promise<CompareItem[]> {
  const [market, coupang] = await Promise.all([shopItems(keyword, 40), coupangPrices(keyword)]);
  const items: CompareItem[] = [];
  if (market.ok) {
    for (const item of market.data.items) {
      const compared = toCompareItem(item);
      if (compared) items.push(compared);
    }
  }
  if (coupang.ok) {
    for (const item of coupang.data) {
      if (item.priceKrw == null || item.priceKrw <= 0) continue;
      items.push({
        platform: "coupang",
        title: item.name,
        price: item.priceKrw,
        mallName: "쿠팡",
        link: item.url ?? "",
        productId: "",
      });
    }
  }
  return items;
}

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim();
  if (keyword) {
    let items = await liveItems(keyword);
    if (items.length === 0) {
      const stored = latestMarketItems(keyword);
      items = stored.ok
        ? stored.data.map(storedToCompareItem).filter((item): item is CompareItem => item != null)
        : [];
    }
    if (items.length === 0) {
      return Response.json({ ok: false, reason: "내보낼 가격이 없습니다" }, { status: 404 });
    }
    const xml = toSpreadsheetXml(
      compareSheets({ keyword, summaries: summarizePlatforms(items), items }),
    );
    return fileResponse(`sourcing_${ymd()}_${encodeURIComponent(keyword)}.xls`, xml);
  }

  const stored = latestSnapshotMarketItems();
  if (!stored.ok) {
    return Response.json({ ok: false, reason: stored.reason }, { status: 500 });
  }
  if (!stored.data.snapshot_date || stored.data.items.length === 0) {
    return fileResponse(
      `sourcing_${ymd()}.xls`,
      toSpreadsheetXml([
        {
          name: "안내",
          headers: ["상태"],
          rows: [["저장된 시장가 스냅샷이 없습니다. 소싱 화면에서 최신 수집을 먼저 실행하십시오."]],
        },
      ]),
    );
  }

  const byKeyword = new Map<string, CompareItem[]>();
  for (const row of stored.data.items) {
    const item = storedToCompareItem(row);
    if (!item) continue;
    const list = byKeyword.get(row.keyword) ?? [];
    list.push(item);
    byKeyword.set(row.keyword, list);
  }
  const summaryRows: Array<Array<string | number>> = [];
  for (const [word, list] of byKeyword) {
    for (const summary of summarizePlatforms(list)) {
      summaryRows.push([
        word,
        summary.label,
        summary.count,
        summary.min,
        summary.max,
        summary.avg,
        summary.median,
      ]);
    }
  }
  const sheets: SpreadsheetSheet[] = [
    {
      name: "요약",
      headers: ["키워드", "플랫폼", "상품수", "최저가", "최고가", "평균가", "중위값"],
      rows: summaryRows,
    },
    {
      name: "전체",
      headers: ["키워드", "플랫폼", "상품명", "가격", "쇼핑몰", "링크"],
      rows: stored.data.items.map((row) => {
        const item = storedToCompareItem(row);
        return [
          row.keyword,
          item?.platform ?? "",
          row.name,
          row.price,
          row.mall_name,
          row.link,
        ];
      }),
    },
  ];
  return fileResponse(`sourcing_${stored.data.snapshot_date.replaceAll("-", "")}.xls`, toSpreadsheetXml(sheets));
}
