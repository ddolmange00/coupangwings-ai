import { NextRequest } from "next/server";
import { supplyDetail, detailImages, isUsableModel } from "@/lib/domeggook";
import { extractSpec } from "@/lib/vision";
import { buildDetailHtml, pickDetailImages } from "@/lib/detailPage";
import { coupangGet } from "@/lib/coupang";
import { calcMargin, grade } from "@/lib/margin";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface MetaResponse {
  data: {
    attributes?: { attributeTypeName: string; required: string }[];
    noticeCategories?: {
      noticeCategoryName: string;
      noticeCategoryDetailNames?: { noticeCategoryDetailName: string }[];
    }[];
  };
}

/**
 * 도매꾹 상품번호 하나로 쿠팡 등록에 필요한 재료를 전부 모은다.
 * 등록은 하지 않는다 — 미리보기 전용. 실제 등록은 /api/products/create.
 */
export async function GET(req: NextRequest) {
  const no = req.nextUrl.searchParams.get("no")?.trim();
  const categoryCode = req.nextUrl.searchParams.get("category")?.trim();
  if (!no) return Response.json({ error: "도매꾹 상품번호(no)가 필요합니다" }, { status: 400 });

  // 1. 도매꾹 상세
  const detail = await supplyDetail(no, "supply");
  if (!detail.ok) {
    return Response.json({ error: `도매꾹 조회 실패: ${detail.reason}` }, { status: 502 });
  }
  // 2. 상세 이미지
  const imgs = await detailImages(no, "supply");
  const images = imgs.ok ? imgs.data : [];

  // 3. 비전 추출 — 도매꾹이 안 주는 모델명·브랜드·KC 를 이미지에서 읽는다
  const vision = await extractSpec(images);

  // 4. 카테고리 메타 (선택)
  let meta: {
    mandatoryAttributes: string[];
    noticeGroups: string[];
    noticeDetails: string[];
  } | null = null;
  if (categoryCode) {
    const m = await coupangGet<MetaResponse>(
      "/v2/providers/seller_api/apis/api/v1/marketplace/meta/" +
        `category-related-metas/display-category-codes/${categoryCode}`,
    );
    if (m.ok) {
      const groups = m.data.data?.noticeCategories ?? [];
      meta = {
        mandatoryAttributes: (m.data.data?.attributes ?? [])
          .filter((a) => a.required === "MANDATORY")
          .map((a) => a.attributeTypeName),
        noticeGroups: groups.map((g) => g.noticeCategoryName),
        noticeDetails: (groups[0]?.noticeCategoryDetailNames ?? []).map(
          (d) => d.noticeCategoryDetailName,
        ),
      };
    }
  }

  const spec = vision.ok ? vision.data.spec : {};
  const title = detail.data.title;

  // 5. 상세페이지 HTML
  const html = buildDetailHtml({
    title,
    heroImage: detail.data.thumbOriginal,
    detailImages: pickDetailImages(images),
    spec,
    summary: vision.ok ? vision.data.summary : undefined,
    highlights: vision.ok ? vision.data.highlights : undefined,
  });

  // 6. 마진
  const sell = detail.data.resaleMinimum;
  const margin =
    sell
      ? (() => {
          const m = calcMargin({
            sellPrice: sell,
            costPrice: detail.data.priceSupply,
            shippingFee: detail.data.shippingFee,
            shippingBearer: detail.data.shippingBearer,
            returnFee: detail.data.returnShippingFee,
            returnRate: 0,
          });
          return { ...m, grade: grade(m.marginRate) };
        })()
      : null;

  const blockers: string[] = [];
  if (!vision.ok) blockers.push(`비전 추출 실패: ${vision.reason}`);
  else if (vision.data.missing.length)
    blockers.push(`이미지에서 못 찾은 필수 항목: ${vision.data.missing.join(", ")}`);
  if (!detail.data.thumbOriginal) blockers.push("대표이미지(thumb.original) 없음");
  if (!sell) blockers.push("최소 재판매가 없음 — 판매가를 직접 정해야 합니다");
  if (!isUsableModel(detail.data.model) && !spec.modelNo)
    blockers.push("모델명 확보 실패 — 쿠팡 필수 항목입니다");

  return Response.json({
    no,
    title,
    source: {
      priceSupply: detail.data.priceSupply,
      priceDome: detail.data.priceDome,
      resaleMinimum: sell,
      shippingFee: detail.data.shippingFee,
      shippingBearer: detail.data.shippingBearer,
      inventory: detail.data.inventory,
      apiModel: detail.data.model,
      imageReusable: detail.data.imageReusable,
      heroImage: detail.data.thumbOriginal,
      categoryPath: detail.data.categoryPath,
      imageCount: images.length,
    },
    vision: vision.ok
      ? {
          spec: vision.data.spec,
          summary: vision.data.summary,
          highlights: vision.data.highlights,
          missing: vision.data.missing,
          engine: vision.data.engine,
          model: vision.data.model,
        }
      : { error: vision.reason },
    meta,
    margin,
    detailHtml: html,
    blockers,
  });
}
