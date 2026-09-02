import assert from "node:assert/strict";
import test from "node:test";

import {
  DIFFERENT_IMAGE_MIN,
  SAME_IMAGE_MAX,
  compareProductImages,
  hammingDistance,
  hashImage,
  judgeImages,
} from "../lib/imageMatch.ts";

/** 단색 정사각형 PNG 를 만든다 — 외부 자산 없이 해시 성질을 확인하려는 것. */
async function solid(r: number, g: number, b: number): Promise<Buffer> {
  const { Jimp } = await import("jimp");
  const image = new Jimp({ width: 32, height: 32, color: 0x000000ff });
  for (let y = 0; y < 32; y += 1) {
    for (let x = 0; x < 32; x += 1) {
      // 좌우 밝기 기울기를 넣는다 — 단색이면 dHash 가 전부 0 이라 성질을 못 본다.
      const shade = Math.floor((x / 32) * 255);
      // >>> 0 이 없으면 <<24 가 음수 int32 가 되어 jimp 가 거부한다.
      const px =
        ((((Math.round((r * shade) / 255) << 24) >>> 0) +
          (Math.round((g * shade) / 255) << 16) +
          (Math.round((b * shade) / 255) << 8) +
          0xff) >>>
        0);
      image.setPixelColor(px, x, y);
    }
  }
  return image.getBuffer("image/png");
}

test("같은 그림은 크기가 달라도 해시가 같다 — 리사이즈 내성", async () => {
  // 실측(2026-09-02): 같은 상품 사진의 500px 판과 160px 판의 거리가 1 이었다.
  const { Jimp } = await import("jimp");
  const base = await solid(255, 120, 40);
  const big = await Jimp.read(base);
  const small = await Jimp.read(base);
  small.resize({ w: 12, h: 12 });

  const a = await hashImage(await big.getBuffer("image/png"));
  const b = await hashImage(await small.getBuffer("image/png"));
  assert.ok(a.ok && b.ok);
  if (!(a.ok && b.ok)) return;
  assert.ok(hammingDistance(a.hash, b.hash) <= SAME_IMAGE_MAX, "리사이즈로 판정이 뒤집히면 안 된다");
});

test("해시는 16진수 16자리(64비트)다", async () => {
  const r = await hashImage(await solid(10, 200, 90));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.match(r.hash, /^[0-9a-f]{16}$/);
});

test("판정은 세 갈래다 — 확실히 같음 / 보류 / 확실히 다름", () => {
  assert.equal(judgeImages("0000000000000000", "0000000000000000").verdict, "same");
  // 통설(≤10 유사)보다 조인다 — 느슨하면 같은 카테고리의 다른 제품이 통과한다.
  assert.ok(SAME_IMAGE_MAX < 10);
  assert.ok(DIFFERENT_IMAGE_MIN > SAME_IMAGE_MAX, "사이 구간이 있어야 '모른다'를 말할 수 있다");
  assert.equal(judgeImages("0000000000000000", "ffffffffffffffff").verdict, "different");
});

test("깨진 이미지는 '다르다'가 아니라 '못 읽었다'로 남는다", async () => {
  const r = await hashImage(Buffer.from("not an image"));
  assert.equal(r.ok, false);
});

test("한쪽 사진이 없으면 판정하지 않고 사유를 남긴다 — 멀쩡한 짝이 떨어지면 안 된다", async () => {
  const none = await compareProductImages(null, "https://x/y.jpg");
  assert.equal(none?.verdict, "unclear");
  assert.match(none?.reason ?? "", /도매 상품에 대표이미지가 없습니다/);

  const other = await compareProductImages("https://x/y.jpg", null);
  assert.match(other?.reason ?? "", /시장 상품에 대표이미지가 없습니다/);
});

test("이미지 조회가 실패해도 '다르다'로 단정하지 않는다", async () => {
  const r = await compareProductImages("https://a/1.jpg", "https://b/2.jpg", (async () =>
    new Response("", { status: 404 })) as unknown as typeof fetch);
  assert.equal(r?.verdict, "unclear");
  assert.match(r?.reason ?? "", /404/);
});
