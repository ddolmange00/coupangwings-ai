import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-cache-"));
process.env.KAIBRA_DATA_DIR = dir;
process.env.KAIBRA_CONFIG_DIR = dir;

const { TTL, pruneCache, readCache, withCache, writeCache } = await import("../lib/cache.ts");

test("캐시에 넣은 값을 그대로 되읽는다", () => {
  writeCache("t", "k1", { ok: true, n: 7 }, 60_000);
  assert.deepEqual(readCache("t", "k1"), { ok: true, n: 7 });
  assert.equal(readCache("t", "없는키"), null);
  // 이름공간이 다르면 다른 값이다 — 같은 키라도 섞이면 안 된다.
  assert.equal(readCache("다른공간", "k1"), null);
});

test("만료된 값은 안 읽힌다", () => {
  writeCache("t", "만료", { ok: true }, -1);
  assert.equal(readCache("t", "만료"), null);
});

test("실패는 캐시하지 않는다 — 일시적 차단이 TTL 동안 굳으면 안 된다", async () => {
  let calls = 0;
  const fail = async () => {
    calls += 1;
    return { ok: false as const, reason: "다나와 403" };
  };
  const a = await withCache("t", "실패건", TTL.offers, fail);
  const b = await withCache("t", "실패건", TTL.offers, fail);
  assert.equal(a.hit, false);
  assert.equal(b.hit, false, "실패를 캐시했다면 두 번째가 hit 이 된다");
  assert.equal(calls, 2, "실패는 매번 다시 시도해야 한다");
});

test("성공은 캐시하고 두 번째는 부르지 않는다", async () => {
  let calls = 0;
  const succeed = async () => {
    calls += 1;
    return { ok: true as const, data: calls };
  };
  const a = await withCache("t", "성공건", TTL.offers, succeed);
  const b = await withCache("t", "성공건", TTL.offers, succeed);
  assert.equal(a.hit, false);
  assert.equal(b.hit, true);
  assert.equal(calls, 1, "실측: 상세 52.4초 → 재방문 0.0초가 이 성질에서 나온다");
  assert.deepEqual(b.value, { ok: true, data: 1 });
});

test("TTL 은 값이 바뀌는 속도에 맞춘다", () => {
  // 사진은 URL 이 같으면 같은 그림이라 사실상 영구, 재고·가격은 짧게.
  assert.ok(TTL.imageHash > TTL.overseas);
  assert.ok(TTL.overseas > TTL.offers);
  assert.ok(TTL.offers > TTL.supplyDetail);
});

test("만료분을 치운다", () => {
  writeCache("t", "치울것", { ok: true }, -1);
  assert.ok(pruneCache() >= 1);
});
