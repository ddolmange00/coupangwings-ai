/**
 * 쿠팡 **대표이미지·상세 이미지 주소** 검사 — 등록 직전(create)과 등록 재료(prepare)가 같이 쓴다.
 *
 * 근거(2026-10-01 확인):
 *  - 쿠팡 상품 생성 API 문서 images: "square image under 3MB in JPG and PNG format (min 500 x 500px, max 5000 x 5000px)" —
 *    어기면 쿠팡이 받지 않는다 → **막는다**(problems).
 *  - 쿠팡 대표이미지 가이드: 흰 배경 · 실제 판매 상품만 · 텍스트·로고·워터마크 금지 → 흰 배경은 픽셀로 **경고**(warnings),
 *    글자·로고는 비전 판독(lib/imageClaims.ts)이 본다. 흰 배경은 카테고리마다 예외가 있어 막지 않는다.
 *  - 상세 HTML 의 사진은 쿠팡이 가져가지 않고 **그 주소를 그대로** 띄운다(문서 예시가 외부 CDN 주소) —
 *    http 주소는 https 쿠팡 화면에서 브라우저가 https 로 바꿔 부르거나 막는다. https 로 열리면 https 주소로 바꾸고,
 *    안 열리는 사진은 빼고 사유를 남긴다(깨진 사진이 상세페이지에 남지 않게).
 *
 * 🔴 판정(judgeHero·judgeDetailImage)은 순수 함수, 받아오기(inspectHero·checkDetailImages)는 그 입력을 만드는 일만 한다.
 */

export const HERO_MIN_PX = 500;
export const HERO_MAX_PX = 5000;
export const HERO_MAX_BYTES = 3 * 1024 * 1024;
/** 정사각형 허용 오차 — 가로·세로가 이 비율 이상 다르면 정사각형이 아니다 [가정: 1~2px 인코딩 차이를 봐준다] */
export const SQUARE_TOLERANCE = 0.01;
/** 테두리 픽셀 중 흰색(각 채널 ≥ 240) 비율이 이 아래면 흰 배경이 아니라고 경고 [가정] */
export const WHITE_BORDER_MIN = 0.8;

export interface HeroFacts {
  width: number;
  height: number;
  bytes: number;
  /** sharp metadata.format — jpeg · png · webp · gif … */
  format: string;
  /** 테두리(바깥 2%) 픽셀 중 흰색 비율 0~1. 못 쟀으면 null */
  whiteBorder: number | null;
}

export interface HeroCheck {
  url: string;
  facts: HeroFacts | null;
  /** 이대로면 쿠팡이 받지 않는다 — 등록을 막는다 */
  problems: string[];
  /** 가이드 위반 소지 — 사람이 보고 판단한다 */
  warnings: string[];
}

export function judgeHero(f: HeroFacts): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!["jpeg", "jpg", "png"].includes(f.format)) problems.push(`형식 ${f.format.toUpperCase()} — 쿠팡 대표이미지는 JPG·PNG만 받습니다`);
  if (f.bytes > HERO_MAX_BYTES) problems.push(`${(f.bytes / 1024 / 1024).toFixed(1)}MB — 3MB 이하여야 합니다`);
  const side = Math.min(f.width, f.height);
  if (side < HERO_MIN_PX) problems.push(`${f.width}×${f.height}px — 최소 ${HERO_MIN_PX}×${HERO_MIN_PX}px 이상이어야 합니다`);
  if (Math.max(f.width, f.height) > HERO_MAX_PX) problems.push(`${f.width}×${f.height}px — 최대 ${HERO_MAX_PX}px 입니다`);
  if (Math.abs(f.width - f.height) > Math.max(f.width, f.height) * SQUARE_TOLERANCE) {
    problems.push(`${f.width}×${f.height}px — 쿠팡 대표이미지는 정사각형이어야 합니다`);
  }
  // 권장 1000px 경고는 두지 않는다 — 도매꾹 대표이미지 원본이 거의 다 760×760 이라(실측 2026-10-01, 25건 중 24건) 매번 뜨는 잡음이다
  if (f.whiteBorder !== null && f.whiteBorder < WHITE_BORDER_MIN) {
    warnings.push(`배경이 흰색이 아닙니다(테두리 흰색 ${Math.round(f.whiteBorder * 100)}%) — 쿠팡 대표이미지 가이드는 흰 배경입니다`);
  }
  return { problems, warnings };
}

/** 테두리 흰색 비율 — raw RGB(A) 버퍼에서 바깥 2% 띠만 센다 */
export function whiteBorderRatio(data: Uint8Array, width: number, height: number, channels: number): number {
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.02));
  let white = 0;
  let total = 0;
  for (let y = 0; y < height; y++) {
    const edgeRow = y < band || y >= height - band;
    for (let x = 0; x < width; x++) {
      if (!edgeRow && x >= band && x < width - band) continue;
      const i = (y * width + x) * channels;
      total++;
      if (data[i]! >= 240 && data[i + 1]! >= 240 && data[i + 2]! >= 240) white++;
    }
  }
  return total ? white / total : 0;
}

const UA = { "User-Agent": "Mozilla/5.0" };

async function fetchBytes(url: string, timeoutMs = 20_000): Promise<Buffer> {
  const res = await fetch(url, { headers: UA, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** 대표이미지를 받아 재고 판정한다. 받지 못하면 그것이 곧 문제다(쿠팡도 못 받는다). */
export async function inspectHero(url: string | null | undefined): Promise<HeroCheck> {
  const u = (url ?? "").trim();
  if (!u) return { url: "", facts: null, problems: ["대표이미지가 없습니다"], warnings: [] };
  let buf: Buffer;
  try {
    buf = await fetchBytes(u);
  } catch (error) {
    return { url: u, facts: null, problems: [`대표이미지를 받지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`], warnings: [] };
  }
  try {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(buf).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    let whiteBorder: number | null = null;
    try {
      // 테두리 판정은 작게 줄여서 — 비율만 보면 된다
      const small = await sharp(buf).resize({ width: 200, height: 200, fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      whiteBorder = whiteBorderRatio(small.data, small.info.width, small.info.height, small.info.channels);
    } catch {
      whiteBorder = null;
    }
    const facts: HeroFacts = { width, height, bytes: buf.length, format: meta.format ?? "unknown", whiteBorder };
    return { url: u, facts, ...judgeHero(facts) };
  } catch (error) {
    return { url: u, facts: null, problems: [`대표이미지를 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`], warnings: [] };
  }
}

export interface DetailImageCheck {
  /** 상세페이지에 실을 주소(http 가 https 로 열리면 https 로 바꾼 것) */
  kept: string[];
  /** 뺀 것과 이유 */
  dropped: { url: string; why: string }[];
  /** https 로 바꾼 수 */
  upgraded: number;
}

async function reachable(url: string): Promise<boolean> {
  for (const method of ["HEAD", "GET"] as const) {
    try {
      const res = await fetch(url, { method, headers: UA, cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(10_000) });
      // GET 은 몸통을 버린다 — 열리는지만 본다
      if (method === "GET") await res.body?.cancel();
      if (res.ok) return true;
      if (method === "HEAD" && res.status !== 405 && res.status !== 403) return false;
    } catch {
      if (method === "GET") return false;
    }
  }
  return false;
}

/**
 * 상세 사진 주소 점검 — https 로 열리면 https 로, http 로만 열리면 빼고(쿠팡 https 화면에서 깨질 수 있다), 안 열리면 뺀다.
 * @param probe 시험용 주입(기본 = 실제 요청)
 */
export async function checkDetailImages(
  urls: string[],
  probe: (url: string) => Promise<boolean> = reachable,
): Promise<DetailImageCheck> {
  const results = await Promise.all(
    urls.map(async (url) => {
      if (/^https:\/\//i.test(url)) return (await probe(url)) ? { url, keep: url } : { url, why: "주소가 열리지 않습니다(공급사가 지웠거나 외부 접근을 막음)" };
      if (/^http:\/\//i.test(url)) {
        const secure = url.replace(/^http:/i, "https:");
        if (await probe(secure)) return { url, keep: secure, upgraded: true };
        return { url, why: "http 로만 열리는 주소 — 쿠팡(https) 화면에서 사진이 깨질 수 있어 뺐습니다" };
      }
      return { url, why: "http(s) 주소가 아닙니다" };
    }),
  );
  const kept: string[] = [];
  const dropped: { url: string; why: string }[] = [];
  let upgraded = 0;
  for (const r of results) {
    if ("keep" in r && r.keep) {
      kept.push(r.keep);
      if ("upgraded" in r && r.upgraded) upgraded++;
    } else if ("why" in r && r.why) dropped.push({ url: r.url, why: r.why });
  }
  return { kept, dropped, upgraded };
}
