// resolveProducts 의 실제 의존 묶음 — 탐침 스크립트와 목업 생성기가 같이 쓴다.
// 프로덕션 배선(app/api/…)이 생기면 그쪽도 이 모양을 그대로 쓴다.
export async function realProductDeps() {
  const dome = await import("../lib/domeggook.ts");
  // 🔴 캐시가 없으면 같은 상품을 두 번 볼 때마다 52초를 다시 쓴다.
  //    다나와 요청 간격 10초는 robots 가 요구하는 것이라 줄일 수 없다 —
  //    다시 안 부르는 것만이 답이다.
  const { withCache, TTL } = await import("../lib/cache.ts");
  const marketSearch = await import("../lib/marketSearch.ts");
  const exa = await import("../lib/exa.ts");
  const fx = await import("../lib/fx.ts");
  const importCost = await import("../lib/importCost.ts");

  return {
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

    // 🔴 키워드를 앵커로 넘긴다 — 검색어 사다리가 내려가도 상품 명사를 잃지 않게.
    /**
     * 🔴 시세용 **키워드 검색**. 제목 검색과 다른 질문이라 따로 부른다.
     *    결과가 키워드 단위라 상품마다 다시 안 부른다 — TTL 안에서 한 번이면 된다.
     */
    searchMarketByKeyword: async (keyword) => {
      const { value: r } = await withCache("market-keyword", keyword, TTL.marketSearch, () =>
        marketSearch.shopItems(keyword, 40),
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
          })),
        },
      };
    },
    searchMarket: async (title, anchor) => {
      const { value: r } = await withCache(
        "market-search",
        `${anchor}
${title}`,
        TTL.marketSearch,
        () => marketSearch.shopItemsForProduct(title, 20, undefined, anchor),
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
          })),
        },
      };
    },

    // 짝지은 상품을 누가 얼마에 파는지 — 쿠팡 실판매가와 경쟁 판매처 수가 여기서 나온다.
    fetchOffers: async (productId) => {
      const { value: r } = await withCache("offers", productId, TTL.offers, () =>
        marketSearch.productOffers(productId),
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      return { ok: true, data: r.data };
    },

    searchOverseas: async (keyword) => {
      const { value: found } = await withCache("overseas", keyword, TTL.overseas, () =>
        exa.searchGlobal(keyword),
      );
      if (!found.ok) return { ok: false, reason: found.reason };
      const table = await fx.fxTable();
      const rate = table.ok ? table.data : null;
      return {
        ok: true,
        data: {
          // 🔴 실제로 쓴 검색어를 그대로 올린다 — 오역이면 화면에서 바로 보여야 한다.
          // 두 트랙을 다 보여준다 — 어느 검색어로 뭘 찾았는지가 오역 판별의 핵심이다.
          query: found.data.chinaQuery
            ? `${found.data.query} · ${found.data.chinaQuery}`
            : found.data.query,
          translated: found.data.translated,
          translateNote: [found.data.translateNote, ...(found.data.trackNotes ?? [])]
            .filter(Boolean)
            .join(" · ") || null,
          items: found.data.items.slice(0, 6).map((item) => {
          const converted =
            rate && item.priceValue != null && item.currency
              ? fx.toKrw(item.priceValue, item.currency, rate)
              : null;
          // 🔴 국제배송비는 알리·테무 모두 미공표라 null 로 넘긴다 — 0 으로 두면 원가가 낮게 보인다.
          const landed =
            converted == null
              ? null
              : importCost.landedCost({ priceKrw: converted.krw, shippingKrw: null, hint: keyword });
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
          };
          }),
        },
      };
    },

    // 대표이미지 대조 — 제목·브랜드가 맞아도 규격이 다를 수 있다(로에드 스테인레스 vs 원목).
    compareImages: async (supplyImage, marketImage) => {
      const { compareProductImages } = await import("../lib/imageMatch.ts");
      return compareProductImages(supplyImage, marketImage);
    },

    // 도매꾹 상세 — 상세페이지 재료(옵션·원산지·이미지 사용권)와 운영 부담(계단가·재고·MOQ)
    supplyDetail: async (no, market) => {
      const { value: r } = await withCache("supply-detail", `${market}:${no}`, TTL.supplyDetail, () =>
        dome.supplyDetail(no, market),
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      return { ok: true, data: r.data };
    },

    now: () => new Date(),
  };
}
