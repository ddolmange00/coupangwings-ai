import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "./paths.ts";
import { ensureSourcingSchema } from "./sourcingSchema.ts";
import { activeListings, listingsFileIssue, type Listing } from "./listings.ts";
import { supplyDetail, type Market, type Result, type SupplyDetail } from "./domeggook.ts";
import { purchaseCost } from "./margin.ts";

/**
 * 등록 상품 감시 워처 — `watch_alert` 의 **생산자**.
 *
 * 🔴 여기가 없던 동안 화면(app/products/page.tsx)은 "등록 상품이 생기면 자동 감시합니다"라고
 *    안내하면서 아무도 감시하지 않았다. 테이블에 쓰는 코드가 리포지토리에 0건이었다.
 *    품절은 위탁 1번 사망원인이라(SOURCING-REPORT §4-1) 이 배선이 곧 경보의 실체다.
 *
 * 입력  = data/listings.json(lib/listings.ts, 등록 성공 시 적재)
 * 출력  = sourcing.db 의 watch_alert (소비: lib/db.ts:watchAlerts)
 */

/** 도매꾹 상세 조회 1회 — 테스트가 주입할 수 있게 시그니처로 노출한다. */
export type FetchDetail = (no: string, market: Market) => Promise<Result<SupplyDetail>>;

export interface WatchOptions {
  fetchDetail?: FetchDetail;
  /** 도매꾹 연속 호출 간격. 0 이면 대기 없음(테스트용) */
  throttleMs?: number;
  listings?: Listing[];
}

export interface WatchRunResult {
  /** 상세 조회까지 실제로 마친 상품 수 */
  checked: number;
  /** 이번 실행에서 새로 적재한 경보 수 */
  alerts: number;
  /** 조건이 해소돼 이번 실행에서 닫은 경보 수(재입고·가격 원복 등) */
  resolved: number;
  /** 조회를 건너뛴 상품 수(상품번호 없음 · 조회 실패) */
  skipped: number;
  /** 건너뛴 사유 요약 — 조용히 0건으로 넘기지 않는다 */
  reason?: string;
}

/**
 * 기준가가 붙기 전 등록분도 있으므로 옵셔널로 다룬다(lib/listings.ts 확장 예정 필드).
 * supplyPriceBasis = 기준가를 잰 원가 기준. "purchaseCost" = lib/margin.ts purchaseCost(해당 시장·최소 주문 수량 구간가, 2026-09-24~).
 * 없으면 그 전 등록분 = 옛 기준(위탁 priceSupply · 사입 1구간가 priceDome).
 */
type WatchListing = Listing & { supplyPrice?: number; shipFee?: number; supplyPriceBasis?: "purchaseCost" };

/**
 * 기준가와 **같은 기준**의 현재 원가.
 * 🔴 사입 원가 기준이 1구간가(priceDome) → 최소 주문 수량 구간가로 바뀌었다. 옛 등록분(priceDome 기준가)을 새 기준으로 재면
 *    구간 할인만큼 인상이 가려지고, 열린 인상 경보가 "원복"으로 잘못 닫힌다 — 기준 없는 옛 등록분은 옛 기준으로 잰다.
 */
function currentCost(listing: WatchListing, data: SupplyDetail, market: Market): { ok: true; cost: number } | { ok: false; reason: string } {
  if (listing.supplyPriceBasis === "purchaseCost") return purchaseCost(data, market);
  const legacy = market === "dome" ? data.priceDome : data.priceSupply;
  return legacy > 0
    ? { ok: true, cost: legacy }
    : { ok: false, reason: `원가 미확인 — 도매꾹 상세에 ${market === "dome" ? "사입 단일가(priceDome)" : "위탁 공급가(priceSupply)"}가 없습니다(등록 때 기준가와 같은 옛 기준으로 비교)` };
}

/**
 * 옵션 등록 상품(쿠팡 아이템 여러 개)의 옵션별 상태 — 등록 때 고른 옵션(listing.options)을 지금 도매꾹 옵션과 대조한다.
 * 🔴 상품 전체 재고가 남아도 한 옵션이 품절이면 그 쿠팡 아이템 주문은 발주할 수 없다(위탁 사망 1번 원인과 같은 경로).
 * - soldout: 재고 0 · 판매종료·숨김 · 이 시장 판매 중지
 * - changed: 키가 사라졌거나 같은 키의 이름이 바뀜(공급사가 옵션을 고쳐 번호가 다른 옵션을 가리킨다 — 발주 연결이 깨졌다)
 * - priceUp: 옵션 추가금이 등록 때보다 오름(등록 때 추가금을 모르는 옛 기록은 비교하지 않는다)
 * 옵션 원본을 못 읽으면 error — 판정하지 않는다(열린 경보를 닫지도 않는다).
 */
export function optionWatch(
  linked: NonNullable<Listing["options"]>,
  data: Pick<SupplyDetail, "options" | "optionsError">,
): { soldout: string[]; changed: string[]; priceUp: string[]; error: string | null } {
  if (data.optionsError) return { soldout: [], changed: [], priceUp: [], error: data.optionsError };
  const byKey = new Map((data.options?.items ?? []).map((it) => [it.key, it]));
  const soldout: string[] = [];
  const changed: string[] = [];
  const priceUp: string[] = [];
  for (const o of linked) {
    const now = byKey.get(o.key);
    if (!now) {
      changed.push(`${o.label}(${o.key}) — 도매꾹에서 사라짐`);
      continue;
    }
    if (now.label !== o.label) {
      changed.push(`${o.label}(${o.key}) → 지금 '${now.label}'`);
      continue;
    }
    if (now.stock <= 0 || now.hidden || !now.sellable) {
      soldout.push(`${o.label} — ${now.stock <= 0 ? "재고 0" : now.hidden ? (now.ended ? "공급사가 판매종료" : "공급사가 숨김") : "이 시장 판매 중지"}`);
    }
    if (typeof o.addPrice === "number" && now.addPrice > o.addPrice) {
      priceUp.push(`${o.label} 추가금 ${o.addPrice.toLocaleString("ko-KR")}원 → ${now.addPrice.toLocaleString("ko-KR")}원`);
    }
  }
  return { soldout, changed, priceUp, error: null };
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function openWrite(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

function toMarket(value: string): Market {
  return value === "dome" ? "dome" : "supply";
}

export async function runListingWatch(options: WatchOptions = {}): Promise<WatchRunResult> {
  const fetchDetail = options.fetchDetail ?? supplyDetail;
  const throttleMs = options.throttleMs ?? 400;
  const listings = (options.listings ?? activeListings()) as WatchListing[];
  if (listings.length === 0) {
    // 빈 배열이 "등록 없음"인지 "장부 파일 손상"인지 구분한다 — 손상을 정상으로 위장하지 않는다
    const issue = options.listings ? null : listingsFileIssue();
    return {
      checked: 0,
      alerts: 0,
      resolved: 0,
      skipped: 0,
      reason: issue ?? "등록된 상품이 없습니다 — 상품을 등록하면 감시가 시작됩니다",
    };
  }

  const db = openWrite();
  try {
    // 같은 상품·같은 사유의 **미해소** 경보가 이미 있으면 다시 쌓지 않는다.
    const openAlert = db.prepare(
      `SELECT 1 FROM watch_alert WHERE dome_no=? AND kind=? AND COALESCE(resolved,0)=0 LIMIT 1`,
    );
    const insert = db.prepare(
      `INSERT INTO watch_alert(created_at, coupang_product_id, dome_no, kind, detail, resolved)
       VALUES(?, ?, ?, ?, ?, 0)`,
    );
    // 🔴 경보 해소 — 조건이 풀렸는데 닫지 않으면 한 번 뜬 경보가 영구히 빨간불로 남는다
    //    (재입고돼도 '품절' 표시 지속 → 사용자가 경보를 무시하게 되는 것이 최악의 결말).
    const resolveOpen = db.prepare(
      `UPDATE watch_alert SET resolved=1 WHERE dome_no=? AND kind=? AND COALESCE(resolved,0)=0`,
    );

    let checked = 0;
    let alerts = 0;
    let resolved = 0;
    let skipped = 0;
    const skipNotes: string[] = [];
    // 원가를 정하지 못해 매입가 인상을 판정하지 못한 상품 — 조회는 됐으므로 skipped 가 아니다
    let priceUnchecked = 0;
    const priceNotes: string[] = [];
    // 옵션 원본을 못 읽어 옵션별 상태를 판정하지 못한 옵션 등록 상품
    const optionNotes: string[] = [];

    const raise = (listing: WatchListing, kind: string, detail: string) => {
      if (openAlert.get(listing.dome_no, kind)) return;
      insert.run(
        new Date().toISOString(),
        listing.coupang_product_id || null,
        listing.dome_no,
        kind,
        detail,
      );
      alerts += 1;
    };
    const clear = (listing: WatchListing, kind: string) => {
      const r = resolveOpen.run(listing.dome_no, kind);
      resolved += Number(r.changes ?? 0);
    };

    for (let index = 0; index < listings.length; index += 1) {
      const listing = listings[index];
      if (!listing?.dome_no) {
        skipped += 1;
        if (skipNotes.length < 5) skipNotes.push(`${listing?.coupang_product_id ?? "?"}: 도매꾹 상품번호 없음`);
        continue;
      }
      const market = toMarket(listing.market);
      const detail = await fetchDetail(listing.dome_no, market);

      if (!detail.ok) {
        // ⚠️ 조회 실패는 전부 "건너뜀"이다 — '상품 사라짐(gone)' 경보로 승격하지 않는다.
        //    도매꾹은 쿼터 초과·일시 오류도 HTTP 200 + errors 로 돌려주므로(lib/domeggook.ts:136)
        //    실패 status 만으로는 "상품이 없다"를 확정할 수 없다(dcode 의미 미확인).
        //    잘못 승격하면 쿼터 초과 난 날 전 상품에 사망 경보가 뜬다. 사유는 요약으로 올린다.
        skipped += 1;
        if (skipNotes.length < 5) {
          skipNotes.push(
            `${listing.dome_no}: ${detail.status === null ? "통신 실패" : `조회 실패(${detail.status})`} — ${detail.reason}`,
          );
        }
      } else {
        checked += 1;
        const data = detail.data;
        // 조회가 다시 되면 '상품 사라짐' 잔여 경보(과거 적재분)는 해소된 것이다
        clear(listing, "gone");
        if (data.inventory <= 0) {
          raise(listing, "soldout", `공급사 재고 ${data.inventory}개 — ${data.title || listing.name}`);
        } else {
          // 재입고 — 열린 품절 경보를 닫는다
          clear(listing, "soldout");
        }
        const base = listing.supplyPrice;
        // 🔴 현재 원가는 등록 때 기준가(app/api/products/create)와 같은 기준으로 잰다(currentCost) — 기준이 다르면 인상을 제대로 못 잰다.
        //    못 정하면 비교하지 않고(인상도 원복도 판정 안 함) 사유를 요약에 올린다.
        const bought = typeof base === "number" && base > 0 ? currentCost(listing, data, market) : null;
        if (bought && !bought.ok) {
          priceUnchecked += 1;
          if (priceNotes.length < 5) priceNotes.push(`${listing.dome_no}: ${bought.reason}`);
        } else if (bought?.ok && typeof base === "number") {
          const now = bought.cost;
          if (now > base) {
            raise(
              listing,
              "price_up",
              `매입가 ${base.toLocaleString("ko-KR")}원 → ${now.toLocaleString("ko-KR")}원`,
            );
          } else {
            // 가격 원복 — 열린 인상 경보를 닫는다
            clear(listing, "price_up");
          }
        }
        if (listing.options?.length) {
          const o = optionWatch(listing.options, data);
          if (o.error) {
            if (optionNotes.length < 5) optionNotes.push(`${listing.dome_no}: ${o.error}`);
          } else {
            const judge = (kind: string, found: string[]) => (found.length ? raise(listing, kind, found.join(" · ")) : clear(listing, kind));
            judge("option_soldout", o.soldout);
            judge("option_changed", o.changed);
            judge("option_price_up", o.priceUp);
          }
        }
      }

      if (throttleMs > 0 && index < listings.length - 1) await delay(throttleMs);
    }

    return {
      checked,
      alerts,
      resolved,
      skipped,
      reason:
        [
          skipNotes.length ? `조회하지 못한 상품 ${skipped}건 — ${skipNotes.join(" · ")}` : null,
          priceNotes.length ? `매입가 인상을 판정하지 못한 상품 ${priceUnchecked}건 — ${priceNotes.join(" · ")}` : null,
          optionNotes.length ? `옵션별 상태를 판정하지 못한 옵션 상품 — ${optionNotes.join(" · ")}` : null,
        ]
          .filter((x): x is string => x != null)
          .join(" / ") || undefined,
    };
  } finally {
    db.close();
  }
}
