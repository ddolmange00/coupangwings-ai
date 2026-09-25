import type { PageLoad } from "./$types";

/** S8 새 초안 — 주소의 SKU(origin·no·keyword)만 읽는다. 진입은 부르지 않는다(C-4 — [초안 만들기]를 눌러야 외부 조회) */
export const load: PageLoad = ({ url }) => {
  const origin = url.searchParams.get("origin");
  const no = url.searchParams.get("no")?.trim() ?? "";
  const keyword = url.searchParams.get("keyword")?.trim() ?? "";
  // SKU 화면이 실은 판정(lib/margin.ts judgeSale) — 표시 전용 경고. 초안은 [초안 만들기] 때 도매꾹 상세로 다시 판정한다
  const judgement = url.searchParams.get("judgement");
  return {
    origin: origin === "supply" || origin === "dome" ? (origin as "supply" | "dome") : null,
    no: /^\d{1,20}$/.test(no) ? no : null,
    keyword,
    judgement: judgement === "추천" || judgement === "비추천" || judgement === "판단 보류" ? judgement : null,
    judgementReason: url.searchParams.get("reason")?.trim().slice(0, 300) || null,
  };
};
