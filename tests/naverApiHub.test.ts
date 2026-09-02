import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 네트워크를 타지 않는다 — 호출부는 fetchImpl 을 주입받고, 장부는 임시 데이터 폴더에 쓴다.
 * (라이브 설치본의 datalab-usage.json 을 테스트가 갉아먹으면 실제 한도가 잘못 소진된다.)
 */
const ENV_KEYS = [
  "KAIBRA_DATA_DIR",
  "KAIBRA_CONFIG_DIR",
  "NAVER_SEARCH_CLIENT_ID",
  "NAVER_SEARCH_CLIENT_SECRET",
  "NCP_APIGW_API_KEY_ID",
  "NCP_APIGW_API_KEY",
] as const;

/**
 * 🔴 키는 process.env 가 아니라 **임시 .env 파일**로 넣는다. lib/env.ts 는 설정 파일의 mtime 이
 *    바뀔 때만 캐시를 버리는데, 파일이 없으면 mtime 이 0 으로 고정돼 앞 테스트의 키가 그대로
 *    남는다(실측: 키 없음 테스트가 앞 테스트의 키를 물려받아 통과해버렸다).
 *    실제 앱도 설정 파일에서 키를 읽으므로 이쪽이 실사용 경로와도 같다.
 */
async function withSandbox<T>(
  run: (mod: typeof import("../lib/naverApiHub.ts"), dir: string) => Promise<T>,
  envFile = "NAVER_SEARCH_CLIENT_ID=test-id\nNAVER_SEARCH_CLIENT_SECRET=test-secret\n",
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-apihub-"));
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const [key] of saved) delete process.env[key];
  process.env.KAIBRA_DATA_DIR = dir;
  process.env.KAIBRA_CONFIG_DIR = dir;
  fs.writeFileSync(path.join(dir, ".env"), envFile, "utf-8");
  try {
    const mod = (await import(
      `../lib/naverApiHub.ts?t=${Date.now()}-${Math.round(performance.now() * 1000)}`
    )) as typeof import("../lib/naverApiHub.ts");
    return await run(mod, dir);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("구 장부 형식의 이번 달 사용량은 트렌드 버킷으로 승계된다", async () => {
  await withSandbox(async (mod) => {
    const kept = mod.migrateLedger({ month: "2026-09", count: 1_234 }, "2026-09", "2026-09-02");
    assert.equal(kept.monthly.trend, 1_234, "같은 달이면 사용량을 이어받아야 한다");
    assert.equal(kept.monthly.search, 0);

    // 달이 바뀌면 리셋된다 — 지난달 사용량이 이번 달 한도를 먹으면 안 된다.
    const rolled = mod.migrateLedger({ month: "2026-08", count: 1_234 }, "2026-09", "2026-09-02");
    assert.equal(rolled.monthly.trend, 0);
  });
});

test("일 단위 사용량은 날짜가 바뀌면 리셋되고 월 단위는 유지된다", async () => {
  await withSandbox(async (mod) => {
    const saved = {
      month: "2026-09",
      day: "2026-09-01",
      monthly: { search: 500, trend: 10, shopping: 3 },
      daily: { search: 400, trend: 5, shopping: 1 },
    };
    const next = mod.migrateLedger(saved, "2026-09", "2026-09-02");
    assert.equal(next.monthly.search, 500, "월 사용량은 날짜가 바뀌어도 남는다");
    assert.equal(next.daily.search, 0, "일 사용량은 날짜가 바뀌면 0 이다");
  });
});

test("버킷마다 다른 한도를 적용한다 — 검색은 일 한도, 트렌드는 월 한도", async () => {
  await withSandbox(async (mod) => {
    const base = {
      month: "2026-09",
      day: "2026-09-02",
      monthly: { search: 0, trend: 44_999, shopping: 0 },
      daily: { search: 22_499, trend: 0, shopping: 0 },
    };
    assert.equal(mod.chargeable(base, "search", 1).ok, true);
    const overDaily = mod.chargeable(base, "search", 2);
    assert.equal(overDaily.ok, false);
    assert.match(overDaily.ok ? "" : overDaily.reason, /일 자체 한도/);

    assert.equal(mod.chargeable(base, "trend", 1).ok, true);
    const overMonthly = mod.chargeable(base, "trend", 2);
    assert.equal(overMonthly.ok, false);
    assert.match(overMonthly.ok ? "" : overMonthly.reason, /월 자체 한도/);
  });
});

test("검색 응답은 HTML 태그를 걷어내고 total 이 없으면 실패로 돌아온다", async () => {
  await withSandbox(async (mod) => {
    const parsed = mod.parseSearchResult({
      total: 520_935,
      items: [{ title: "<b>주방</b>장갑 추천", link: "https://x", description: "<b>실리콘</b> 장갑" }],
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.data.total, 520_935);
    assert.equal(parsed.data.items[0].title, "주방장갑 추천");
    assert.equal(parsed.data.items[0].description, "실리콘 장갑");

    // total 이 없으면 0 으로 때우지 않는다 — 0건과 미수집은 다른 정보다.
    assert.equal(mod.parseSearchResult({ items: [] }).ok, false);
  });
});

test("성인 검색어 판별은 0/1 만 받아들이고 다른 형식은 사유로 돌아온다", async () => {
  await withSandbox(async (mod) => {
    const adult = await mod.isAdultKeyword("성인용품", async () => jsonResponse({ adult: "1" }));
    assert.deepEqual(adult, { ok: true, data: true });

    const clean = await mod.isAdultKeyword("주방장갑", async () => jsonResponse({ adult: "0" }));
    assert.deepEqual(clean, { ok: true, data: false });

    const broken = await mod.isAdultKeyword("주방장갑", async () => jsonResponse({ adult: "maybe" }));
    assert.equal(broken.ok, false);
  });
});

test("검색 지문 — 채널 하나가 죽어도 나머지로 만들고 실패 사유를 남긴다", async () => {
  await withSandbox(async (mod) => {
    const totals: Record<string, number> = { blog: 461_000, cafearticle: 195_000, news: 41_000, image: 90_000 };
    const fingerprint = await mod.keywordFingerprint("말복", async (input) => {
      const url = String(input);
      if (url.includes("/image?")) return jsonResponse({ error: { message: "일시 오류" } }, 500);
      const channel = (["blog", "cafearticle", "news"] as const).find((c) => url.includes(`/${c}?`));
      return jsonResponse({ total: totals[channel ?? "blog"], items: [] });
    });
    assert.equal(fingerprint.ok, true);
    if (!fingerprint.ok) return;
    assert.equal(fingerprint.data.missing.length, 1, "죽은 채널은 사유로 남는다");
    assert.equal(fingerprint.data.missing[0].channel, "image");
    // 이미지가 빠졌으므로 분모도 세 채널만 — 빠진 채널을 0 으로 세면 뉴스 비중이 부풀려진다.
    const expected = 41_000 / (461_000 + 195_000 + 41_000);
    assert.ok(Math.abs(fingerprint.data.newsShare - expected) < 1e-9);
  });
});

test("뉴스 비중은 실측 표본에서 소싱 적합/부적합을 가른다", async () => {
  await withSandbox(async (mod) => {
    // 2026-09-02 실호출값. 임계는 잠정이지만 적합 < 부적합 순서는 유지돼야 한다.
    const 주방장갑 = mod.newsShareOf({ blog: 521_000, cafearticle: 135_000, news: 12_000, image: 690_000 });
    const 태풍 = mod.newsShareOf({ blog: 3_500_000, cafearticle: 2_100_000, news: 1_300_000, image: 4_200_000 });
    assert.ok(주방장갑 < 0.01, `상품어 뉴스 비중이 1% 미만이어야 한다 — 실제 ${주방장갑}`);
    assert.ok(태풍 > 0.05, `이슈어 뉴스 비중이 5%를 넘어야 한다 — 실제 ${태풍}`);
  });
});

test("분야 판정은 클릭 비중이 가장 큰 분야를 고르고, 데이터 없는 분야는 무시한다", async () => {
  await withSandbox(async (mod) => {
    const best = mod.pickCategory([
      { cid: "50000008", name: "생활/건강", series: { title: "발매트", data: [{ period: "2026-07-01", ratio: 0.1 }] } },
      { cid: "50000004", name: "가구/인테리어", series: { title: "발매트", data: [{ period: "2026-07-01", ratio: 88 }] } },
      { cid: "50000000", name: "패션의류", series: null },
    ]);
    assert.equal(best?.cid, "50000004");
    assert.equal(mod.pickCategory([{ cid: "1", name: "빈 분야", series: { title: "x", data: [] } }]), null);
  });
});

test("쇼핑인사이트 비교는 한 요청에 담긴다 — 분야를 나눠 부르지 않는다", async () => {
  await withSandbox(async (mod) => {
    const bodies: string[] = [];
    const result = await mod.shoppingCategoryTrends(
      [
        { name: "생활/건강", cid: "50000008" },
        { name: "패션의류", cid: "50000000" },
      ],
      { startDate: "2026-03-01", endDate: "2026-08-31", timeUnit: "month" },
      async (_input, init) => {
        bodies.push(String(init?.body ?? ""));
        return jsonResponse({
          results: [
            { title: "생활/건강", data: [{ period: "2026-08-01", ratio: 100 }] },
            { title: "패션의류", data: [{ period: "2026-08-01", ratio: 36.4 }] },
          ],
        });
      },
    );
    assert.equal(bodies.length, 1, "분야가 여러 개여도 요청은 한 번이어야 비교가 성립한다");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.data.map((r) => r.title),
      ["생활/건강", "패션의류"],
    );
  });
});

test("구 앱 키만 있어도 폴백해서 동작한다", async () => {
  await withSandbox(
    async (mod) => {
      const creds = mod.apiHubCredentials();
      assert.equal(creds.ok, true);
      if (!creds.ok) return;
      assert.equal(creds.data.id, "legacy-id", "신 키가 없으면 구 키로 폴백한다");
    },
    "NCP_APIGW_API_KEY_ID=legacy-id\nNCP_APIGW_API_KEY=legacy-secret\n",
  );
});

test("키가 없으면 네트워크를 때리지 않고 사유를 돌려준다", async () => {
  await withSandbox(
    async (mod) => {
      let called = 0;
      const result = await mod.searchChannel("blog", "주방장갑", 1, async () => {
        called += 1;
        return jsonResponse({ total: 1, items: [] });
      });
      assert.equal(called, 0, "키가 없으면 호출하지 않는다");
      assert.equal(result.ok, false);
      assert.match(result.ok ? "" : result.reason, /API HUB 키가 없습니다/);
    },
    "# 키 없음\n",
  );
});

test("진행 중인 달은 유행 계산에서 잘라낸다 — 안 그러면 전부 하락으로 판정된다", async () => {
  await withSandbox(async (mod) => {
    // 실측(2026-09-02): 마지막 포인트가 이틀치라 급락한다.
    const raw = [
      "2025-09-01", "2025-10-01", "2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01",
      "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01",
    ].map((period, i) => ({ period, ratio: [100, 87, 61, 59, 67, 52, 54, 52, 50, 48, 53, 52, 2][i] }));
    const now = new Date("2026-09-02T00:00:00.000Z");

    const trimmed = mod.dropPartialPeriod(raw, now);
    assert.equal(trimmed.length, 12, "이번 달 포인트가 빠져야 한다");
    assert.equal(trimmed.at(-1)!.period, "2026-08-01");

    const withPartial = mod.buzzOf({ keyword: "베개", data: raw }, new Date("2026-10-01T00:00:00.000Z"));
    const withoutPartial = mod.buzzOf({ keyword: "베개", data: raw }, now);
    assert.ok(
      withoutPartial.score! > withPartial.score!,
      `부분 달을 빼면 점수가 정상화돼야 한다 — 포함 ${withPartial.score} vs 제외 ${withoutPartial.score}`,
    );
    // 완결된 달만 보면 52·53 대 48~67 이라 "안정"에 가깝지 급락이 아니다.
    assert.ok(withoutPartial.score! > 0.8, `실제로는 안정 구간이다 — ${withoutPartial.score}`);

    // 지난달이 마지막이면 자르지 않는다.
    assert.equal(mod.dropPartialPeriod(raw, new Date("2026-10-05T00:00:00.000Z")).length, 13);
  });
});
