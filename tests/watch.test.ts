import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";
import type { Result, SupplyDetail } from "../lib/domeggook.ts";

/**
 * 확장자 없는 상대 import(`./paths`)를 쓰는 모듈(lib/db.ts · lib/listings.ts)을
 * node ESM 이 그대로는 못 읽는다. 소비자 계약(watchAlerts)까지 검증해야 하므로
 * 해석 훅으로 `.ts` 를 보태 준다 — 앱 번들(Next)은 이 훅 없이도 해석한다.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".")) return nextResolve(`${specifier}.ts`, context);
      throw error;
    }
  },
});

function detailOf(overrides: Partial<SupplyDetail>): Result<SupplyDetail> {
  return {
    ok: true,
    data: {
      no: "9999",
      title: "테스트 상품",
      shippingFee: 3_000,
      shippingBearer: "C",
      priceDome: 5_000,
      priceSupply: 6_000,
      priceDomeTiers: [],
      priceSupplyTiers: [],
      supplyUnit: 1,
      domeUnit: 1,
      resaleMinimum: 9_000,
      returnShippingFee: 3_000,
      inventory: 10,
      domeMoq: 1,
      country: "국산",
      countryRaw: "국산",
      countryName: "국산",
      manufacturer: "",
      model: "",
      thumbOriginal: "",
      imageReusable: true,
      hasSafetyCert: false,
      categoryPath: [],
      optionCount: 1,
      sellerType: "",
      categoryCode: "",
      ...overrides,
    } as SupplyDetail,
  };
}

test("품절 경보는 적재되고, 같은 사유로 두 번 쌓이지 않으며, 화면이 그것을 읽는다", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-watch-"));
  const previous = process.env.KAIBRA_DATA_DIR;
  process.env.KAIBRA_DATA_DIR = temporary;
  try {
    fs.writeFileSync(
      path.join(temporary, "listings.json"),
      JSON.stringify([
        {
          coupang_product_id: "P-1",
          dome_no: "1111",
          market: "supply",
          name: "재고 없는 상품",
          registered_at: "2026-08-10T00:00:00.000Z",
          supplyPrice: 6_000,
        },
        {
          coupang_product_id: "P-2",
          dome_no: "2222",
          market: "supply",
          name: "정상 상품",
          registered_at: "2026-08-10T00:00:00.000Z",
        },
      ]),
      "utf-8",
    );

    const stamp = Date.now();
    const watch = await import(`../lib/watch.ts?test=${stamp}`);
    const db = await import(`../lib/db.ts?test=${stamp}`);

    const calls: string[] = [];
    const fetchDetail = async (no: string): Promise<Result<SupplyDetail>> => {
      calls.push(no);
      return no === "1111"
        ? detailOf({ no, inventory: 0, priceSupply: 7_500 })
        : detailOf({ no, inventory: 25 });
    };

    // ① 재고 0 → 경보 적재(품절 + 매입가 인상 두 사유)
    const first = await watch.runListingWatch({ fetchDetail, throttleMs: 0 });
    assert.equal(first.checked, 2, "등록 상품 2건을 모두 조회한다");
    assert.equal(first.skipped, 0);
    assert.equal(first.alerts, 2, "품절 1건 + 매입가 인상 1건");
    assert.deepEqual(calls, ["1111", "2222"]);

    // ② 같은 사유의 미해소 경보는 재실행해도 중복 적재하지 않는다
    const second = await watch.runListingWatch({ fetchDetail, throttleMs: 0 });
    assert.equal(second.checked, 2);
    assert.equal(second.alerts, 0, "동일 상품·동일 사유는 중복 INSERT 하지 않는다");

    // ③ 🔴 소비자 계약 — 화면(app/products/page.tsx)이 쓰는 watchAlerts() 가 실제로 읽어낸다
    const read = db.watchAlerts(20);
    assert.equal(read.ok, true, read.ok ? "" : read.reason);
    const rows = read.ok ? read.data : [];
    assert.equal(rows.length, 2);
    const kinds = rows.map((r: { kind: string }) => r.kind).sort();
    assert.deepEqual(kinds, ["price_up", "soldout"]);
    const soldout = rows.find((r: { kind: string }) => r.kind === "soldout");
    assert.equal(soldout?.dome_no, "1111");
    assert.equal(soldout?.coupang_product_id, "P-1");
    assert.equal(soldout?.resolved, 0);
    assert.match(String(soldout?.detail), /재고 0개/);
    assert.ok(soldout?.created_at, "created_at 이 비어 있으면 화면 정렬이 깨진다");

    // ④ 재입고·가격 원복 → 열린 경보를 닫는다. 해소 경로가 없으면 한 번 뜬 경보가
    //    영구 빨간불로 남아 사용자가 경보 자체를 무시하게 된다(거짓위안의 반대 방향).
    const restocked = async (no: string): Promise<Result<SupplyDetail>> =>
      no === "1111"
        ? detailOf({ no, inventory: 30, priceSupply: 6_000 })
        : detailOf({ no, inventory: 25 });
    const third = await watch.runListingWatch({ fetchDetail: restocked, throttleMs: 0 });
    assert.equal(third.alerts, 0);
    assert.equal(third.resolved, 2, "품절 + 매입가 인상 경보가 모두 닫힌다");
    const after = db.watchAlerts(20);
    const openLeft = (after.ok ? after.data : []).filter(
      (r: { resolved: number }) => !r.resolved,
    );
    assert.equal(openLeft.length, 0, "해소 후 열린 경보가 남아 있으면 안 된다");
  } finally {
    if (previous === undefined) delete process.env.KAIBRA_DATA_DIR;
    else process.env.KAIBRA_DATA_DIR = previous;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test("통신 실패는 '상품 사라짐'이 아니라 건너뜀으로 센다", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-watch-skip-"));
  const previous = process.env.KAIBRA_DATA_DIR;
  process.env.KAIBRA_DATA_DIR = temporary;
  try {
    const watch = await import(`../lib/watch.ts?test=${Date.now()}-skip`);
    const result = await watch.runListingWatch({
      throttleMs: 0,
      listings: [
        {
          coupang_product_id: "P-9",
          dome_no: "3333",
          market: "supply",
          name: "조회 불가(통신)",
          registered_at: "2026-08-10T00:00:00.000Z",
        },
        {
          coupang_product_id: "P-10",
          dome_no: "4444",
          market: "supply",
          name: "조회 불가(쿼터)",
          registered_at: "2026-08-10T00:00:00.000Z",
        },
      ],
      // 도매꾹은 쿼터 초과·일시 오류도 HTTP 200 + errors 로 돌려준다(lib/domeggook.ts:136).
      // 어느 쪽 실패든 '상품 사라짐' 경보로 승격하면 안 된다.
      fetchDetail: async (no: string) =>
        no === "3333"
          ? {
              ok: false as const,
              status: null,
              reason: "DOMEGGOOK_API_KEY 가 .env 에 없습니다",
            }
          : {
              ok: false as const,
              status: 200,
              reason: "ERR-QUOTA 일일 사용량을 초과했습니다",
            },
    });
    assert.equal(result.alerts, 0, "통신·쿼터 문제로 사망 경보를 띄우지 않는다");
    assert.equal(result.skipped, 2);
    assert.match(String(result.reason), /DOMEGGOOK_API_KEY/);
    assert.match(String(result.reason), /ERR-QUOTA/);
  } finally {
    if (previous === undefined) delete process.env.KAIBRA_DATA_DIR;
    else process.env.KAIBRA_DATA_DIR = previous;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test("🔴 매입가 인상은 원가 단일 기준(purchaseCost)으로 잰다 — 사입은 MOQ 구간가, 원가를 못 정하면 판정하지 않고 사유를 남긴다", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kaibra-watch-cost-"));
  const previous = process.env.KAIBRA_DATA_DIR;
  process.env.KAIBRA_DATA_DIR = temporary;
  try {
    const watch = await import(`../lib/watch.ts?test=${Date.now()}-cost`);
    const listing = (dome_no: string, market: string, supplyPrice: number) => ({
      coupang_product_id: `P-${dome_no}`, dome_no, market, name: dome_no, registered_at: "2026-09-24T00:00:00.000Z", supplyPrice,
      supplyPriceBasis: "purchaseCost" as const,
    });
    // 기준 표시 없는 옛 등록분 — 기준가가 사입 1구간가(priceDome)로 잰 값이다
    const legacy = (dome_no: string, supplyPrice: number) => ({
      coupang_product_id: `P-${dome_no}`, dome_no, market: "dome", name: dome_no, registered_at: "2026-09-01T00:00:00.000Z", supplyPrice,
    });
    const result = await watch.runListingWatch({
      throttleMs: 0,
      listings: [
        // 사입 기준가 5,100(MOQ 50 구간가) — 단일가 5,500 이 아니라 구간가로 비교해야 인상이 아니다
        listing("5001", "dome", 5_100),
        // 사입 기준가 5,099 — 지금 원가 5,100 은 1원 인상
        listing("5002", "dome", 5_099),
        // 위탁 구매 단위 2 — 원가 미확인이라 인상도 원복도 판정하지 않는다
        listing("5003", "supply", 1_000),
        // 옛 등록분 기준가 5,500(당시 priceDome) → 지금 priceDome 5,800 = 인상. 새 기준(MOQ 구간가 5,400)으로 재면 인상이 가려진다
        legacy("5004", 5_500),
      ],
      fetchDetail: async (no: string) =>
        no === "5003"
          ? detailOf({ no, supplyUnit: 2, priceSupply: 9_000 })
          : no === "5004"
            ? detailOf({ no, priceDome: 5_800, domeMoq: 50, priceDomeTiers: [{ qty: 1, price: 5_800 }, { qty: 50, price: 5_400 }] })
            : detailOf({ no, priceDome: 5_500, domeMoq: 50, priceDomeTiers: [{ qty: 1, price: 5_500 }, { qty: 50, price: 5_100 }] }),
    });
    assert.equal(result.checked, 4);
    assert.equal(result.skipped, 0, "조회는 됐다 — 건너뜀이 아니다");
    assert.equal(result.alerts, 2, "5002(새 기준 1원 인상)·5004(옛 기준 priceDome 인상)");
    assert.match(String(result.reason), /매입가 인상을 판정하지 못한 상품 1건 — 5003: 원가 미확인 — 위탁\(도매매\) 구매 단위가 2개입니다/);
  } finally {
    if (previous === undefined) delete process.env.KAIBRA_DATA_DIR;
    else process.env.KAIBRA_DATA_DIR = previous;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test("🔴 옵션 등록 상품 — 옵션별 품절·숨김·판매 중지·사라짐·이름 바뀜·추가금 인상을 가른다(상품 전체 재고가 남아도)", async () => {
  const { optionWatch } = await import(`../lib/watch.ts?test=${Date.now()}-options`);
  const linked = [
    { key: "00", label: "블루", itemName: "블루", addPrice: 0 },
    { key: "01", label: "화이트", itemName: "화이트", addPrice: 0 },
    { key: "02", label: "핑크", itemName: "핑크", addPrice: 0 },
    { key: "03", label: "그린", itemName: "그린" },
    { key: "04", label: "네이비", itemName: "네이비", addPrice: 0 },
  ];
  const item = (key: string, label: string, over: Record<string, unknown> = {}) => ({ key, values: [label], label, addPrice: 0, stock: 100, sellable: true, hidden: false, ...over });
  const r = optionWatch(linked, {
    optionsError: null,
    options: {
      sets: [{ name: "색상", values: [] }],
      items: [item("00", "블루", { stock: 0 }), item("01", "화이트", { hidden: true }), item("02", "퍼플"), item("03", "그린", { addPrice: 500 }), item("04", "네이비", { addPrice: 300 })],
    },
  });
  assert.deepEqual(r.soldout, ["블루 — 재고 0", "화이트 — 공급사가 숨김"]);
  const ended = optionWatch([linked[1]], { optionsError: null, options: { sets: [{ name: "색상", values: [] }], items: [item("01", "화이트", { hidden: true, ended: true })] } });
  assert.deepEqual(ended.soldout, ["화이트 — 공급사가 판매종료"], "판매종료(hid 1)는 숨김과 다른 까닭으로 알린다");
  assert.deepEqual(r.changed, ["핑크(02) → 지금 '퍼플'"]);
  assert.deepEqual(r.priceUp, ["네이비 추가금 0원 → 300원"], "등록 때 추가금을 모르는 옛 기록(그린)은 비교하지 않는다");
  assert.equal(optionWatch(linked, { optionsError: "JSON 형식 오류", options: null }).error, "JSON 형식 오류", "못 읽으면 판정하지 않는다");
  assert.deepEqual(optionWatch(linked, { optionsError: null, options: null }).changed.length, 5, "옵션이 통째로 사라지면 전부 변경");
});
