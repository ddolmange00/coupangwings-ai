import type { SaleComposition } from "../ui/src/lib/api/contract/saleComposition.ts";

/**
 * 쿠팡 상세페이지 HTML 생성기.
 *
 * 도매매 원본 상세는 (1) 공급사 추천상품 배너가 섞여 있고 (2) 사양이 이미지에만 있어
 * 그대로 옮기면 남의 상품 광고까지 실린다. 필요한 것만 골라 우리 양식으로 재구성한다.
 */

export interface ProductSpec {
  brand?: string;
  modelNo?: string;
  kcCert?: string;
  material?: string;
  color?: string;
  power?: string;
  size?: string;
  weight?: string;
  madeIn?: string;
  maker?: string;
  /** 위 고정 항목 외 자유 사양 */
  extra?: Record<string, string>;
}

export interface DetailPageInput {
  title: string;
  /** 대표 이미지 (600px 이상) */
  heroImage: string;
  /** 본문에 넣을 상세 이미지 — 공급사 배너를 걸러낸 것만 */
  detailImages: string[];
  spec: ProductSpec;
  /** 한 줄 소개 */
  summary?: string;
  /** 핵심 셀링포인트 */
  highlights?: string[];
  /** 공급사 사업자명 — 위탁판매·개인정보 처리 위탁 고지의 수탁자(consignmentNotice). 모르면 "공급사"로만 적는다 */
  supplier?: string | null;
  /** 실제 판매 아이템에서 구성한 옵션명·수량. 공급처 전체 선택지는 싣지 않는다. */
  saleComposition?: SaleComposition;
}

const SPEC_LABELS: [keyof ProductSpec, string][] = [
  ["brand", "브랜드"],
  ["modelNo", "모델명"],
  ["material", "재질"],
  ["color", "색상"],
  ["power", "전원"],
  ["size", "크기"],
  ["weight", "무게"],
  ["madeIn", "제조국"],
  ["maker", "제조사"],
  ["kcCert", "KC 인증"],
];

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 쿠팡 상세설명용 HTML. 인라인 스타일만 사용한다(외부 CSS 반입 불가). */
/**
 * 🔴 위탁판매 고지 — **끌 수 없는 필수 문구**.
 *
 * 근거: SOURCING-REPORT §4-3 — 구매자 배송정보를 도매업체에 넘기는 것이 위탁의 동작인데,
 * 고지 없이 하면 개인정보보호법 위반이다. 합의금 50만원/건 실사례가 있고 이를 노린
 * 조직적 수법이 존재한다(민변 1차 신고 자료). 형사 리스크라 옵션으로 두지 않는다.
 */
/**
 * 🔴 2026-10-01 보강 — 개인정보 보호법 제26조(업무위탁): 위탁하는 업무의 내용과 **수탁자**를 정보주체가 알 수 있게 공개해야 하고
 *    알리지 않으면 과태료다(찾기쉬운 생활법령 '인터넷쇼핑몰 개인정보 관련 의무' · 도매매 공지 "위탁판매 시 구매자 개인정보를 동의 없이
 *    다른 판매자에게 전달하는 것은 개인정보법 위반"). 예전 문구는 "공급사"라고만 해 수탁자가 누구인지 빠져 있었다.
 *    도매매 주문은 도매매 운영사((주)지앤지커머스 — 도매매 공지의 통신판매중개자 표기)를 거쳐 공급사로 간다.
 * @param supplier 공급사 사업자명(도매꾹 상세 seller.company.name). 모르면 "공급사"로만 적고 등록 화면이 경고한다.
 */
export function consignmentNotice(supplier?: string | null): string {
  const who = supplier?.trim() ? `공급사 ${supplier.trim()}` : "공급사";
  return (
    `이 상품은 위탁판매 상품입니다. 상품 발송(배송 업무 위탁)을 위해 주문하신 분의 수령인 성명·연락처·배송지 주소가 ` +
    `도매매(운영사 (주)지앤지커머스)를 거쳐 ${who}에 제공되며, 발송 목적 외에는 쓰이지 않습니다.`
  );
}

/** 공급사 이름을 모를 때의 문구 — 테스트·옛 호출부 호환 */
export const CONSIGNMENT_NOTICE = consignmentNotice(null);

export function consignmentNoticeHtml(supplier?: string | null): string {
  return `<div style="margin:0 20px 32px;padding:14px 16px;border:1px solid #e5e5e5;border-radius:8px;font-size:12px;color:#666;line-height:1.6">
    <b style="color:#111">위탁판매 · 개인정보 처리 위탁 고지</b><br/>${esc(consignmentNotice(supplier))}
  </div>`;
}

export function buildDetailHtml(input: DetailPageInput): string {
  const { title, heroImage, detailImages, spec, summary, highlights, supplier, saleComposition } = input;

  const rows = SPEC_LABELS.filter(([k]) => spec[k])
    .map(
      ([k, label]) =>
        `<tr><th style="width:28%;padding:10px 14px;background:#f7f7f8;border:1px solid #e5e5e7;font-weight:600;text-align:left;color:#333">${label}</th>` +
        `<td style="padding:10px 14px;border:1px solid #e5e5e7;color:#111">${esc(String(spec[k]))}</td></tr>`,
    )
    .concat(
      Object.entries(spec.extra ?? {}).map(
        ([k, v]) =>
          `<tr><th style="width:28%;padding:10px 14px;background:#f7f7f8;border:1px solid #e5e5e7;font-weight:600;text-align:left;color:#333">${esc(k)}</th>` +
          `<td style="padding:10px 14px;border:1px solid #e5e5e7;color:#111">${esc(v)}</td></tr>`,
      ),
    )
    .join("");

  const highlightBlock = highlights?.length
    ? `<div style="margin:0 0 28px">${highlights
        .map(
          (h) =>
            `<div style="display:inline-block;margin:0 8px 8px 0;padding:8px 14px;background:#f0f4ff;border-radius:999px;font-size:14px;color:#2b4acb">${esc(h)}</div>`,
        )
        .join("")}</div>`
    : "";

  const gallery = detailImages
    .map(
      (u) =>
        `<img src="${esc(u)}" alt="${esc(title)} 상세 이미지" style="display:block;width:100%;max-width:860px;margin:0 auto;border:0">`,
    )
    .join("\n");

  const compositionBlock = saleComposition?.length
    ? `<div style="padding:0 20px 32px">
    <h2 style="margin:0 0 14px;font-size:19px;font-weight:700;padding-bottom:10px;border-bottom:2px solid #111">판매 구성 안내</h2>
    <p style="margin:0 0 12px;font-size:14px;color:#444">아래 구성 중 주문 화면에서 선택한 구성이 발송됩니다.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <thead><tr><th style="padding:10px 14px;text-align:left;border:1px solid #e5e5e7;background:#f7f7f8">선택 옵션</th><th style="padding:10px 14px;text-align:left;border:1px solid #e5e5e7;background:#f7f7f8">구성 수량</th></tr></thead>
      <tbody>${saleComposition.map((item) => `<tr><td style="padding:10px 14px;border:1px solid #e5e5e7">${esc(item.label || "기본 구성")}</td><td style="padding:10px 14px;border:1px solid #e5e5e7">${item.units}개</td></tr>`).join("")}</tbody>
    </table>
  </div>`
    : "";

  return `<div style="max-width:860px;margin:0 auto;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#111;line-height:1.7">

  <div style="text-align:center;padding:32px 20px 24px">
    ${spec.brand ? `<div style="font-size:13px;letter-spacing:.18em;color:#888;margin-bottom:10px">${esc(spec.brand)}</div>` : ""}
    <h1 style="margin:0 0 12px;font-size:26px;font-weight:700;line-height:1.35">${esc(title)}</h1>
    ${summary ? `<p style="margin:0;font-size:15px;color:#666">${esc(summary)}</p>` : ""}
  </div>

  <img src="${esc(heroImage)}" alt="${esc(title)}" style="display:block;width:100%;max-width:860px;margin:0 auto 32px;border:0">

  ${highlightBlock ? `<div style="text-align:center">${highlightBlock}</div>` : ""}

  ${compositionBlock}

  ${gallery ? `<div style="margin:0 0 36px">${gallery}</div>` : ""}

  <div style="padding:0 20px 36px">
    <h2 style="margin:0 0 14px;font-size:19px;font-weight:700;padding-bottom:10px;border-bottom:2px solid #111">제품 사양</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}</table>
  </div>

  <div style="padding:0 20px 36px">
    <h2 style="margin:0 0 14px;font-size:19px;font-weight:700;padding-bottom:10px;border-bottom:2px solid #111">배송 · 교환 · 반품 안내</h2>
    <ul style="margin:0;padding-left:18px;font-size:14px;color:#444">
      <li style="margin-bottom:8px">주문 확인 후 공급처에서 직접 출고되며, 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다.</li>
      <li style="margin-bottom:8px">단순 변심에 의한 교환·반품 시 왕복 배송비는 구매자 부담입니다.</li>
      <li style="margin-bottom:8px">상품 하자·오배송의 경우 배송비를 판매자가 부담합니다.</li>
      <li style="margin-bottom:8px">단순 변심은 상품 수령 후 7일 이내 신청 가능하며, 사용·훼손 시 교환·반품이 제한될 수 있습니다.</li>
      <li style="margin-bottom:8px">상품이 표시·광고 내용과 다르거나 계약과 다르게 이행된 경우 받은 날부터 3개월, 그 사실을 안 날부터 30일 이내에 반품할 수 있습니다.</li>
      <li>제품 색상은 모니터 설정에 따라 실물과 차이가 있을 수 있습니다.</li>
    </ul>
  </div>

  ${
    spec.kcCert
      ? `<div style="margin:0 20px 16px;padding:14px 16px;background:#f7f7f8;border-radius:8px;font-size:13px;color:#555">
    <b style="color:#111">KC 인증정보</b> · ${esc(spec.kcCert)}
  </div>`
      : ""
  }
  ${consignmentNoticeHtml(supplier)}
</div>`;
}

/**
 * 도매꾹 상세 이미지 중 **공급사 추천상품 배너를 걸러낸다.**
 * 실측(RESEARCH §2.0.4): 31개 중 뒤쪽은 전혀 다른 상품 배너였고,
 * 파일 크기 상위가 실제 상세였다. 크기를 알 수 없는 단계에서는 순서로 근사한다.
 */
/**
 * 상세 이미지 고르기.
 *
 * 🔴 예전 구현은 `urls.slice(0, limit)` 로 **아무것도 거르지 않았다.** 이 파일 머리말이
 *    "공급사 추천상품 배너가 섞여 있어 필요한 것만 골라 재구성한다"고 적어 놓고,
 *    DetailPageInput.detailImages 주석도 "공급사 배너를 걸러낸 것만"이라 했는데
 *    걸러 주는 코드가 없었다 — 의도만 있고 구현이 없었다.
 *    그래서 실제 등록 경로(/api/products/create)가 **남의 쇼핑몰 이벤트 배너·공지를
 *    그대로 올리고 있었다**(실측 2026-09-03: event_01.jpg · cafe24_notice.jpg ·
 *    common_down_01~04.jpg 가 157장 중 11장).
 */
export function pickDetailImages(urls: string[], limit = MAX_DETAIL_IMAGES): string[] {
  return classifyDetailImages(urls).product.slice(0, limit);
}

/** 상품 이미지가 아닌 것 — 경로나 파일명에 이 말이 있으면 뺀다. */
const NOT_PRODUCT =
  /(^|[\/_\-])(event|notice|banner|logo|btn|button|icon|top|bottom|footer|header|common|guide|delivery|shipping|exchange|refund|as|cs|coupon|sns|blog|kakao|naver_?talk|공지|배너|이벤트|배송|교환|반품|쿠폰)([_\-.]|$)/i;

/** 이미지 파일인가. 쿼리스트링이 붙어 있어도 본다. */
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i;

export interface PickedImages {
  /** 상세페이지에 실을 상품 이미지 */
  product: string[];
  /** 뺀 것과 이유 — 조용히 버리지 않는다. 필터가 과했는지 사람이 볼 수 있어야 한다. */
  dropped: { url: string; why: string }[];
}

/** 상세페이지에 실을 최대 장수. 너무 많으면 로딩이 느려 이탈한다. */
export const MAX_DETAIL_IMAGES = 12;

function basename(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    return decodeURIComponent(url.split("?")[0]?.split("/").pop() ?? "");
  }
}

function pathOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
}

/**
 * 공급사 상세설명 이미지에서 **상품 사진만** 고른다.
 *
 * @param shared 여러 상품에 **공통으로** 등장한 URL 들. 같은 공급사의 상품마다 반복되는
 *   이미지는 그 상품 사진이 아니라 그 쇼핑몰의 공통 배너다 — 이름 규칙이 못 잡는 것을 잡는다.
 *   호출부가 모아서 넘긴다(한 상품만 보면 알 수 없는 정보다).
 */
export function classifyDetailImages(urls: string[], shared: Set<string> = new Set()): PickedImages {
  const product: string[] = [];
  const dropped: { url: string; why: string }[] = [];
  const seen = new Set<string>();

  for (const url of urls) {
    if (seen.has(url)) continue;
    seen.add(url);

    if (!IMAGE_EXT.test(url)) {
      dropped.push({ url, why: "이미지 파일이 아닙니다" });
      continue;
    }
    if (shared.has(url)) {
      dropped.push({ url, why: "같은 공급사의 다른 상품에도 쓰인 공통 이미지입니다" });
      continue;
    }
    const name = basename(url);
    const path = pathOf(url);
    if (NOT_PRODUCT.test(name) || NOT_PRODUCT.test(path)) {
      dropped.push({ url, why: "상품 사진이 아니라 배너·공지·안내입니다" });
      continue;
    }
    product.push(url);
  }

  /**
   * 🔴 **한 장도 안 남으면 필터를 접는다.** 이미지 없는 상세페이지는 등록이 안 되고,
   *    배너가 섞인 상세페이지보다 나쁘다. 이름 규칙이 과했을 수 있으므로
   *    (공통 판정으로 전멸한 경우 포함) 이름 규칙만 통과한 것으로 되살린다.
   */
  if (product.length === 0) {
    const revived = urls.filter(
      (u) => IMAGE_EXT.test(u) && !NOT_PRODUCT.test(basename(u)) && !NOT_PRODUCT.test(pathOf(u)),
    );
    if (revived.length) {
      return {
        product: revived.slice(0, MAX_DETAIL_IMAGES),
        dropped: [{ url: "", why: "공통 이미지 판정으로 전멸해 이름 규칙만으로 되살렸습니다" }],
      };
    }
  }

  if (product.length > MAX_DETAIL_IMAGES) {
    for (const url of product.slice(MAX_DETAIL_IMAGES)) {
      dropped.push({ url, why: `${MAX_DETAIL_IMAGES}장을 넘어 뺐습니다` });
    }
  }
  return { product: product.slice(0, MAX_DETAIL_IMAGES), dropped };
}

/**
 * 여러 상품의 이미지 목록에서 **공통으로 쓰이는 URL** 을 찾는다.
 *
 * 🔴 같은 공급사가 상품마다 붙이는 배너는 파일명이 제각각이라 이름 규칙으로 못 잡는다.
 *    "두 상품 이상에 똑같은 URL 이 나오면 그건 그 상품 사진이 아니다" 가 더 확실한 신호다.
 *
 * 🔴 **상품번호를 반드시 받는다.** 같은 상품이 여러 키워드에 잡히면 목록에 두 번 들어오는데,
 *    번호 없이 세면 **자기 자신과 겹쳐 자기 사진을 공통 배너로 오판한다**
 *    (실측 2026-09-03: "모벵스턴 …"이 수저통·칼꽂이 양쪽에 잡혀 19장 전부 탈락, 남은 것 0장).
 */
export function sharedImages(
  perProduct: { no: string; urls: string[] }[],
  minProducts = 2,
): Set<string> {
  const byProduct = new Map<string, Set<string>>();
  for (const { no, urls } of perProduct) {
    const bucket = byProduct.get(no) ?? new Set<string>();
    for (const url of urls) bucket.add(url);
    byProduct.set(no, bucket);
  }
  const count = new Map<string, number>();
  for (const urls of byProduct.values()) {
    for (const url of urls) count.set(url, (count.get(url) ?? 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n >= minProducts).map(([url]) => url));
}

