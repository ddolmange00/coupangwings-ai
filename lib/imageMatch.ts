import { Jimp } from "jimp";
import { readCache, writeCache, TTL } from "./cache.ts";

/**
 * 대표이미지 대조 — 같은 상품인지를 **제목이 아니라 그림으로** 판정한다.
 *
 * 🔴 왜 필요한가: 제목 유사도로는 못 가른다. 실측(2026-09-02)에서 매입 3,500원짜리 도매
 *    상품에 16,700원짜리 시장 상품(유사도 0.46)이 붙어 "마진 48.9%"가 나왔다. 4.8배는
 *    같은 물건의 유통 배수가 아니다. 사람은 사진 두 장을 나란히 놓으면 1초에 아는데
 *    기계는 못 했다 — 이 파일이 그 자리를 메운다.
 *
 * 방법은 **dHash(difference hash)** 다. 파일이 같은지가 아니라 **그림이 같은지**를 본다:
 *   리사이즈·재인코딩·워터마크·약한 크롭에도 살아남고, 다른 물건이면 확실히 벌어진다.
 *   (바이트 해시는 무용지물이었다 — 판매자마다 리사이즈해 올려 전부 달랐다.)
 *
 * 🔴 이건 **보조 증거이지 확정이 아니다.** 도매 사진을 판매자가 그대로 재사용하는 관행 때문에
 *    잘 맞지만, 반대로 공급사가 같으면 **다른 규격·색상도 같은 사진**을 쓴다.
 *    그래서 이미지가 맞아도 규격은 사람이 원문에서 확인해야 한다.
 */

/** dHash 한 변의 크기. 9×8 픽셀을 비교해 64비트를 만든다. */
const HASH_SIDE = 8;
const FETCH_TIMEOUT_MS = 15_000;
/** 이미지 한 장의 상한 — 상세 페이지 원본이 수 MB 로 오는 경우가 있다. */
const MAX_BYTES = 8 * 1024 * 1024;

export type ImageHash = string;

export type HashResult = { ok: true; hash: ImageHash } | { ok: false; reason: string };

/**
 * 그림의 **가로 방향 밝기 변화**를 64비트로 요약한다.
 *
 * 절대 밝기가 아니라 이웃 픽셀과의 대소만 담으므로 밝기·대비·JPEG 압축 차이에 둔감하다.
 */
export async function hashImage(bytes: Buffer | Uint8Array): Promise<HashResult> {
  try {
    const image = await Jimp.read(Buffer.from(bytes));
    // 가로를 한 칸 더 잡아야 이웃과의 차이를 8개 만들 수 있다.
    image.resize({ w: HASH_SIDE + 1, h: HASH_SIDE }).greyscale();

    let bits = "";
    for (let y = 0; y < HASH_SIDE; y += 1) {
      for (let x = 0; x < HASH_SIDE; x += 1) {
        const left = image.getPixelColor(x, y) >>> 24;
        const right = image.getPixelColor(x + 1, y) >>> 24;
        bits += left > right ? "1" : "0";
      }
    }
    // 16진수 16자리로 줄여 저장·비교를 싸게 한다.
    let hex = "";
    for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return { ok: true, hash: hex };
  } catch (error) {
    return { ok: false, reason: `이미지를 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * URL 에서 받아 해시까지. 실패는 사유로 남긴다 — 사진이 없다고 상세가 죽지는 않는다.
 *
 * 🔴 같은 URL 이면 같은 그림이므로 해시를 오래 캐시한다. 상세를 다시 열 때
 *    사진 두 장을 다시 내려받을 이유가 없다(장당 16~65KB · 왕복 0.5초).
 */
export async function hashImageUrl(
  url: string,
  fetchImpl: typeof fetch = fetch,
  cache: { read: (key: string) => HashResult | null; write: (key: string, value: HashResult) => void } | null = defaultHashCache(),
): Promise<HashResult> {
  const hit = cache?.read(url);
  if (hit) return hit;
  const fresh = await fetchAndHash(url, fetchImpl);
  // 실패는 캐시하지 않는다 — 일시적 404 가 30일 굳으면 안 된다.
  if (fresh.ok) cache?.write(url, fresh);
  return fresh;
}

/** 기본 캐시는 sqlite. 테스트는 null 을 넘겨 끈다. */
function defaultHashCache() {
  return {
    read: (key: string): HashResult | null => readCache<HashResult>("image-hash", key),
    write: (key: string, value: HashResult) => writeCache("image-hash", key, value, TTL.imageHash),
  };
}

async function fetchAndHash(url: string, fetchImpl: typeof fetch): Promise<HashResult> {
  if (!url) return { ok: false, reason: "이미지 주소가 없습니다" };
  // 다나와가 프로토콜 없는 주소를 준다(//img.danawa.com/…).
  const absolute = url.startsWith("//") ? `https:${url}` : url;
  try {
    const response = await fetchImpl(absolute, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return { ok: false, reason: `이미지 조회 실패 (${response.status})` };
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_BYTES) return { ok: false, reason: "이미지가 너무 큽니다" };
    if (buffer.length < 100) return { ok: false, reason: "이미지가 비어 있습니다" };
    return hashImage(buffer);
  } catch (error) {
    return { ok: false, reason: `이미지 요청 실패 — ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** 두 해시가 다른 비트 수(0~64). 작을수록 같은 그림이다. */
export function hammingDistance(a: ImageHash, b: ImageHash): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    let xor = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (xor) {
      distance += xor & 1;
      xor >>= 1;
    }
  }
  return distance;
}

/**
 * 같은 그림으로 보는 거리 상한.
 *
 * 🔴 dHash 통설은 "≤10 이면 유사"지만 그건 **중복 사진 찾기** 기준이고, 우리는
 *    상품 판정이라 더 조여야 한다. 느슨하면 같은 카테고리의 다른 제품이 통과한다
 *    — 그게 애초에 우리가 고치려던 병이다. 실측 표본이 쌓이면 여기서 다시 뽑는다.
 */
export const SAME_IMAGE_MAX = 6;
/** 이 위는 확실히 다른 그림이다. 사이 구간은 "판단 보류". */
export const DIFFERENT_IMAGE_MIN = 16;

export type ImageVerdict = "same" | "unclear" | "different";

export function judgeImages(a: ImageHash, b: ImageHash): { distance: number; verdict: ImageVerdict } {
  const distance = hammingDistance(a, b);
  return {
    distance,
    verdict: distance <= SAME_IMAGE_MAX ? "same" : distance >= DIFFERENT_IMAGE_MIN ? "different" : "unclear",
  };
}

export interface ImageComparison {
  distance: number;
  verdict: ImageVerdict;
  /** 못 비교했으면 그 이유. 비교했으면 null */
  reason: string | null;
}

/**
 * 두 상품 사진을 받아 비교한다. 한쪽이라도 못 읽으면 **판정하지 않고 사유를 남긴다** —
 * 못 본 것을 "다르다"로 적으면 멀쩡한 짝이 떨어진다.
 */
export async function compareProductImages(
  supplyImage: string | null,
  marketImage: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ImageComparison | null> {
  if (!supplyImage || !marketImage) {
    return {
      distance: Number.NaN,
      verdict: "unclear",
      reason: !supplyImage && !marketImage
        ? "양쪽 다 대표이미지가 없습니다"
        : !supplyImage
          ? "도매 상품에 대표이미지가 없습니다"
          : "시장 상품에 대표이미지가 없습니다",
    };
  }
  const [a, b] = await Promise.all([
    hashImageUrl(supplyImage, fetchImpl),
    hashImageUrl(marketImage, fetchImpl),
  ]);
  if (!a.ok || !b.ok) {
    return {
      distance: Number.NaN,
      verdict: "unclear",
      reason: [a.ok ? null : `도매 사진 — ${a.reason}`, b.ok ? null : `시장 사진 — ${b.reason}`]
        .filter(Boolean)
        .join(" · "),
    };
  }
  return { ...judgeImages(a.hash, b.hash), reason: null };
}
