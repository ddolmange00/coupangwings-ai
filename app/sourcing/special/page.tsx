import Link from "next/link";
import SourcingChrome from "../SourcingTabs";

export const dynamic = "force-dynamic";

/**
 * 특수상품 안내 — 인증·자격·신고가 필요한 카테고리를 원할 때 찾아보는 참고 페이지.
 * (대표님 2026-08-18: "특수 상품들은 따로 페이지에다가 … 원할 때 볼 수 있게 분리")
 *
 * 내용은 2026-08-18 인허가 전수 조사(safetykorea 품목 원문 · easylaw · 쿠팡 판매자
 * 정책 원문 대조) 기반이며, 실제 차단·경고는 defaults/legal_gates.json 게이트가
 * 소싱·등록 화면에서 자동으로 수행한다 — 이 페이지는 사람이 읽는 지도다.
 */

const GROUPS: {
  tone: string;
  title: string;
  note: string;
  items: { name: string; need: string }[];
}[] = [
  {
    tone: "red",
    title: "🚫 판매 불가 — 경로 자체가 없음",
    note: "법·플랫폼이 통신판매를 막아둔 것들. 소싱 대상에서 제외하십시오.",
    items: [
      { name: "주류 (전통주 포함)", need: "통신판매는 제조자 승인자만 — 재판매 셀러 불가 (국세청 고시)" },
      { name: "담배 · 전자담배 (니코틴)", need: "통신판매 자체 금지 (담배사업법)" },
      { name: "의약품 (동물용 포함)", need: "약국 개설자만 판매 가능" },
      { name: "콘택트렌즈 · 도수 안경", need: "온라인 판매 전면 금지" },
      { name: "농약 · 유해화학물질", need: "쿠팡 전면 금지 / 택배 취급 불가" },
      { name: "총포·도검·화약·모의총포", need: "쿠팡 전면 금지" },
      { name: "살아있는 동물 · 박제", need: "쿠팡 판매 금지 목록" },
    ],
  },
  {
    tone: "amber",
    title: "📋 자격·등록·신고가 있어야 가능",
    note: "사업자가 별도 절차를 밟으면 팔 수 있는 것들 — 밟기 전까지는 취급하지 않는 게 맞습니다.",
    items: [
      { name: "건강기능식품 (홍삼·비타민·유산균 등)", need: "건강기능식품 판매업 신고" },
      { name: "의료기기 (저주파·마사지기·온열기 등)", need: "판매업 신고 — 2024년 개정으로 자택 주소 신고 가능·시설 요건 없음·처리 3일(진입장벽 낮음). 면제 8품목: 콘돔·전자체온계·귀/피부 적외선체온계·자동 전자혈압계·결합형 혈당측정기·색조표시식체온계·자가진단 앱 탑재기기" },
      { name: "화장품 해외직구 대행·수입알선", need: "화장품책임판매업 등록 (⚠️ 국내 완제품 재판매는 등록 불요 — 원문 확인)" },
      { name: "생활화학제품 (세제·방향제·향초·디퓨저·살균제)", need: "안전확인대상 신고·확인·승인 제품만" },
      { name: "가스용품 (부탄가스·캠핑버너)", need: "제조허가/수입등록 + 사전검사 + KC" },
      { name: "소방용품 (소화기·경보기)", need: "형식승인·성능인증 + 제품검사 + KC" },
      { name: "정수기 · 수도자재 · 오물분쇄기", need: "품질검사 신고 / 위생안전 인증" },
      { name: "의약외품 (생리대·보건용 마스크·치약·손소독제)", need: "판매 신고 제도 자체가 없음 — 셀러 무요건. 단 제조업 신고·품목허가된 정품만(불법 제품 판매는 5년/5천만원, 약사법 §61) · 소분 금지" },
      { name: "해외식품 구매대행", need: "수입식품 구매대행업 등록" },
    ],
  },
  {
    tone: "blue",
    title: "🔖 KC·전파 인증번호가 있어야 가능 — 공급사에서 번호를 받으면 진행 가능",
    note: "번호 없이 등록하면 처벌·과태료 대상입니다. 위탁판매·구매대행도 법문상 책임 대상에 포함됩니다.",
    items: [
      { name: "전기용품 전반 (충전기·조명·가전·배터리)", need: "KC 안전인증/안전확인 — 미인증 '판매자'도 형사처벌(3년/3천만원, 전안법 §49①). 인증번호는 텍스트 게시 의무('상세페이지 참조' 불가 — 공정위 고시 Ⅳ.2)" },
      { name: "어린이제품 (만 13세 이하 대상 전부)", need: "KC — 법 §2 12호가 '나머지 전부'를 공급자적합성 대상으로 포괄. 위탁 판매자 위반은 과태료, 직접 수입하면 형사처벌" },
      { name: "무선기기 (블루투스·WiFi·드론·무선충전)", need: "전파 적합성평가 번호(R-…) — 판매는 형사(3년/3천), 인터넷에 올려두기만 해도 과태료 500만원(전파법 §89의3). IR 리모컨·보조배터리는 전파 대상 제외(전기 KC는 별개)" },
      { name: "생활용품 안전확인 대상 (헬멧·헬스기구·자전거·킥보드·도어록·온열팩)", need: "구분별 KC 표시" },
      { name: "안전기준준수 대상 (섬유제품·가죽·선글라스·텐트·우산·매트리스·장신구)", need: "안전기준 준수 + 표시 의무 — 공급사 표시 확인" },
      { name: "자동차 안전부품 (타이어·브레이크액·안전띠)", need: "부품자기인증 / 안전확인" },
      { name: "압력솥 · 가스라이터 · 물놀이기구", need: "안전인증대상 생활용품" },
    ],
  },
  {
    tone: "neutral",
    title: "🔞 연령 제한만 — 추가 자격 없이 가능",
    note: "성인 카테고리 등록 + 19금 설정으로 판매 가능한 것들입니다.",
    items: [
      { name: "성인용품 (성기구·성인의류)", need: "성인 카테고리 + 19금 설정만 — 별도 인허가 불요. 일반 콘돔은 의료기기지만 신고 면제(시행규칙 §38 1호 원문 확인). ⚠️ 러브젤(개인용 윤활제)은 의료기기 3등급 → 판매업 신고 필요, 요철·약물주입 특수콘돔은 청소년유해물건" },
      { name: "레이저용품 (포인터·프리젠터·거리측정기)", need: "미성년자 판매 불가 + 휴대용 레이저는 KC 안전확인 대상" },
      { name: "환각물질류 (부탄가스·아산화질소·시너)", need: "미성년자 판매 불가. 휴대용 부탄캔(1L 미만)은 판매 허가 없이 가능(액법 시행령 §3②)" },
      { name: "도검류 (칼날 15cm↑ / 잭나이프 6cm↑)", need: "온라인 판매·광고 자체 금지(총포도검법 §8). 주방용 칼·낫·도끼는 판매 가능" },
    ],
  },
  {
    tone: "neutral",
    title: "✅ 무요건이지만 놓치기 쉬운 의무 3가지",
    note: "추천 카테고리 안에서도 이것만은 지켜야 합니다 — 전부 셀러 본인에게 직접 적용되는 조항입니다.",
    items: [
      { name: "주방 조리도구·식기", need: "'식품용' 표시 확인 — 기구는 판매자도 표시의무자(표시광고법 시행규칙 §4 7호). 기준 부적합 기구 판매는 5년/5천만원(식품위생법 §95)" },
      { name: "반려동물 사료·간식", need: "판매업 등록은 불요하지만 성분등록·수입신고 정품 + 표시 + 유통기한 확인 의무 — 위반 시 3년/3천만원(사료관리법 §14·§33)" },
      { name: "세제·방향제류 상세페이지", need: "'무독성'·'환경친화적' 문구 금지, 승인 없는 '살균·항균' 소구 금지 — 셀러가 쓴 광고 문구가 직접 위반이 됨(화학제품안전법 §34, 3년/3천만원)" },
      { name: "일반 가공식품 (국내 포장 완제품)", need: "영업신고 불요 확정(신고 대상은 300㎡ 이상 점포·소분·자기상표 OEM뿐 — 식품위생법 시행령 §21 원문 확인). 유통기한·표시사항 확인은 필수" },
      { name: "화장품 (국내 완제품 재판매)", need: "등록 불요 확정(식약처 Q&A 원문). 단 공급사의 책임판매업 등록증 확인·보관 — 미등록 업체 제품 판매는 셀러가 3년/3천만원" },
    ],
  },
];

const TONE: Record<string, string> = {
  red: "border-red-200 dark:border-red-900/50",
  amber: "border-amber-200 dark:border-amber-800/50",
  blue: "border-blue-200 dark:border-blue-900/50",
  neutral: "border-neutral-200 dark:border-neutral-800",
};

export default function SpecialCategories() {
  return (
    <div className="space-y-6">
      <SourcingChrome
        active="categories"
        subtitle="특수상품 안내 — 인증·자격·신고가 필요한 카테고리 지도"
      />
      <p className="text-xs text-neutral-500">
        2026-08-18 조사 기준(safetykorea 품목 원문 · easylaw · 쿠팡 판매자 정책 대조). 소싱·등록
        화면의 법적 게이트가 이 내용을 자동으로 걸러주지만, 여기는 &ldquo;왜 걸리는지&rdquo;를
        찾아보는 페이지입니다. 법령은 개정되므로 실제 진입 전 재확인하십시오.{" "}
        <Link href="/sourcing/categories" className="underline">
          ← 수집 범위 선택으로
        </Link>
      </p>

      {GROUPS.map((g) => (
        <section
          key={g.title}
          className={`overflow-hidden rounded-xl border bg-white dark:bg-neutral-900 ${TONE[g.tone]}`}
        >
          <div className="border-b border-neutral-100 px-4 py-3 dark:border-neutral-800">
            <h2 className="text-sm font-semibold">{g.title}</h2>
            <p className="mt-0.5 text-xs text-neutral-500">{g.note}</p>
          </div>
          <div className="divide-y divide-neutral-50 dark:divide-neutral-800/60">
            {g.items.map((item) => (
              <div key={item.name} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[16rem_1fr]">
                <span className="text-sm font-medium">{item.name}</span>
                <span className="text-xs text-neutral-500">{item.need}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
