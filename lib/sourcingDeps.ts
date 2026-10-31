import { readSettings } from "./settings.ts";
import { withCache, TTL } from "./cache.ts";
import * as dome from "./domeggook.ts";
import { searchGlobal } from "./exa.ts";
import { fxTable, toKrw } from "./fx.ts";
import { compareProductImages } from "./imageMatch.ts";
import { landedCost } from "./importCost.ts";
import { llmChat } from "./llm.ts";
import { productOffers, shopItems, shopItemsForProduct } from "./marketSearch.ts";
import { doubtBand } from "./matchAdjudicator.ts";
import { extractSpec } from "./vision.ts";
import { parseMoq } from "./supplyOptions.ts";
import type { ProductDetailDeps } from "./productResolve.ts";
import type { RunDeps } from "./sourcingRun.ts";
import type { DailySourcingDeps } from "./dailySourcing.ts";

/**
 * 상품 해석·초안 실행부의 **실제 의존성 묶음 — 한 벌뿐이다.**
 *
 * 🔴 왜 한 파일인가: 같은 묶음이 `app/api/products/extract/route.ts`(화면 자동추출)와
 *    `scripts/productDeps.mjs`(탐침 스크립트)에 **두 벌** 있었다. 한쪽에만 정밀화가 들어가면
 *    "자동화가 뽑은 것"과 "화면이 찾은 것"이 다른 잣대가 된다(실측 2026-09-03: 화면 경로만
 *    앵커를 고치고 자동화는 안 고쳐져 있었다). 매일 18:00 무인 실행(lib/dailySourcing.ts)까지
 *    같은 묶음을 쓰므로 여기가 SSOT 다.
 *
 * 캐시 규칙은 그대로다 — 다나와 요청 간격 10초는 robots 가 요구하는 것이라 줄일 수 없고,
 * 다시 안 부르는 것만이 답이다(lib/cache.ts).
 */
export function realProductDeps(): ProductDetailDeps {
  return {
    outboundShippingFee: readSettings().outboundShippingFee,
    searchSupply: async (keyword, market, size) => {
      const r = await dome.searchSupply(keyword, market, size);
      if (!r.ok) return r;
      return {
        ok: true,
        data: {
          totalCount: r.data.totalCount,
          items: r.data.items.map((i) => ({
            no: String(i.no),
            title: i.title,
            price: i.price,
            moq: i.unitQty ?? null,
            shipFee: i.shippingFee ?? null,
            shipBearer: i.shippingBearer ?? null,
            url: i.url ?? null,
          })),
        },
      };
    },
    /**
     * 🔴 시세용 **키워드 검색**. 제목 검색과 다른 질문이라 따로 부른다.
     *    결과가 키워드 단위라 상품마다 다시 안 부른다 — TTL 안에서 한 번이면 된다.
     */
    searchMarketByKeyword: async (keyword) => {
      const { value: r } = await withCache("market-keyword", keyword, TTL.marketSearch, () =>
        shopItems(keyword, 40),
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      return {
        ok: true,
        data: {
          source: r.data.source,
          items: r.data.items.map((i) => ({
            title: i.title,
            price: i.lowestPrice,
            link: i.link ?? null,
            productId: i.productId ?? null,
            rating: i.rating ?? null,
            reviewCount: i.reviewCount ?? null,
            // 판매처·배송비 — 판정 근거 문구(배송비 합계)와 초안 근거에 남긴다(버리지 않는다)
            mallName: i.mallName || null,
            shippingFee: i.shippingFee ?? null,
          })),
        },
      };
    },
    // 🔴 키워드를 앵커로 넘긴다 — 검색어 사다리가 내려가도 상품 명사를 잃지 않게.
    searchMarket: async (title, anchor) => {
      const { value: r } = await withCache("market-search", `${anchor}\n${title}`, TTL.marketSearch, () =>
        shopItemsForProduct(title, 20, undefined, anchor),
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      return {
        ok: true,
        data: {
          source: r.data.source,
          items: r.data.items.map((i) => ({
            title: i.title,
            price: i.lowestPrice,
            link: i.link ?? null,
            // 다나와 pcode — 이게 있어야 판매처 목록을 부를 수 있다.
            productId: i.productId ?? null,
            // 별점·리뷰는 네이버 공급자만 준다. 없으면 null(모름)로 그대로 넘긴다.
            rating: i.rating ?? null,
            reviewCount: i.reviewCount ?? null,
            mallName: i.mallName || null,
            shippingFee: i.shippingFee ?? null,
          })),
        },
      };
    },
    // 짝지은 상품을 누가 얼마에 파는지 — 쿠팡 실판매가와 경쟁 판매처 수가 여기서 나온다.
    fetchOffers: async (productId) => {
      const { value: r } = await withCache("offers", productId, TTL.offers, () => productOffers(productId));
      return r.ok ? { ok: true, data: r.data } : { ok: false, reason: r.reason };
    },
    // 대표이미지 대조 — 제목·브랜드가 맞아도 규격이 다를 수 있다(로에드 스테인레스 vs 원목).
    compareImages: (supplyImage, marketImage) => compareProductImages(supplyImage, marketImage),
    searchOverseas: async (keyword) => {
      const { value: found } = await withCache("overseas", keyword, TTL.overseas, () => searchGlobal(keyword));
      if (!found.ok) return { ok: false, reason: found.reason };
      const table = await fxTable();
      const rate = table.ok ? table.data : null;
      return {
        ok: true,
        data: {
          // 🔴 실제로 쓴 검색어를 그대로 올린다 — 오역이면 화면에서 바로 보여야 한다.
          query: found.data.chinaQuery ? `${found.data.query} · ${found.data.chinaQuery}` : found.data.query,
          translated: found.data.translated,
          translateNote:
            [found.data.translateNote, ...(found.data.trackNotes ?? [])].filter(Boolean).join(" · ") || null,
          items: found.data.items.slice(0, 6).map((item) => {
            const converted =
              rate && item.priceValue != null && item.currency ? toKrw(item.priceValue, item.currency, rate) : null;
            // 🔴 국제배송비는 알리·테무 모두 미공표라 null 로 넘긴다 — 0 으로 두면 원가가 낮게 보인다.
            const landed =
              converted == null ? null : landedCost({ priceKrw: converted.krw, shippingKrw: null, hint: keyword });
            return {
              title: item.name,
              site: item.site ?? "해외",
              url: item.url ?? "",
              priceKrw: converted?.krw ?? null,
              landedKrw: landed?.ok ? landed.cost : null,
              shippingMissing: landed?.ok ? landed.shippingMissing : true,
              // 품질 신호 — 값이 비슷할 때 이걸로 고른다.
              rating: item.rating ?? null,
              reviewCount: item.reviewCount ?? null,
              // 최소 주문 수량 — 페이지 표기("1000件"·"2 pieces")에서 수만 읽는다. 초기 자금(발주금) 계산에 쓴다
              moq: parseMoq(item.moq),
            };
          }),
        },
      };
    },
    // 도매꾹 상세 — 상세페이지 재료(옵션·원산지·이미지 사용권)와 운영 부담(계단가·재고·MOQ)
    supplyDetail: async (no, market) => {
      const { value: r } = await withCache("supply-detail", `${market}:${no}`, TTL.supplyDetail, () =>
        dome.supplyDetail(no, market),
      );
      return r.ok ? { ok: true, data: r.data } : { ok: false, reason: r.reason };
    },
    now: () => new Date(),
  };
}

/**
 * 초안 실행부(runSourcing) 의존성 — 상품 해석 묶음 + 사진·카피·밴드 의심.
 * scripts/run-sourcing.mjs 와 매일 실행(lib/dailySourcing.ts)이 같은 것을 쓴다.
 */
export function realRunDeps(): RunDeps {
  return {
    ...realProductDeps(),
    detailImages: async (no, market) => {
      const r = await dome.detailImages(no, market);
      if (!r.ok) throw new Error(r.reason);
      return r.data;
    },
    // 사양 판독 — 모델명·KC 가 여기서 나와야 초안이 등록 게이트를 넘는다(lib/vision.ts, 모델은 설정·실측 기준).
    extractSpec: async (urls) => {
      const r = await extractSpec(urls);
      if (!r.ok) {
        const { enqueueAgentTaskSafe } = await import("./agentTasks.ts");
        enqueueAgentTaskSafe({ kind: "vision", title: "사진 판독", payload: { reason: r.reason, images: urls.length } });
      }
      return r.ok ? { ok: true, spec: r.data.spec } : { ok: false, reason: r.reason };
    },
    /**
     * 🔴 타임아웃은 **모델 재적재**를 감안한다. 이 PC 는 Ollama 모델을 하나만 올려서(코인 봇 계약) 비전(qwen3.5)
     *    다음 첫 텍스트 호출은 gemma4 재적재 10~20초를 먼저 치른다. 실측(2026-09-05): 30초 창은 그걸 못 담아
     *    밴드 검사 4/4 타임아웃. 60초면 재적재 + 120토큰 생성이 든다.
     */
    write: async (system, user) => {
      try {
        const r = await llmChat(system, [{ role: "user", content: user }], {
          numPredict: 300,
          temperature: 0.2,
          timeoutMs: 60_000,
        });
        return r.text;
      } catch (error) {
        const { enqueueAgentTaskSafe } = await import("./agentTasks.ts");
        const reason = error instanceof Error ? error.message : String(error);
        enqueueAgentTaskSafe({ kind: "copy", title: "상세 문구", payload: { reason } });
        throw error;
      }
    },
    doubtBand: async (title, samples) => {
      const d = await doubtBand(title, samples, {
        ask: async (system, user) => {
          try {
            const r = await llmChat(system, [{ role: "user", content: user }], {
              numPredict: 120,
              temperature: 0,
              timeoutMs: 60_000,
            });
            return r.text;
          } catch (error) {
            const { enqueueAgentTaskSafe } = await import("./agentTasks.ts");
            const reason = error instanceof Error ? error.message : String(error);
            enqueueAgentTaskSafe({ kind: "adjudicate", title: "시세 밴드 판정", payload: { reason } });
            throw error;
          }
        },
      });
      return { suspect: d.suspect, failures: d.failures };
    },
  };
}

/**
 * 매일 실행(lib/dailySourcing.ts) 의존성 — 초안 실행부 + 공급-퍼스트 인기 매물.
 * 인기순(so=ha)은 공식 문서의 정렬값이다(lib/domeggook.ts SupplySort).
 */
export function realDailyDeps(): DailySourcingDeps {
  return {
    ...realRunDeps(),
    popularSupply: async (seed) => {
      const r = await dome.searchSupply(seed, "supply", 40, { sort: "ha" });
      if (!r.ok) return { ok: false, reason: r.reason };
      return { ok: true, data: { items: r.data.items.map((i) => ({ title: i.title })) } };
    },
  };
}
