import type { ShopItem } from "./marketSearch.ts";

export const SHOP_CHANNELS = ["naver", "smartstore", "coupang", "other"] as const;
export type ShopChannel = (typeof SHOP_CHANNELS)[number];

export const SHOP_CHANNEL_LABEL: Record<ShopChannel, string> = {
  naver: "네이버쇼핑",
  smartstore: "스마트스토어",
  coupang: "쿠팡",
  other: "기타",
};

export interface CompareItem {
  platform: ShopChannel;
  title: string;
  price: number;
  mallName: string;
  link: string;
  productId: string;
}

export interface PlatformSummary {
  platform: ShopChannel;
  label: string;
  count: number;
  min: number;
  max: number;
  avg: number;
  median: number;
}

export interface SpreadsheetSheet {
  name: string;
  headers: string[];
  rows: Array<Array<string | number>>;
}

const SMARTSTORE_HINT =
  /smartstore\.naver\.com|스마트스토어|smart[\s_-]*store|brand\.naver\.com/i;
const COUPANG_HINT = /coupang\.com|쿠팡/i;

/** 상품 링크·몰 이름으로 판매 채널을 나눈다. 근거가 없으면 기타로 남긴다. */
export function classifyShopChannel(input: { mallName?: string; link?: string }): ShopChannel {
  const blob = `${input.mallName ?? ""}\n${input.link ?? ""}`;
  if (SMARTSTORE_HINT.test(blob)) return "smartstore";
  if (COUPANG_HINT.test(blob)) return "coupang";
  return "other";
}

export function isShopChannel(value: string): value is ShopChannel {
  return (SHOP_CHANNELS as readonly string[]).includes(value);
}

export function storedToCompareItem(row: {
  name: string;
  price: number;
  mall_name?: string;
  link?: string;
  product_id?: string;
  channel?: string;
}): CompareItem | null {
  const price = Number(row.price);
  if (!row.name || !Number.isFinite(price) || price <= 0) return null;
  const mallName = row.mall_name ?? "";
  const link = row.link ?? "";
  const tagged = row.channel ?? "";
  return {
    platform: isShopChannel(tagged) ? tagged : classifyShopChannel({ mallName, link }),
    title: row.name,
    price: Math.round(price),
    mallName,
    link,
    productId: row.product_id ?? "",
  };
}

export function toCompareItem(item: ShopItem): CompareItem | null {
  const price = Number(item.lowestPrice);
  if (!item.title || !Number.isFinite(price) || price <= 0) return null;
  return {
    platform: item.channel ?? classifyShopChannel(item),
    title: item.title,
    price: Math.round(price),
    mallName: item.mallName ?? "",
    link: item.link ?? "",
    productId: item.productId ?? "",
  };
}

function medianOf(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

export function summarizePlatforms(items: CompareItem[]): PlatformSummary[] {
  const groups = new Map<ShopChannel, number[]>();
  for (const item of items) {
    const prices = groups.get(item.platform) ?? [];
    prices.push(item.price);
    groups.set(item.platform, prices);
  }
  const order: ShopChannel[] = ["naver", "smartstore", "coupang", "other"];
  return order
    .filter((platform) => groups.has(platform))
    .map((platform) => {
      const prices = (groups.get(platform) ?? []).slice().sort((a, b) => a - b);
      const sum = prices.reduce((total, price) => total + price, 0);
      return {
        platform,
        label: SHOP_CHANNEL_LABEL[platform],
        count: prices.length,
        min: prices[0] ?? 0,
        max: prices.at(-1) ?? 0,
        avg: prices.length ? Math.round(sum / prices.length) : 0,
        median: medianOf(prices),
      };
    });
}

export function filterPriceBand(
  items: CompareItem[],
  minPrice = 5_000,
  maxPrice = 100_000,
): CompareItem[] {
  return items
    .filter((item) => item.price >= minPrice && item.price <= maxPrice)
    .slice()
    .sort((a, b) => a.price - b.price || a.title.localeCompare(b.title, "ko"));
}

function xmlEscape(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cellXml(value: string | number): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<Cell><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  return `<Cell><Data ss:Type="String">${xmlEscape(value)}</Data></Cell>`;
}

/** Excel이 바로 여는 SpreadsheetML. 의존성 없이 시트 여러 장을 만든다. */
export function toSpreadsheetXml(sheets: SpreadsheetSheet[]): string {
  const body = sheets
    .map((sheet) => {
      const name = xmlEscape(sheet.name.slice(0, 31) || "Sheet");
      const header = `<Row>${sheet.headers.map((header) => cellXml(header)).join("")}</Row>`;
      const rows = sheet.rows.map((row) => `<Row>${row.map((value) => cellXml(value)).join("")}</Row>`);
      return `<Worksheet ss:Name="${name}"><Table>${header}${rows.join("")}</Table></Worksheet>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
${body}
</Workbook>
`;
}

export function compareSheets(input: {
  keyword: string;
  summaries: PlatformSummary[];
  items: CompareItem[];
}): SpreadsheetSheet[] {
  const opportunities = filterPriceBand(input.items);
  const itemRows = (items: CompareItem[]) =>
    items.map((item) => [item.platform, item.title, item.price, item.mallName, item.link]);
  const byPlatform = (platform: ShopChannel) => input.items.filter((item) => item.platform === platform);
  const sheets: SpreadsheetSheet[] = [
    {
      name: "요약",
      headers: ["플랫폼", "상품수", "최저가", "최고가", "평균가", "중위값"],
      rows: input.summaries.map((row) => [row.label, row.count, row.min, row.max, row.avg, row.median]),
    },
  ];
  for (const platform of ["naver", "smartstore", "coupang"] as const) {
    const items = byPlatform(platform);
    if (!items.length) continue;
    sheets.push({
      name: `${input.keyword.slice(0, 10)}_${SHOP_CHANNEL_LABEL[platform]}`.slice(0, 31),
      headers: ["플랫폼", "상품명", "가격", "쇼핑몰", "링크"],
      rows: itemRows(items),
    });
  }
  if (opportunities.length) {
    sheets.push({
      name: "가격대_5천_10만",
      headers: ["플랫폼", "상품명", "가격", "쇼핑몰", "링크"],
      rows: itemRows(opportunities),
    });
  }
  return sheets;
}
