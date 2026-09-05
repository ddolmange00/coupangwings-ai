import { NextRequest } from "next/server";
import { lookup } from "node:dns/promises";
import net from "node:net";

export const dynamic = "force-dynamic";

/**
 * 이미지 프록시 — 도매꾹 상세 이미지가 앱 화면에서 안 보이던 문제의 해결부.
 *
 * 🔴 원인: 상세 이미지를 `<img src="원본URL">` 로 직접 핫링크하면 공급 CDN 이
 *    Referer/UA 검사로 막거나 로드가 실패해도 화면에는 깨진 아이콘조차 안 남았다.
 *    서버가 브라우저 UA + 도매꾹 Referer 로 대신 받아 스트리밍한다.
 *
 * SSRF 가드: http(s) 만 허용하고, 호스트네임을 DNS 해석해 사설·루프백 대역이면 거부한다.
 * 이미지 Content-Type 만 통과시키고 15MB 를 넘으면 자른다.
 */
const MAX_BYTES = 15 * 1024 * 1024;

/**
 * 🔴 도매꾹 CDN 은 상세 이미지를 `Content-Type: application/octet-stream` 으로 준다
 *    (실측 2026-09-05: cdn1.domeggook.com …_img_760?hash= → octet-stream, 실제 바이트는 JPEG).
 *    헤더만 믿고 415 로 거부하면 승인대기 화면의 초안 사진이 전부 깨진다. 헤더가 이미지가 아니면 **바이트 서명**으로 판정한다.
 */
function sniffImageType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("latin1");
    if (brand.startsWith("avi")) return "image/avif";
    if (brand.startsWith("hei") || brand.startsWith("mif")) return "image/heif";
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) return "image/bmp";
  return null;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return (
      low === "::1" ||
      low.startsWith("fe80:") ||
      low.startsWith("fc") ||
      low.startsWith("fd") ||
      low.startsWith("::ffff:127.") ||
      low.startsWith("::ffff:10.") ||
      low.startsWith("::ffff:192.168.")
    );
  }
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4) return true;
  const [a, b] = parts;
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("u") ?? "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return new Response("잘못된 URL", { status: 400 });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return new Response("http(s)만 허용", { status: 400 });
  }
  try {
    const { address } = await lookup(url.hostname);
    if (isPrivateIp(address)) return new Response("내부 주소는 프록시하지 않습니다", { status: 403 });
  } catch {
    return new Response("호스트를 확인할 수 없습니다", { status: 502 });
  }

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        Referer: "https://domeggook.com/",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return new Response(`원본 응답 ${res.status}`, { status: 502 });
    const declared = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_BYTES) return new Response("이미지가 너무 큽니다", { status: 413 });
    const type = declared.startsWith("image/") ? declared : sniffImageType(buf);
    if (!type) {
      return new Response(`이미지가 아닙니다 (${declared || "content-type 없음"})`, { status: 415 });
    }
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": type,
        // 상세 이미지는 사실상 불변 — 하루 캐시로 재수집 왕복을 없앤다
        "Cache-Control": "public, max-age=86400, immutable",
      },
    });
  } catch (e) {
    return new Response(`가져오기 실패 — ${e instanceof Error ? e.message : String(e)}`, {
      status: 502,
    });
  }
}
