import type { SaleComposition } from "../ui/src/lib/api/contract/saleComposition.ts";
import type { DetailBlock, DetailContent, DetailPolicy } from "../ui/src/lib/api/contract/detailContent.ts";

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
  /** 내용 블록(구성품·사이즈·옵션 안내·사용법·관리·주의) — 원문 근거가 있는 줄만(lib/draftDetailContent.ts). 없는 블록은 싣지 않는다 */
  content?: DetailContent;
  /** 배송·반품·AS 숫자(등록 준비·등록이 같은 값). 없으면 숫자 없이 같은 규칙만 쓴다 */
  policy?: DetailPolicy;
  /**
   * 해외 매입 초안(CP-28)만 — 있으면 위탁판매 고지(도매매·공급사) 대신 방식별 고지를 싣는다. 국내 초안은 없다(HTML 이 예전과 한 글자도 같다 — 미리보기 해시 계약).
   * 🔴 renderDraft 가 초안(sourcing_mode·overseas_json)에서 채운다 — 등록(create)만 따로 넣으면 미리보기와 전송 해시가 갈라진다.
   */
  overseas?: OverseasDetailNotice;
  /**
   * 사양표 모델 칸의 이름 — "판매자 품번"이면 실제 모델명이 아니라 판매자가 붙인 품번(DG-공급사 상품번호)이다. 없으면 "모델명"
   * (renderDraft 가 초안 공급처 번호로 정한다 — 미리보기와 등록이 같은 값)
   */
  modelLabel?: "모델명" | "판매자 품번";
}

/**
 * 해외 매입 상세페이지 고지 재료(CP-28).
 *   구매대행: 구매대행 안내 · 개인통관고유부호 · 관·부가세(소액면세 USD 150 — 관세법 시행규칙 §45②1, 합산 과세 — 수입통관고시 §68) ·
 *            전안법 §36 고지(안전관리대상 — lib/overseasLegal.ts 가 규칙표 문구로 낸 것 그대로) · 개인정보 처리 위탁(배송대행업체).
 *   사입: 판매자가 수입자 — 국내 창고 출고 안내. 위탁 고지는 싣지 않는다(공급사에 개인정보를 넘기지 않는다).
 */
export interface OverseasDetailNotice {
  mode: "overseas_proxy" | "overseas_stock";
  platformLabel: string;
  /** 전안법 §36 고지 문구(구매대행 · 안전관리대상) — 없으면 null */
  kcNotice: string[] | null;
  /** 배송대행업체 이름 — 개인정보 처리 위탁의 수탁자. 모르면 "배송대행업체"로만 적고 등록 화면이 경고한다 */
  forwarder: string | null;
  /** 구매대행 소액면세 한도(USD) — 판정 기준값 */
  deMinimisUsd: number | null;
  /** 한도를 넘어 관·부가세가 붙을 때 누가 내나 */
  taxBearer: "customer" | "seller";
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

/** 블록 제목 — 모든 블록이 같은 모양(쿠팡 상세는 외부 CSS 를 못 쓴다) */
const h2 = (text: string) =>
  `<h2 style="margin:0 0 14px;font-size:19px;font-weight:700;padding-bottom:10px;border-bottom:2px solid #111">${esc(text)}</h2>`;
const TH = "width:28%;padding:10px 14px;background:#f7f7f8;border:1px solid #e5e5e7;font-weight:600;text-align:left;color:#333";
const TD = "padding:10px 14px;border:1px solid #e5e5e7;color:#111";
const block = (inner: string) => `<div style="padding:0 20px 32px">${inner}</div>`;
const bullets = (lines: readonly string[]) =>
  `<ul style="margin:0;padding-left:18px;font-size:14px;color:#333">${lines.map((l, i) => `<li style="margin-bottom:${i === lines.length - 1 ? 0 : 8}px">${esc(l)}</li>`).join("")}</ul>`;
/** "항목 · 값" 줄 → 표. 나눌 수 없는 줄은 한 칸 전체로 */
const pairTable = (lines: readonly string[]) =>
  `<table style="width:100%;border-collapse:collapse;font-size:14px">${lines
    .map((l) => {
      const at = l.indexOf(" · ");
      return at > 0
        ? `<tr><th style="${TH}">${esc(l.slice(0, at))}</th><td style="${TD}">${esc(l.slice(at + 3))}</td></tr>`
        : `<tr><td colspan="2" style="${TD}">${esc(l)}</td></tr>`;
    })
    .join("")}</table>`;

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

/**
 * 배송·교환·반품·AS 안내 — 🔴 실제로 보내는 값과 같은 말이어야 한다(무료배송 FREE · 반품 때 첫 배송비 · 반품 배송비 · 출고 소요일).
 * 예전 문구("왕복 배송비 구매자 부담")는 숫자 없이 같은 말만 했다. 숫자를 모르면(초안 미리보기) 숫자 없이 같은 규칙을 말한다.
 */
export function policyLines(policy: DetailPolicy | undefined, mode?: OverseasDetailNotice["mode"]): string[] {
  const fees = policy
    ? `반품 배송비 ${won(policy.returnFee)}과 처음 무료로 보내 드린 배송비 ${won(policy.initialFee)}`
    : "반품 배송비와 처음 무료로 보내 드린 배송비";
  return [
    "무료배송 상품입니다.",
    mode === "overseas_proxy"
      ? policy
        ? `주문 확인 후 ${policy.outboundDays}일 안에 해외 판매처에서 구매해 국제 배송으로 출고되며, 통관 상황에 따라 도착이 늦어질 수 있습니다. 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다.`
        : "주문 확인 후 해외 판매처에서 구매해 국제 배송으로 출고되며, 통관 상황에 따라 도착이 늦어질 수 있습니다. 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다."
      : mode === "overseas_stock"
        ? policy
          ? `주문 확인 후 ${policy.outboundDays}일 안에 국내 창고에서 출고되며, 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다.`
          : "주문 확인 후 국내 창고에서 출고되며, 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다."
        : policy
          ? `주문 확인 후 ${policy.outboundDays}일 안에 공급처에서 출고되며, 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다.`
          : "주문 확인 후 공급처에서 직접 출고되며, 도착 예정일은 쿠팡 주문 화면의 안내를 따릅니다.",
    ...(mode === "overseas_proxy" ? ["해외 구매대행 상품도 교환·반품은 국내 반품지로 받습니다(해외로 다시 보내지 않습니다)."] : []),
    `단순 변심으로 교환·반품하실 때는 ${fees}을 구매자가 부담합니다.`,
    "상품 하자·오배송은 배송비를 판매자가 부담합니다.",
    "단순 변심은 상품 수령 후 7일 이내 신청 가능하며, 사용·훼손 시 교환·반품이 제한될 수 있습니다.",
    "상품이 표시·광고 내용과 다르거나 계약과 다르게 이행된 경우 받은 날부터 3개월, 그 사실을 안 날부터 30일 이내에 반품할 수 있습니다.",
    policy?.phone
      ? `A/S·상품 문의: 쿠팡 상품 페이지의 '판매자에게 문의하기' 또는 ${policy.phone}`
      : "A/S·상품 문의: 쿠팡 상품 페이지의 '판매자에게 문의하기'로 남겨 주시면 안내해 드립니다.",
    "제품 색상은 모니터 설정에 따라 실물과 차이가 있을 수 있습니다.",
  ];
}

/** 구매대행 안내 줄 — 상세페이지·등록 화면이 같은 문장을 쓴다 */
export function overseasNoticeLines(n: OverseasDetailNotice): string[] {
  if (n.mode === "overseas_stock") {
    return ["이 상품은 판매자가 해외에서 직접 수입해 국내 창고에서 출고하는 상품입니다."];
  }
  const limit = n.deMinimisUsd ?? 150;
  return [
    `이 상품은 해외 판매처(${n.platformLabel})에서 주문을 받은 뒤 구매해 국제 배송으로 보내 드리는 해외 구매대행 상품입니다.`,
    "구매하실 때 개인통관고유부호를 입력해야 합니다. 개인통관고유부호 등록 정보(성명·연락처)와 수령인 정보가 다르면 통관이 지연될 수 있습니다.",
    `주문 1건의 상품 가격이 미화 ${limit}달러 이하인 자가사용 물품은 관세·부가세가 면제됩니다. 같은 날 같은 국가에서 들여오는 다른 해외 구매와 합산되어 한도를 넘으면 관·부가세가 부과될 수 있으며, ${n.taxBearer === "seller" ? "이 경우 판매자가 부담합니다" : "이 경우 수입자(구매자)가 납부합니다"}.`,
    ...(n.kcNotice ?? []),
  ];
}

/** 개인정보 처리 위탁 — 구매대행: 수령인 정보·개인통관고유부호를 배송대행업체에 넘긴다(개인정보 보호법 §26 수탁자 공개) */
export function overseasConsignmentNotice(forwarder: string | null): string {
  const who = forwarder?.trim() ? `배송대행업체 ${forwarder.trim()}` : "배송대행업체";
  return (
    `해외 구매·통관·배송을 위해 주문하신 분의 수령인 성명·연락처·배송지 주소·개인통관고유부호가 ${who}에 제공되며, ` +
    "구매·통관·배송 목적 외에는 쓰이지 않습니다."
  );
}

function overseasBlock(n: OverseasDetailNotice): string {
  const head = n.mode === "overseas_proxy" ? "해외 구매대행 상품 안내" : "수입 상품 안내";
  const consign =
    n.mode === "overseas_proxy"
      ? `<div style="margin:0 20px 32px;padding:14px 16px;border:1px solid #e5e5e5;border-radius:8px;font-size:12px;color:#666;line-height:1.6">
    <b style="color:#111">개인정보 처리 위탁 고지</b><br/>${esc(overseasConsignmentNotice(n.forwarder))}
  </div>`
      : "";
  return `<div style="padding:0 20px 36px">
    ${h2(head)}
    ${bullets(overseasNoticeLines(n))}
  </div>
  ${consign}`;
}

export function buildDetailHtml(input: DetailPageInput): string {
  const { title, heroImage, detailImages, spec, summary, highlights, supplier, saleComposition, content, policy, overseas } = input;

  const rows = SPEC_LABELS.filter(([k]) => spec[k])
    .map(([k, label]) => `<tr><th style="${TH}">${k === "modelNo" && input.modelLabel ? input.modelLabel : label}</th><td style="${TD}">${esc(String(spec[k]))}</td></tr>`)
    .concat(Object.entries(spec.extra ?? {}).map(([k, v]) => `<tr><th style="${TH}">${esc(k)}</th><td style="${TD}">${esc(v)}</td></tr>`))
    .join("");

  // 핵심 셀링포인트 — 번호 붙은 목록(예전 알약 모양은 3~5줄 문장을 담기에 좁았다)
  const pointsBlock = highlights?.length
    ? block(
        `${h2("이런 점이 좋아요")}<ol style="margin:0;padding-left:20px;font-size:15px;color:#222">${highlights
          .map((h, i) => `<li style="margin-bottom:${i === highlights.length - 1 ? 0 : 10}px;line-height:1.6">${esc(h)}</li>`)
          .join("")}</ol>`,
      )
    : "";

  const gallery = detailImages
    .map(
      (u) =>
        `<img src="${esc(u)}" alt="${esc(title)} 상세 이미지" style="display:block;width:100%;max-width:860px;margin:0 auto;border:0">`,
    )
    .join("\n");

  const compositionBlock = saleComposition?.length
    ? `<div style="padding:0 20px 32px">
    ${h2("판매 구성 안내")}
    <p style="margin:0 0 12px;font-size:14px;color:#444">아래 구성 중 주문 화면에서 선택한 구성이 발송됩니다.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <thead><tr><th style="padding:10px 14px;text-align:left;border:1px solid #e5e5e7;background:#f7f7f8">선택 옵션</th><th style="padding:10px 14px;text-align:left;border:1px solid #e5e5e7;background:#f7f7f8">구성 수량</th></tr></thead>
      <tbody>${saleComposition.map((item) => `<tr><td style="padding:10px 14px;border:1px solid #e5e5e7">${esc(item.label || "기본 구성")}</td><td style="padding:10px 14px;border:1px solid #e5e5e7">${item.units}개</td></tr>`).join("")}</tbody>
    </table>
  </div>`
    : "";

  const c = content ?? {};
  const contentBlock = (name: DetailBlock, heading: string, table = false) => {
    const lines = (c[name] ?? []).map((l) => l.trim()).filter(Boolean);
    return lines.length ? block(`${h2(heading)}${table ? pairTable(lines) : bullets(lines)}`) : "";
  };

  return `<div style="max-width:860px;margin:0 auto;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#111;line-height:1.7">

  <div style="text-align:center;padding:32px 20px 24px">
    ${spec.brand ? `<div style="font-size:13px;letter-spacing:.18em;color:#888;margin-bottom:10px">${esc(spec.brand)}</div>` : ""}
    <h1 style="margin:0 0 12px;font-size:26px;font-weight:700;line-height:1.35">${esc(title)}</h1>
    ${summary ? `<p style="margin:0;font-size:15px;color:#666">${esc(summary)}</p>` : ""}
  </div>

  <img src="${esc(heroImage)}" alt="${esc(title)}" style="display:block;width:100%;max-width:860px;margin:0 auto 32px;border:0">

  ${pointsBlock}

  ${compositionBlock}

  ${contentBlock("composition", "구성품")}

  ${gallery ? `<div style="margin:0 0 36px">${gallery}</div>` : ""}

  ${contentBlock("size", "사이즈 · 규격", true)}

  ${contentBlock("options", "옵션 안내")}

  ${contentBlock("usage", "사용 방법")}

  ${contentBlock("care", "관리 · 보관")}

  ${contentBlock("caution", "주의사항")}

  <div style="padding:0 20px 36px">
    ${h2("제품 사양")}
    <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}</table>
  </div>

  <div style="padding:0 20px 36px">
    ${h2("배송 · 교환 · 반품 · A/S 안내")}
    ${bullets(policyLines(policy, overseas?.mode))}
  </div>

  ${
    spec.kcCert
      ? `<div style="margin:0 20px 16px;padding:14px 16px;background:#f7f7f8;border-radius:8px;font-size:13px;color:#555">
    <b style="color:#111">KC 인증정보</b> · ${esc(spec.kcCert)}
  </div>`
      : ""
  }
  ${overseas ? overseasBlock(overseas) : consignmentNoticeHtml(supplier)}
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

