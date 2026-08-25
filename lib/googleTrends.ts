/**
 * 구글 트렌드 실시간 급상승 검색어(한국) — SNS·커뮤니티 유행의 상류 신호.
 *
 * 인스타·트위터 직접 크롤은 로그인 요구 + 강한 봇차단이라 넣는 즉시 죽는 기능이 된다
 * (계정 정지 리스크 포함). 유행은 결국 검색으로 흘러오므로 구글 트렌드 공식 RSS 를 쓴다 —
 * 무키·실측 검증(2026-08-17: geo=KR 정상 수신, title + approx_traffic).
 */

const RSS_URL = "https://trends.google.co.kr/trending/rss?geo=KR";
const CACHE_MS = 30 * 60 * 1000; // 급상승은 시간 단위로 변한다 — 30분 캐시

export interface GoogleTrendItem {
  keyword: string;
  /** "1000+" 같은 대략 검색량 문자열 — 구글이 주는 그대로(숫자로 가공하지 않는다) */
  traffic: string;
  /** 관련 뉴스 제목 — 왜 뜨는지의 맥락 */
  newsTitle: string | null;
}

type Result<T> = { ok: true; data: T } | { ok: false; reason: string };

const STATE_KEY = Symbol.for("kaibra.googleTrends");
interface TrendState {
  fetchedAt: number;
  items: GoogleTrendItem[];
}
const g = globalThis as unknown as Record<symbol, TrendState | undefined>;

function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** RSS <item> 블록에서 제목·트래픽·뉴스제목을 뽑는다 — 의존성 없이 정규식으로 충분한 구조다 */
export function parseTrendsRss(xml: string): GoogleTrendItem[] {
  const items: GoogleTrendItem[] = [];
  for (const block of xml.split("<item>").slice(1)) {
    const title = /<title>([\s\S]*?)<\/title>/.exec(block)?.[1]?.trim();
    if (!title) continue;
    const traffic = /<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/.exec(block)?.[1]?.trim();
    const news = /<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/.exec(block)?.[1]?.trim();
    items.push({
      keyword: decodeEntities(title),
      traffic: traffic ? decodeEntities(traffic) : "",
      newsTitle: news ? decodeEntities(news) : null,
    });
  }
  return items;
}

export async function googleTrendsKR(): Promise<Result<GoogleTrendItem[]>> {
  const state = g[STATE_KEY];
  if (state && Date.now() - state.fetchedAt < CACHE_MS) {
    return { ok: true, data: state.items };
  }
  let response: globalThis.Response;
  try {
    response = await fetch(RSS_URL, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return {
      ok: false,
      reason: `구글 트렌드 연결 실패 — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!response.ok) {
    return { ok: false, reason: `구글 트렌드 응답 ${response.status}` };
  }
  const items = parseTrendsRss(await response.text());
  if (items.length === 0) {
    return { ok: false, reason: "구글 트렌드 RSS 에서 항목을 읽지 못했습니다 — 형식이 바뀌었을 수 있습니다" };
  }
  g[STATE_KEY] = { fetchedAt: Date.now(), items };
  return { ok: true, data: items };
}
