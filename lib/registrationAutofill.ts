import type { AutofillDraftResult, DraftsAutofillRes, RegisterPrepare } from "../ui/src/lib/api/contract/drafts";
import type { DetailBlock } from "../ui/src/lib/api/contract/detailContent.ts";
import type { SourcingMode } from "../ui/src/lib/api/contract/overseas.ts";
import { isDetailReference } from "../ui/src/lib/api/contract/productNotices.ts";
import {
  emptyRegistration,
  liveAutoMarks,
  sellerModelCode,
  type AutoLeft,
  type AutoMark,
  type DraftRegistration,
} from "../ui/src/lib/api/contract/registration.ts";
import { isNotAMaker, isRealMaker, isRealModel, isRealSpecValue, isUsableModel } from "../ui/src/lib/api/contract/specValues.ts";
import {
  ATTR_PREFILL,
  canRegister,
  formFromPrepare,
  isOtherGoodsGroup,
  normalizeAttr,
  noticeGroupHits,
  noticeGroupTieBreak,
  noticeImages,
  noticeInputs,
  optionCovered,
  registerGate,
  type GateItem,
  type RegisterForm,
} from "../ui/src/lib/review/register.ts";

/**
 * **승인된 초안의 빈 칸 자동 채우기**(대표님 2026-10-11 "승인대기 초안 등록 막히는 칸들 자동으로 채우게 해줘"). 순수 함수(시험 대상).
 *
 * 🔴 모든 자동 값은 출처가 있다 — 출처 표시(registration.auto)에 사람이 읽는 말로 남기고 화면이 "자동 · 출처"로 보인다.
 * 🔴 사람이 저장한 값은 덮지 않는다 — 빈 칸만 채운다(저장된 등록 입력이 이긴다). 저장값이 이상해 보이면 경고만 한다.
 * 🔴 근거가 없으면 비워 두고 이유를 적는다(left) — 지어내지 않는다.
 * 🔴 '공급사 미제공'은 공급사 상세 **글과 사진 전부**를 읽었는데 그 항목이 없을 때만(대표님: "봇이 오류나서 그냥 못가져온 거를 미제공이라고 오판하지 않게").
 *    하나라도 못 읽었으면 비우고 "… · 다시 시도"(retry). 해외 초안은 공급사 상세가 없어 사람이 넣는다.
 * 사람만 하는 것(법무 확인·인증 사유·이미지 문구 확인·사진 사용권·근거 없는 초안의 판매가·승인요청)은 건드리지 않는다.
 * '품명'·'품명 및 모델명' 고시는 저장하지 않는다 — 등록 화면이 상품명·모델명으로 그때그때 만든다(noticeSuggestion · 사람이 고치면 따라간다).
 */

/** 서버가 모은 사실 — 등록 재료(prepare)에 없는 것 */
export interface AutofillFacts {
  /** 공급처 상품번호(초안 supplyNo) — 판매자 품번 DG-번호의 재료 */
  supplyNo: string;
  mode: SourcingMode;
  /** 이미지 문구 검사가 옮겨 적은 초안 사진 글자(draft_image_scan.lines_json) — 없으면 빈 배열 */
  ocr: readonly { url: string; lines: readonly string[] }[];
  /** 초안 내용 블록(구성품·주의사항 …) — 원문(사진 글자) 근거가 확인된 줄 또는 사람이 쓴 줄 */
  detail: Partial<Record<DetailBlock, { lines: readonly string[]; from: string }>>;
  /** 공급사 상세 원문 읽기(lib/supplierRead.ts — 상세 글 + 상세 사진 전부의 글자). 아직 안 읽었으면 null */
  supplier?: SupplierReadView | null;
}

/** 공급사 상세 원문 읽기 결과(lib/supplierRead.ts SupplierRead 와 같은 모양 — 화면 시험이 서버 모듈을 끌어오지 않게 여기서 모양만 적는다) */
export interface SupplierReadView {
  descOk: boolean;
  desc: readonly { key: string; text: string }[];
  images: readonly { url: string; section: string; ok: boolean; lines: readonly string[] }[];
  total: number;
  covered: number;
  error: string | null;
}

export interface AutoFill {
  field: string;
  label: string;
  value: string;
  source: string;
}

export interface AutofillOutcome {
  /** 저장할 등록 입력(저장값 + 채운 칸 + 출처 표시) */
  registration: DraftRegistration;
  /** 이번에 채운 칸 */
  filled: AutoFill[];
  /** 근거가 없어 비운 칸과 이유 */
  left: AutoLeft[];
  /** 채우지는 않았지만 사람이 봐야 할 기존 값(대륙 원산지 · 회사 이름이 아닌 제조자 …) */
  warnings: string[];
  /** 저장할 것이 바뀌었나(출처 표시·못 채운 칸 목록 포함 — 사유 글 차이는 바뀐 것으로 보지 않는다) */
  changed: boolean;
}

/** 품질보증기준 표준 문구 — 소비자기본법 시행령 소비자분쟁해결기준을 따른다는 사실 그대로 */
export const QUALITY_STANDARD = "관련 법 및 소비자분쟁해결기준에 따름";
export const NOT_APPLICABLE = "해당 없음";
export const ALL_CARS = "차종 공용";
export const NOT_PROVIDED = "공급사 미제공";
/** '공급사 미제공'의 출처 — 몇 장을 다 읽었는지 적는다 */
export const notProvidedSource = (total: number) => `공급사 미제공(상세 글·사진 ${total}장 모두 확인)`;

const blank = (v: string | null | undefined) => !(v ?? "").trim();
const compact = (s: string) => s.replace(/\s+/g, "");

// ─────────────────────────────────────────────────────────────────────────
// 나라 이름 — 원산지는 목록에 있는 나라와 **정확히** 같을 때만 자동으로 넣는다
// ─────────────────────────────────────────────────────────────────────────

const COUNTRIES = new Set([
  "국산", "한국", "대한민국", "중국", "베트남", "일본", "미국", "대만", "홍콩", "태국", "인도", "인도네시아", "말레이시아", "필리핀", "싱가포르",
  "방글라데시", "캄보디아", "미얀마", "라오스", "파키스탄", "스리랑카", "몽골", "우즈베키스탄", "터키", "튀르키예", "이스라엘",
  "독일", "이탈리아", "프랑스", "영국", "스페인", "포르투갈", "폴란드", "체코", "헝가리", "루마니아", "네덜란드", "벨기에", "스위스", "오스트리아",
  "스웨덴", "덴마크", "노르웨이", "핀란드", "러시아", "우크라이나", "캐나다", "멕시코", "브라질", "칠레", "페루", "콜롬비아", "아르헨티나",
  "호주", "뉴질랜드", "남아프리카공화국", "이집트", "모로코", "튀니지",
]);

/** 나라 이름과 정확히 같으면 그 이름("중국산" → 중국). 아니면 null */
export function countryExact(value: string | null | undefined): string | null {
  const v = (value ?? "").replace(/\s+/g, "").trim();
  if (COUNTRIES.has(v)) return v;
  const stem = v.replace(/산$/, "");
  return stem !== v && COUNTRIES.has(stem) ? stem : null;
}

// ─────────────────────────────────────────────────────────────────────────
// 사진 글자(OCR) — "라벨 : 값". 한 줄에 여러 항목이 이어진 표("모델명: A  제조국: 중국 | 재질: PP")는 항목마다 자른다
// ─────────────────────────────────────────────────────────────────────────

/** 상품정보고시 표에 나오는 라벨 — 한 사진에 이 중 3가지 이상이 있어야 고시 사진으로 본다 */
const NOTICE_LABELS: readonly RegExp[] = [
  /품\s*명/, /모델\s*명|품\s*번/, /제조\s*(자|사|원)|수입\s*(자|원)/, /제조\s*국|원산지/, /재\s*질|소\s*재/, /크\s*기|치\s*수|사이즈|규\s*격/,
  /색\s*상|컬러/, /주의\s*사항|취급\s*(시|방법)/, /품질\s*보증/, /출시|제조\s*[년연]\s*월/, /구성\s*품|제품\s*구성/, /KC|인증/, /A\s*\/\s*S|소비자\s*상담/,
];

/** 고시 사진 — 라벨이 3가지 이상 보이는 사진(등록 화면이 고를 수 있는 사진 안에서만) */
export function noticePhotos(ocr: AutofillFacts["ocr"], allowed: readonly string[]): { url: string; lines: readonly string[] }[] {
  // 검사한 주소(렌더 원본)와 등록 사진 주소(http→https 로 바뀌었을 수 있다)를 스킴을 떼고 맞춘다 — 근거 사진은 등록 사진 주소 그대로 쓴다(imageClaims scanGate 와 같은 비교)
  const bare = (u: string) => u.replace(/^https?:/i, "");
  return ocr.flatMap((page) => {
    const url = allowed.find((a) => bare(a) === bare(page.url));
    return url && NOTICE_LABELS.filter((label) => page.lines.some((l) => label.test(l))).length >= 3 ? [{ url, lines: page.lines }] : [];
  });
}

/** 다음 항목 라벨("… 제조국:" 처럼 짧은 말 + 쌍점) — 값은 여기서 끊는다 */
const NEXT_LABEL = /\s+[가-힣A-Za-z()/]{1,12}\s*[:：]/;

/**
 * "라벨 : 값" 의 값 — 다음 라벨 · " / " · "|" · 두 칸 이상 띄움에서 자른다. 자른 뒤에도 쌍점이 남으면(항목 경계를 모름) 값이 아니다.
 */
export function cutOcrValue(raw: string): string | null {
  let v = raw;
  for (const stop of [/\s{2,}/, /\s\/\s/, /\|/, NEXT_LABEL]) {
    const m = stop.exec(v);
    if (m) v = v.slice(0, m.index);
  }
  v = v.trim();
  return v && !/[:：]/.test(v) ? v : null;
}

/** 줄을 항목 조각으로 — "|" · " / " · 두 칸 이상 띄움에서 나눈다 */
const segments = (line: string) => line.split(/\s*\|\s*|\s+\/\s+|\s{2,}/).map((s) => s.trim()).filter(Boolean);

/** "라벨 : 값" — 같은 줄(조각)에 쌍점으로 이어진 값만(라벨과 값이 다른 줄이면 짝을 확신할 수 없다) */
export function ocrValue(ocr: AutofillFacts["ocr"], label: RegExp, valid: (v: string) => string | null): { value: string; line: string } | null {
  const re = new RegExp(`^(?:${label.source})\\s*[:：]\\s*(.+)$`, "i");
  for (const page of ocr) {
    for (const line of page.lines) {
      for (const seg of segments(line)) {
        const m = re.exec(seg);
        const cut = m ? cutOcrValue(m[m.length - 1] ?? "") : null;
        const v = cut ? valid(cut) : null;
        if (v) return { value: v, line: line.trim() };
      }
    }
  }
  return null;
}

const ocrSource = (line: string) => `사진 글자 "${line.length > 60 ? `${line.slice(0, 60)}…` : line}"`;

/** 사진 글자 값 검사 — 맞으면 넣을 값, 아니면 null */
const madeInValue = (v: string) => countryExact(v);
/** 제조자 — 회사 하나(40자 이하 · 쉼표·빗금·'및' 없음) · 회사 이름(OEM·협력사·수입제품 아님) */
const makerValue = (v: string) => ([...v].length <= 40 && !/[,，/·&]|\s및\s|\s외\s/.test(v) && isRealMaker(v) && !isNotAMaker(v) ? v : null);
/** 모델명 — 30자 이하 · 띄어쓰기 뒤 한글 말 없음(다음 항목이 붙은 것) · 한글 4자 이상 연속 없음(상품명) */
const modelValue = (v: string) => (isRealModel(v) && [...v].length <= 30 && !/\s[가-힣]/.test(v) && !/[가-힣]{4,}/.test(v) ? v : null);

// ─────────────────────────────────────────────────────────────────────────
// 상품 분류 판정(보수적) — '…에 한함' 항목이 이 상품에 해당하나
// ─────────────────────────────────────────────────────────────────────────

/** 자동차에 쓰는 물건인가 */
const CAR_WORD = /자동차|차량|카\s*용품|차\s*용품/;
/** 모든 차종에 맞는다고 적혀 있나 */
const ALL_CAR_WORD = /공용|범용|모든\s*차[량종]?|전\s*차종/;
const CAR_GROUP = /자동차\s*용품/;

/**
 * '…에 한함' 항목 — 🔴 자동으로 '해당 없음'이라 하지 않는다(검수 2026-10-11 M5: 자동차용품 그룹·경로면 자기인증 부품·연료절감장치·첨가제 여부를
 * 상품명만으로 가릴 수 없다). 다른 그룹의 '…에 한함'(의료기기 허가번호 · 수입제품 수입자 · 승인대상 효능 …)도 판정 근거가 없다.
 */
function onlyForDecision(field: string, carGoods: boolean): { leave: string } | undefined {
  if (!/에\s*한함/.test(field)) return undefined;
  if (carGoods) return { leave: "자동차용품의 '…에 한함' 항목(자기인증 부품·연료절감장치·첨가제)은 자동으로 '해당 없음'이라 하지 않습니다 — 사람이 확인하십시오" };
  return { leave: "이 상품이 그 대상인지 자동으로 판정할 근거가 없습니다 — 사람이 확인하십시오" };
}

// ─────────────────────────────────────────────────────────────────────────
// 필수 구매옵션
// ─────────────────────────────────────────────────────────────────────────

/** 상품명 개수 말 → 쿠팡 단위 후보(앞이 먼저) */
const COUNT_UNITS: readonly { word: RegExp; prefs: readonly string[] }[] = [
  { word: /^(개입|개|입|p|pcs)$/i, prefs: ["개입", "개", "입"] },
  { word: /^(매입|매|장)$/, prefs: ["매", "매입", "장"] },
];
const COUNT_IN_TITLE = /(\d+)\s*(개입|매입|개|매|장|입|pcs|p)(?![월년a-z])/gi;

/** 상품명의 개수("10개" "4p") — 서로 다른 숫자가 둘 이상이면 ambiguous(어느 것이 한 봉 개수인지 모른다) */
export function titleCount(title: string): { n: number; word: string } | null | "ambiguous" {
  const hits = [...title.matchAll(COUNT_IN_TITLE)].map((m) => ({ n: Number(m[1]), word: m[2]! })).filter((h) => h.n >= 1 && h.n <= 10_000);
  if (!hits.length) return null;
  return new Set(hits.map((h) => h.n)).size > 1 ? "ambiguous" : hits[0]!;
}

type MandatoryAttr = NonNullable<RegisterPrepare["meta"]>["mandatoryAttributes"][number];

function countValue(a: MandatoryAttr, count: { n: number; word: string }): string {
  const allowed = a.usableUnits.length > 0 ? a.usableUnits : a.basicUnit ? [a.basicUnit] : [];
  const prefs = COUNT_UNITS.find((u) => u.word.test(count.word))?.prefs ?? [count.word];
  const unit = allowed.length ? prefs.find((u) => allowed.includes(u)) : prefs[0];
  return unit ? `${count.n}${unit}` : "";
}

const GARMENT_CATEGORY = /의류|신발|운동화|구두|속옷|양말|잠옷|티셔츠|바지|치마|원피스|자켓|재킷|코트|셔츠|레깅스/;
const FREE_SIZE = /^(?:FREE|ONE\s*SIZE|프리|프리\s*사이즈|FREE\s*SIZE|원\s*사이즈)$/i;
/** 사이즈가 없는 잡화 — 가방·파우치·지갑·네임텍·카드홀더·케이스 */
const NO_SIZE_GOODS = /가방|백팩|파우치|지갑|네임\s*[텍택태]|러기지\s*[택텍태]|카드\s*홀더|카드\s*케이스|케이스/;
/** 옷·신발 사이즈 말 — S/M/L/XL · 85~115 · 230~280mm(신발) · '사이즈 95' */
const GARMENT_TOKEN = /(?<![A-Za-z0-9])(?:XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL)(?![A-Za-z0-9])|(?<!\d)(?:85|90|95|100|105|110|115)(?!\d|\s*(?:mm|cm|m|ml|g|kg|L|매|개|장|p))|(?<!\d)2[2-9]\d\s*mm|사이즈\s*[:：]?\s*\d/i;

/** 사양 색상 → 색 목록(쉼표·빗금·가운뎃점으로 나열) */
const colorList = (color: string | undefined) => (color ?? "").split(/[,，/·&]|\s+및\s+/).map((c) => c.trim()).filter(Boolean);

/** 색 이름 — [대표 이름, 쓰는 말들]. 상품명에 있는 말을 그대로 쓴다 */
const TITLE_COLORS: readonly (readonly [string, readonly string[]])[] = [
  ["블랙", ["블랙", "검정색", "검정", "검은색"]],
  ["화이트", ["화이트", "흰색", "하얀색", "화이트색"]],
  ["그레이", ["그레이", "회색"]],
  ["네이비", ["네이비", "남색"]],
  ["베이지", ["베이지"]],
  ["브라운", ["브라운", "갈색"]],
  ["레드", ["레드", "빨간색", "빨강"]],
  ["핑크", ["핑크", "분홍색", "분홍"]],
  ["블루", ["블루", "파란색", "파랑"]],
  ["그린", ["그린", "초록색", "초록", "녹색"]],
  ["옐로우", ["옐로우", "옐로", "노란색", "노랑"]],
  ["퍼플", ["퍼플", "보라색", "보라"]],
  ["투명", ["투명"]],
  ["실버", ["실버", "은색"]],
  ["골드", ["골드", "금색"]],
  ["아이보리", ["아이보리"]],
  ["카키", ["카키"]],
];
/** 색 말 뒤에 오면 색이 아니라 다른 말의 일부인 말("블루 라이트" · "레드 와인" · "골드 키위" …) */
const COLOR_MODIFIERS = ["라이트", "와인", "키위", "티", "톤", "계열", "빛", "펄", "메탈", "그라데이션", "체크", "스트라이프", "도트", "포인트", "베리", "오션", "스카이", "라벨", "벨벳", "하트", "스타", "문"];

/**
 * 상품명의 색 — 다른 글자에 붙지 않은 말이고(반투명 ✕ · 그린티 ✕), 뒤에 꾸밈말(라이트·와인·키위 …)이 오지 않을 때.
 * 괄호 안("(블랙)")이거나 앞에 '색상'·'컬러'가 있으면 뒤의 말과 상관없이 색이다. 대표 이름이 같은 것은 하나로 센다.
 */
export function titleColors(title: string): { canon: string; word: string }[] {
  const out: { canon: string; word: string }[] = [];
  for (const [canon, words] of TITLE_COLORS) {
    for (const word of words) {
      const re = new RegExp(`(?<![가-힣A-Za-z])${word}(?=$|[^가-힣A-Za-z]|색)`, "g");
      let hit = false;
      for (const m of title.matchAll(re)) {
        const at = m.index ?? 0;
        const before = title.slice(0, at);
        const after = title.slice(at + word.length).replace(/^색/, "");
        const inParens = before.lastIndexOf("(") > before.lastIndexOf(")") && /^[^()]*\)/.test(after);
        const labeled = /(?:색상|컬러)\s*[:：]?\s*$/.test(before);
        const next = /^\s+([가-힣A-Za-z]+)/.exec(after)?.[1] ?? "";
        const modified = next !== "" && COLOR_MODIFIERS.some((w) => next.startsWith(w));
        if (inParens || labeled || !modified) {
          hit = true;
          break;
        }
      }
      if (hit) {
        if (!out.some((c) => c.canon === canon)) out.push({ canon, word });
        break;
      }
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// 고시 항목 — 참조 사진 · 3단('공급사 미제공')
// ─────────────────────────────────────────────────────────────────────────

/** 고시 항목 → 사진 글자에서 찾을 라벨(상세페이지 참조의 근거). 없으면 참조로 채우지 않는다 */
const REF_LABEL: readonly { field: RegExp; label: RegExp }[] = [
  { field: /주의/, label: /주의\s*사항|취급\s*(시|방법)/ },
  { field: /구성/, label: /구성\s*품|제품\s*구성/ },
  { field: /출시/, label: /출시\s*[년연]?\s*월|출시\s*일/ },
  { field: /제조\s*[년연]\s*월|제조연월/, label: /제조\s*[년연]\s*월|제조\s*일자/ },
  { field: /제조자|제조사/, label: /제조\s*(자|사|원)/ },
  { field: /크기|치수/, label: /크\s*기|치\s*수|사이즈|규\s*격/ },
  { field: /소재|재질/, label: /재\s*질|소\s*재/ },
  { field: /색상/, label: /색\s*상|컬러/ },
  { field: /중량|무게/, label: /중\s*량|무\s*게/ },
  { field: /사용\s*연령/, label: /사용\s*연령|권장\s*연령/ },
  { field: /사용\s*방법|사용목적/, label: /사용\s*방법|사용법/ },
];
/** 참조로 채우면 안 되는 항목 — 인증·허가(고시 Ⅳ.2) · 원산지(대외무역법 — 값으로) · 연락처 · 품명·모델명 · 품질보증 · '…에 한함' · 수입신고 */
const NO_REFERENCE = /인증|허가|KC|신고번호|승인번호|합격증|원산지|제조국|전화|품명|모델명|품질\s*보증|에\s*한함|수입\s*신고/;

const LEFT_REASON: readonly { field: RegExp; reason: string }[] = [
  { field: /수입\s*신고/, reason: "수입신고 문구 여부는 공급사 수입 서류로만 알 수 있습니다 — 사람이 확인하십시오" },
  { field: /적용\s*차종/, reason: "적용 차종이 상품명·사양에 없습니다('공용'·'범용' 표기 없음) — 맞는 차종을 직접 넣으십시오" },
];

/** 3단 항목 — 공급사 자료를 다 읽었는데 없으면 '공급사 미제공'. present = 공급사 자료에 그 항목 말이 보이면(값을 못 뽑았어도) 사람에게 */
const TIER3: readonly { field: RegExp; label: string; present: RegExp }[] = [
  { field: /출시/, label: "출시년월", present: /출시|제조\s*[년연]\s*월|제조\s*일|생산\s*[년연]\s*월/ },
  { field: /^제조자/, label: "제조자", present: /제조\s*(?:자|사|원|업체)|메이커|manufactur/i },
  { field: /취급/, label: "주의사항", present: /주의|경고|취급\s*(?:시|방법|주의)/ },
  { field: /구성/, label: "구성품", present: /구성\s*품|구성\s*[:：]|세트\s*구성|패키지\s*구성|포함\s*품목/ },
];

/** 자료 하나를 읽은 상태 — ok 가 아니면 why 에 사유 */
export interface SourceRead {
  name: string;
  ok: boolean;
  why: string | null;
}

/**
 * 출처별 읽기 상태.
 *   공급사 상세: 등록 재료가 도매꾹 상세(getItemView)를 읽어 공급사 원문(supplierFacts)을 실었나
 *   공급사 상세 글·사진: 상세설명 글을 받았고 상세 사진을 **전부**(N/N) 글자로 읽었나(lib/supplierRead.ts — 일괄 scan=1 이 읽는다)
 *   초안 사진 검사: 이미지 문구 검사가 오류 없이 지금 초안 사진을 다 읽었나 — 주의 문구·고시 참조 사진의 재료(미제공 판정 재료는 아니다)
 */
export function sourceReads(p: RegisterPrepare, facts: AutofillFacts): { overseas: boolean; detail: SourceRead; content: SourceRead; scan: SourceRead } {
  const overseas = facts.mode !== "domestic";
  const detail: SourceRead = p.source.supplierFacts
    ? { name: "공급사 상세", ok: true, why: null }
    : { name: "공급사 상세", ok: false, why: overseas ? "해외 초안 — 공급사 상세 없음" : "도매꾹 공급사 상세(getItemView) 원문을 받지 못했습니다" };
  const s = facts.supplier ?? null;
  const content: SourceRead = !s
    ? { name: "공급사 상세 글·사진", ok: false, why: "공급사 상세 글·사진을 아직 읽지 않았습니다" }
    : !s.descOk
      ? { name: "공급사 상세 글·사진", ok: false, why: `공급사 상세 글을 받지 못했습니다${s.error ? `(${s.error.slice(0, 120)})` : ""}` }
      : s.covered < s.total || s.images.some((i) => !i.ok)
        ? { name: "공급사 상세 글·사진", ok: false, why: `공급사 상세 사진 ${s.total}장 중 ${s.covered}장만 읽음` }
        : { name: "공급사 상세 글·사진", ok: true, why: null };
  return { overseas, detail, content, scan: scanRead(p, facts) };
}

function scanRead(p: RegisterPrepare, facts: AutofillFacts): SourceRead {
  const name = "이미지 문구 검사";
  const scan = p.imageScan;
  if (!scan) return { name, ok: false, why: "검사를 아직 하지 않았습니다" };
  if (scan.error) return { name, ok: false, why: `일부를 읽지 못했습니다(${scan.error.slice(0, 120)})` };
  const bare = (u: string) => u.replace(/^https?:/i, "");
  const scanned = new Set(scan.urls.map(bare));
  const read = new Set(facts.ocr.map((pg) => bare(pg.url)));
  const photos = p.registrationImages ?? [];
  const unscanned = [p.hero.url, ...photos].filter((u) => u && !scanned.has(bare(u)));
  if (unscanned.length) return { name, ok: false, why: `검사 뒤 바뀐 사진 ${unscanned.length}장을 읽지 않았습니다` };
  const noText = photos.filter((u) => !read.has(bare(u)));
  if (noText.length) return { name, ok: false, why: `사진 ${noText.length}장의 글자 원문이 저장돼 있지 않습니다` };
  return { name, ok: true, why: null };
}

/** 공급사 상품 설명(item 칸)의 글·사진 글자 줄 — 이 상품의 정보(다른 상품 목록·교환·반품·배송 안내는 뺀다) */
function supplierItemLines(s: AutofillFacts["supplier"]): string[] {
  if (!s) return [];
  return [...supplierDescLines(s), ...s.images.filter((i) => i.section === "item").flatMap((i) => i.lines)];
}

/** 공급사 상세 **글**(item 칸)의 줄 — 다른 상품 목록·정책 문단을 뺀 것 */
function supplierDescLines(s: AutofillFacts["supplier"]): string[] {
  return s ? s.desc.filter((d) => d.key === "item").flatMap((d) => productDescLines(d.text)) : [];
}

/** 다른 상품 목록의 머리말 — "상품공급사 추천상품" · "추천상품" · "함께 본 상품" · "다른 상품" … */
const OTHER_PRODUCTS_HEAD = /^(?:상품\s*)?공급사\s*추천\s*상품|^추천\s*상품|^함께\s*(?:본|보면\s*좋은|구매한)\s*상품|^다른\s*상품|^연관\s*상품|^관련\s*상품|^이\s*상품과\s*함께/;
/** 교환·반품·배송·AS 안내 — 상품 사실이 아니다(공급사 공통 정책 문단) */
const POLICY_LINE = /교환|반품|환불|청약\s*철회|배송비|왕복|택배|발송|출고|운임|주문\s*건|A\/?S|무상|유상|고객\s*부담|소비자\s*부담|임의\s*반품|공급\s*업체|공급사에게/;

/**
 * 공급사 상세 글 → 이 상품의 줄. 🔴 실측(2026-10-11 운영 supply:36398481): item 칸이 "상품공급사 추천상품 / 01 / 51594838 / [시즌오프] … / 1550 원 …"
 * 처럼 **다른 상품 목록**으로 시작했다 — 머리말부터 목록 줄(순번 · 상품번호 · 그 다음 줄 상품명 · 가격)이 끝날 때까지 뺀다.
 * 교환·반품·배송 안내 문단(supply:29606839 "교환이나 반품시 운임비는 고객 부담입니다")도 상품 사실이 아니라 뺀다. 숫자 문자 참조(&#160;)는 풀어 둔다.
 */
export function productDescLines(text: string): string[] {
  const lines = text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, " ")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (OTHER_PRODUCTS_HEAD.test(line)) {
      // 목록 줄 건너뛰기 — 순번(01) · 상품번호(6~10자리 숫자, 다음 줄은 그 상품명) · 가격(1,550 원)
      let j = i + 1;
      for (;;) {
        const l = lines[j];
        if (l === undefined) break;
        if (/^\d{1,3}$/.test(l) || /^[\d,]+\s*원$/.test(l)) j++;
        else if (/^\d{6,10}$/.test(l)) j += 2;
        else break;
      }
      i = j - 1;
      continue;
    }
    if (POLICY_LINE.test(line)) continue;
    out.push(line);
  }
  return out;
}

/** 공급사 상세 글의 "라벨: 값" — 라벨이 **정확히** 이 말일 때만("안감 재질"은 재질이 아니다) */
const DESC_LABELS: Readonly<Record<DescKey, readonly string[]>> = {
  material: ["재질", "소재", "원단", "제품재질", "제품소재", "주요소재", "겉감", "겉감재질"],
  size: ["크기", "사이즈", "규격", "제품크기", "제품사이즈", "치수"],
  color: ["색상", "컬러", "칼라", "색깔"],
  maker: ["제조사", "제조자", "제조원", "제조업체"],
  madeIn: ["원산지", "제조국", "제조국(원산지)", "원산국"],
  composition: ["구성", "구성품", "제품구성", "세트구성", "구성내용"],
  caution: ["주의사항", "취급주의", "취급시주의사항", "취급주의사항", "사용시주의사항"],
  release: ["출시년월", "출시연월", "출시일", "출시"],
};
type DescKey = "material" | "size" | "color" | "maker" | "madeIn" | "composition" | "caution" | "release";

/** 값 검사 — 맞으면 넣을 값 */
const DESC_VALID: Readonly<Record<DescKey, (v: string) => string | null>> = {
  material: (v) => (isRealSpecValue(v) && [...v].length <= 60 ? v : null),
  size: (v) => (isRealSpecValue(v) && [...v].length <= 80 ? v : null),
  color: (v) => (isRealSpecValue(v) && [...v].length <= 80 ? v : null),
  maker: (v) => makerValue(v),
  madeIn: (v) => countryExact(v),
  composition: (v) => (isRealSpecValue(v) && [...v].length <= 200 ? v : null),
  caution: (v) => (isRealSpecValue(v) && [...v].length >= 4 ? v : null),
  // 출시는 날짜여야 한다(숫자 있음)
  release: (v) => (/\d/.test(v) && isRealSpecValue(v) && [...v].length <= 30 ? v : null),
};

/** 공급사 상세 글의 사실 — "라벨: 값"(사진 글자와 같은 엄격한 자르기 — cutOcrValue) */
export function descFacts(lines: readonly string[]): Partial<Record<DescKey, { value: string; line: string }>> {
  const out: Partial<Record<DescKey, { value: string; line: string }>> = {};
  for (const line of lines) {
    for (const seg of segments(line)) {
      const m = /^([^:：]{1,20}?)\s*[:：]\s*(.+)$/.exec(seg);
      if (!m) continue;
      const label = m[1]!.replace(/\s+/g, "");
      const key = (Object.keys(DESC_LABELS) as DescKey[]).find((k) => DESC_LABELS[k].includes(label));
      if (!key || out[key]) continue;
      const cut = cutOcrValue(m[2]!);
      const v = cut ? DESC_VALID[key](cut) : null;
      if (v) out[key] = { value: v, line: line.trim() };
    }
  }
  return out;
}

const descSource = (line: string) => `공급사 상세 글 "${line.length > 60 ? `${line.slice(0, 60)}…` : line}"`;

/** 사진 글자의 주의 문구 줄 — 주의·경고·취급·보관 줄(라벨만 있는 줄은 뺀다) */
// 🔴 '보관'은 잡화 홍보 문구에 흔하다("소지품을 따로따로 보관해 보세요" — 운영 보스턴백 사진 실측) — 보관 방법·장소·금지일 때만 주의 문구로 본다
const CAUTION_LINE = /주의|경고|취급\s*(?:시|방법|주의|에)|보관\s*(?:방법|시|장소)|(?:직사광선|습기|습한|고온|화기|어린이|서늘|건조)[^.!]{0,20}보관|보관하지\s*마/;
export function cautionLines(ocr: AutofillFacts["ocr"]): string[] {
  const out: string[] = [];
  for (const page of ocr) {
    for (const raw of page.lines) {
      const line = raw.replace(/\s+/g, " ").trim();
      if (!CAUTION_LINE.test(line)) continue;
      // "주의사항" "취급시 주의사항" 처럼 제목뿐인 줄은 내용이 아니다
      if (/^[\s\p{P}\p{S}]*(?:취급\s*시?\s*)?(?:주의\s*사항|주의|경고|caution|warning)[\s\p{P}\p{S}]*$/iu.test(line) || [...line.replace(/[^\p{L}\p{N}]/gu, "")].length < 6) continue;
      if (!out.includes(line)) out.push(line);
    }
  }
  return out.slice(0, 8);
}

// ─────────────────────────────────────────────────────────────────────────
// 고시 그룹 — '기타 재화'는 다른 후보가 **확인 가능한 그룹뿐이고 다 아닐 때만**
// ─────────────────────────────────────────────────────────────────────────

/** 아이 상품 표지 — 상품명·카테고리 경로에 있으면 어린이제품일 수 있다 */
const KID_WORD = /유아|아동|키즈|어린이|베이비|아기|유치원|초등|장난감|완구|신생아|출산/;
/**
 * '기타 재화' 대신 판정할 수 있는 그룹과 그 판정(true = 확실히 아님) — 그룹 이름은 쿠팡 메타 글자 그대로라 이름 패턴으로 찾는다.
 * 🔴 표지 낱말이 상품명·카테고리 경로에 하나라도 있으면 '아님'이라 하지 않는다(사람이 고른다). 넓게 잡아 '기타 재화'로 잘못 가지 않게.
 *    2026-10-20 실측: 서랍 칸막이(가구 | 기타 재화)·철제 선반장(가방 | 가구 | 가정용 전기제품 | … | 살생물제품)이 판정 규칙이 어린이제품 하나뿐이라 전부 사람에게 갔다.
 */
const CHECKABLE_GROUPS: readonly { name: RegExp; notThis: (hay: string, path: string) => boolean }[] = [
  { name: /^어린이제품$/, notThis: (hay, path) => !KID_WORD.test(hay) && !/출산|유아동|완구/.test(path) },
  { name: /^가구/, notThis: (hay) => !/가구|침대|매트리스|소파|싱크대|책상|의자|테이블|식탁|수납장|서랍장|옷장|선반|거실장|화장대|책장|진열장|행거|DIY/i.test(hay) },
  { name: /^가방/, notThis: (hay) => !/가방|백팩|파우치|지갑|캐리어|토트|크로스백|숄더|클러치|쇼퍼/.test(hay) },
  { name: /^가정용\s*전기제품|^계절가전|^소형전자/, notThis: (hay) => !/전기|전자|가전|충전|USB|배터리|건전지|전원|어댑터|모터|LED|램프|조명|히터|선풍기|무선|블루투스/i.test(hay) },
  { name: /^자동차\s*용품/, notThis: (hay) => !CAR_WORD.test(hay) },
  { name: /^생활화학제품/, notThis: (hay) => !/세제|세정|탈취|방향|코팅|접착|광택|살균|소독|방충|표백|섬유유연|제습|습기제거|스프레이|왁스/.test(hay) },
  { name: /^살생물제품/, notThis: (hay) => !/살균|소독|방충|살충|방부|항균|항곰팡이|퇴치|기피/.test(hay) },
];
const checkerOf = (group: string) => CHECKABLE_GROUPS.find((c) => c.name.test(group.trim()))?.notThis;

/** 상세 내용 블록을 고시 값으로 쓸 때의 출처 말 — 사람·에이전트·생성(사진 글자)을 섞지 않는다 */
function detailWrote(from: string, label: string): string {
  if (from === "human") return `상세 내용 · ${label}(사람이 쓴 것)`;
  if (from === "agent") return `상세 내용 · ${label}(외부 에이전트가 쓴 것)`;
  return `상세 내용 · ${label}(사진 글자 근거)`;
}

// ─────────────────────────────────────────────────────────────────────────
// 본체
// ─────────────────────────────────────────────────────────────────────────

export function autofillRegistration(p: RegisterPrepare, saved: DraftRegistration | null, facts: AutofillFacts, now = new Date().toISOString()): AutofillOutcome {
  const reg: DraftRegistration = structuredClone(saved ?? emptyRegistration(now));
  const filled: AutoFill[] = [];
  const left: AutoLeft[] = [];
  const warnings: string[] = [];
  const marks: Record<string, AutoMark> = {};
  const put = (field: string, label: string, value: string, source: string) => {
    filled.push({ field, label, value, source });
    marks[field] = { source, at: now, value };
  };
  const leave = (field: string, label: string, reason: string, retry = false) => left.push({ field, label, reason, ...(retry ? { retry: true } : {}) });
  const reads = sourceReads(p, facts);

  // ── 카테고리 — 저장값이 이 재료의 카테고리와 같아야 구매옵션·고시가 화면에 실린다(formFromPrepare sameCategory) ──
  const code = p.categoryCode ?? "";
  if (!reg.category && /^\d+$/.test(code)) {
    const name = p.predictedCategory?.id === code ? p.predictedCategory.name : null;
    reg.category = { code, name, how: "predicted" };
    put("category", "카테고리", code, `쿠팡 카테고리 추천${name ? ` — ${name}` : ""}(맞는지 확인하십시오)`);
  }
  const sameCategory = Boolean(reg.category && reg.category.code === code && p.meta);
  if (!code || !p.meta) leave("category", "카테고리", p.categoryPredictionError ?? "쿠팡 카테고리·메타를 받지 못했습니다 — 등록 화면에서 카테고리를 정하십시오");
  else if (!sameCategory) leave("category", "카테고리", `저장된 카테고리(${reg.category?.code})가 등록 재료(${code})와 다릅니다 — 등록 화면에서 다시 불러오십시오`);

  const title = (reg.title ?? p.titleCheck.suggested).trim();
  const spec = () => ({ ...p.spec, ...reg.spec });
  const supplier = p.source.supplierFacts ?? null;
  /** 공급사 상세 글의 "라벨: 값" 사실(다른 상품 목록·정책 문단 뺀 것) */
  const desc = descFacts(supplierDescLines(facts.supplier));
  /** 사람이 저장한 사양 — 바꾸지 않는다. 이상해 보이면 경고만 */
  const savedSpec = (key: "madeIn" | "modelNo" | "maker", label: string, valid: (v: string) => boolean): boolean => {
    const v = reg.spec[key]?.trim();
    if (!v) return false;
    if (!valid(v)) warnings.push(`저장된 ${label} '${v}'이(가) 이상해 보입니다 — 사람이 넣은 값이라 바꾸지 않았습니다. 확인하십시오`);
    return true;
  };

  // ── 원산지 — 공급사 원산지·사진 글자가 나라 이름과 정확히 같을 때만 ──
  if (!savedSpec("madeIn", "원산지", (v) => countryExact(v) !== null)) {
    if (!isRealSpecValue(spec().madeIn)) {
      const fromSupplier = supplier ? countryExact(supplier.countryName) : null;
      const fromDesc = fromSupplier ? null : desc.madeIn ?? null;
      const fromPhoto = fromSupplier || fromDesc ? null : ocrValue(facts.ocr, /제조\s*국\s*(?:\(\s*원산지\s*\))?|원산지/, madeInValue);
      if (fromSupplier) {
        reg.spec.madeIn = fromSupplier;
        put("spec.madeIn", "원산지", fromSupplier, `도매꾹 공급사 원산지(원문 '${supplier!.countryRaw}')`);
      } else if (fromDesc) {
        reg.spec.madeIn = fromDesc.value;
        put("spec.madeIn", "원산지", fromDesc.value, descSource(fromDesc.line));
      } else if (fromPhoto) {
        reg.spec.madeIn = fromPhoto.value;
        put("spec.madeIn", "원산지", fromPhoto.value, ocrSource(fromPhoto.line));
      } else {
        leave("spec.madeIn", "원산지", `원산지를 나라 이름으로 확인하지 못했습니다${supplier?.countryRaw ? `(공급사 원문 '${supplier.countryRaw}')` : ""} — 직접 넣으십시오`);
      }
    } else if (!countryExact(spec().madeIn)) {
      warnings.push(`원산지 '${spec().madeIn}'은(는) 나라 이름이 아닙니다(대륙·시군구) — 확인하십시오`);
    }
  }

  // ── 모델명 — 공급사 모델명 → 사진 글자 → 판매자 품번 ──
  if (!savedSpec("modelNo", "모델명", (v) => isRealModel(v)) && !isRealModel(spec().modelNo)) {
    const fromSupplier = supplier && isUsableModel(supplier.model) && isRealModel(supplier.model) ? supplier.model.trim() : null;
    const fromPhoto = fromSupplier ? null : ocrValue(facts.ocr, /모델\s*명|모델|품\s*번|model(?:\s*no\.?)?/, modelValue);
    if (fromSupplier) {
      reg.spec.modelNo = fromSupplier;
      put("spec.modelNo", "모델명", fromSupplier, "도매꾹 공급사 모델명");
    } else if (fromPhoto) {
      reg.spec.modelNo = fromPhoto.value;
      put("spec.modelNo", "모델명", fromPhoto.value, ocrSource(fromPhoto.line));
    } else if (facts.mode === "domestic" && facts.supplyNo.trim()) {
      const v = sellerModelCode(facts.supplyNo);
      reg.spec.modelNo = v;
      put("spec.modelNo", "모델명", v, "판매자 품번(공급사 상품번호)");
    } else {
      leave("spec.modelNo", "모델명", "모델명을 찾지 못했습니다 — 해외 초안은 판매자 품번을 자동으로 붙이지 않습니다. 직접 넣으십시오");
    }
  }

  // ── 제조자 — 공급사 제조사가 회사 이름일 때 → 사진 글자 '제조자·제조사·제조원'(🔴 수입원·수입자는 제조자가 아니다) ──
  /** 공급사가 준 제조사 값이 회사 이름이 아닌가(OEM·협력사·수입제품 …) — 그러면 미제공이 아니라 사람이 확인 */
  let makerNotReal: string | null = null;
  if (!savedSpec("maker", "제조자", (v) => makerValue(v) !== null) && !isRealMaker(spec().maker)) {
    const raw = supplier?.manufacturer.trim() ?? "";
    const fromSupplier = raw && makerValue(raw) ? raw : null;
    if (raw && !fromSupplier && isRealSpecValue(raw)) makerNotReal = raw;
    const fromDesc = fromSupplier ? null : desc.maker ?? null;
    const fromPhoto = fromSupplier || fromDesc ? null : ocrValue(facts.ocr, /제조\s*(?:자|사|원|업체)(?:\s*\(\s*수입\s*자\s*\))?/, makerValue);
    if (fromSupplier) {
      reg.spec.maker = fromSupplier;
      put("spec.maker", "제조자", fromSupplier, "도매꾹 공급사 제조사");
    } else if (fromDesc) {
      reg.spec.maker = fromDesc.value;
      put("spec.maker", "제조자", fromDesc.value, descSource(fromDesc.line));
      makerNotReal = null;
    } else if (fromPhoto) {
      reg.spec.maker = fromPhoto.value;
      put("spec.maker", "제조자", fromPhoto.value, ocrSource(fromPhoto.line));
      makerNotReal = null;
    }
  } else if (!reg.spec.maker && (isNotAMaker(spec().maker) || /OEM|ODM|협력/i.test(spec().maker ?? ""))) {
    warnings.push(`제조자 '${spec().maker}'은(는) 회사 이름이 아닐 수 있습니다 — 확인하십시오`);
  }

  if (sameCategory) {
    fillAttributes(p, reg, title, put, leave);
    fillNotice(p, reg, title, facts, reads, makerNotReal, desc, put, leave);
  }

  // 출처 표시 — 저장돼 있던 표시 중 값이 그대로인 것 + 이번 것
  const auto = { ...liveAutoMarks(reg.auto, reg), ...marks };
  if (Object.keys(auto).length) reg.auto = auto;
  else delete reg.auto;
  if (left.length) reg.autoLeft = left;
  else delete reg.autoLeft;
  // 🔴 바뀐 것만 쓴다 — 시각·사유 글(사진 장수 같은 그때그때 말)은 비교에서 뺀다(같은 결과로 다시 돌려도 저장·기록이 늘지 않게)
  const strip = (r: DraftRegistration | null) =>
    r
      ? JSON.stringify({
          ...r,
          updatedAt: "",
          auto: Object.fromEntries(Object.entries(r.auto ?? {}).map(([k, m]) => [k, { value: m.value }])),
          autoLeft: (r.autoLeft ?? []).map((l) => ({ field: l.field, retry: l.retry === true })),
        })
      : "";
  const changed = strip(saved) !== strip(reg);
  if (changed) reg.updatedAt = now;
  return { registration: reg, filled, left, warnings, changed };
}

function fillAttributes(
  p: RegisterPrepare,
  reg: DraftRegistration,
  title: string,
  put: (field: string, label: string, value: string, source: string) => void,
  leave: (field: string, label: string, reason: string, retry?: boolean) => void,
): void {
  const form = formFromPrepare(p, reg);
  const covered = optionCovered(p, form);
  const spec = form.spec;
  const options = p.options && p.optionsError === null ? p.options : null;
  for (const a of p.meta?.mandatoryAttributes ?? []) {
    if (a.name === "모델명/품번" || covered.has(a.name)) continue;
    // 사람이 저장한 값은 그대로(규격에 안 맞아도 — 사람이 고칠 값이다)
    if (!blank(reg.attributes[a.name])) continue;
    // 등록 화면이 이미 맞는 값을 제안하고 있으면(사양 그대로·수량 1개) 그것이 쓰인다
    const suggested = form.attrs[a.name];
    if (!blank(suggested) && normalizeAttr(suggested!, a).ok) continue;
    const field = `attributes.${a.name}`;
    const optionDependent = a.name === "색상" || /사이즈/.test(a.name) || /^개당\s*(수량|개수)$|^입수$/.test(a.name);
    // 🔴 옵션 원본을 못 읽었으면 색·사이즈·개수가 옵션마다 다른지 모른다 — 채우지 않는다(검수 2026-10-11 M2)
    if (optionDependent && p.optionsError !== null) {
      leave(field, a.name, `옵션을 못 읽음(${p.optionsError.slice(0, 80)}) · 다시 시도`, true);
      continue;
    }
    const tries: { raw: string; source: string }[] = [];
    const prefill = ATTR_PREFILL[a.name];
    if (prefill && !blank(spec[prefill]) && a.name !== "색상") tries.push({ raw: spec[prefill]!.trim(), source: `사양 · ${a.name}` });
    let reason = `${a.name} 근거가 없습니다(사양·상품명·쿠팡 값 목록에서 못 찾음) — 직접 넣으십시오`;

    if (/^개당\s*(수량|개수)$|^입수$/.test(a.name)) {
      const count = titleCount(title);
      if (count === "ambiguous") reason = `상품명에 개수가 여러 개 있습니다 — ${a.name}을(를) 직접 넣으십시오`;
      else if (options?.items.some((it) => titleCount(it.label) !== null)) reason = `옵션마다 개수가 다릅니다 — ${a.name}을(를) 직접 넣으십시오`;
      else if (count) {
        const v = countValue(a, count);
        if (v) tries.push({ raw: v, source: `상품명 "${count.n}${count.word}"` });
        else reason = `상품명 "${count.n}${count.word}"의 단위를 쿠팡 단위(${a.usableUnits.join(", ")})로 바꿀 수 없습니다 — 직접 넣으십시오`;
      }
    }
    // 🔴 '수량'은 상품명 개수로 채우지 않는다 — 수량은 판매 한 건에 보내는 개수라 원가에 곱해진다(unitsPerSale). 기본 1개는 등록 화면이 넣는다
    if (/사이즈/.test(a.name)) {
      // FREE 는 쿠팡 값 목록에서 고르든 자유 입력이든 같은 검사 — 사이즈 없는 잡화이고 상품명·사양·옵션에 사이즈 말이 없을 때만(검수 M3)
      const where = [...p.source.categoryPath, p.predictedCategory?.name ?? "", form.categoryName ?? ""].join(" ");
      const goods = `${where} ${title}`;
      const sizeText = [title, spec.size ?? "", ...(options?.sets.flatMap((s) => s.values) ?? [])].join(" ");
      const free = a.inputValues.find((v) => FREE_SIZE.test(v.trim()));
      if (GARMENT_CATEGORY.test(where)) reason = `옷·신발 카테고리입니다 — ${a.name}을(를) 직접 고르십시오`;
      else if (!NO_SIZE_GOODS.test(goods)) reason = `사이즈 없는 잡화(가방·파우치·지갑·네임텍·카드홀더·케이스)로 확인되지 않았습니다 — ${a.name}을(를) 직접 넣으십시오`;
      else if (GARMENT_TOKEN.test(sizeText)) reason = `상품명·사양·옵션에 사이즈 말이 있습니다 — ${a.name}을(를) 직접 넣으십시오`;
      else if (free) tries.push({ raw: free, source: `사이즈 없는 잡화 — 쿠팡 값 목록 '${free}'` });
      else if (!a.inputValues.length && a.name === "패션의류/잡화 사이즈") tries.push({ raw: "FREE", source: "사이즈 없는 잡화 — FREE" });
      else reason = a.inputValues.length ? `쿠팡 값 목록에 FREE 같은 값이 없습니다 — ${a.name}을(를) 직접 고르십시오` : `${a.name}은(는) 자유 입력 칸입니다 — 직접 넣으십시오`;
    }
    if (a.name === "색상" && !options) {
      // 🔴 색이 여러 개면 사람이 한 색을 고른다 — '혼합색상'으로 뭉뚱그리지 않는다(검수 M4)
      const colors = colorList(spec.color);
      const named = titleColors(title);
      if (colors.length > 1) reason = `사양 색상이 여러 개(${colors.join(", ")})인데 옵션이 없습니다 — 판매할 색 하나를 넣으십시오`;
      else if (colors.length === 1) tries.push({ raw: colors[0]!, source: "사양 · 색상" });
      else if (named.length === 1) tries.push({ raw: named[0]!.word, source: "상품명" });
      else if (named.length > 1) reason = `상품명에 색이 여러 개(${named.map((c) => c.word).join(", ")})입니다 — 판매할 색 하나를 넣으십시오`;
      else reason = "색상 근거가 없습니다(사양·옵션·상품명에 없음) — 직접 넣으십시오";
    }
    const hit = tries.map((t) => ({ t, n: normalizeAttr(t.raw, a) })).find((x) => x.n.ok);
    if (hit && hit.n.ok) {
      reg.attributes[a.name] = hit.n.value;
      put(field, a.name, hit.n.value, hit.t.source);
    } else {
      const bad = tries.map((t) => normalizeAttr(t.raw, a)).find((n) => !n.ok);
      leave(field, a.name, bad && !bad.ok ? `${bad.reason} — ${reason}` : reason);
    }
  }
}

function chooseGroup(p: RegisterPrepare, title: string, facts: AutofillFacts): { group: string; source: string } | { leave: string } {
  const groups = p.meta?.noticeGroups ?? [];
  if (groups.length === 1) return { group: groups[0]!, source: "이 카테고리의 고시 그룹은 하나뿐" };
  // 해외 초안은 카테고리 경로가 없으면 판정 재료가 상품명뿐이다 — 사람이 고른다
  if (facts.mode !== "domestic" && p.source.categoryPath.length === 0) return { leave: "해외 초안이라 카테고리 경로가 없습니다 — 고시 그룹을 직접 고르십시오" };
  const hits = noticeGroupHits(p, title);
  if (hits.length === 1) return { group: hits[0]!, source: "쿠팡 카테고리·상품명과 겹치는 고시 그룹" };
  if (hits.length > 1) {
    const tie = noticeGroupTieBreak(p, hits);
    return tie
      ? { group: tie.group, source: `후보(${hits.join(" · ")}) 중 카테고리 경로의 가장 깊은 마디 '${tie.segment}'와 맞는 고시 그룹` }
      : { leave: `고시 그룹 후보가 둘 이상입니다(${hits.join(" · ")}) — 상품에 맞는 그룹을 고르십시오` };
  }
  // 맞는 그룹이 없다 — '기타 재화'는 나머지 후보가 모두 판정 가능한 그룹이고 판정이 다 '아님'일 때만(검수 H3)
  const other = groups.find(isOtherGoodsGroup);
  if (!other) return { leave: "고시 그룹을 정할 근거가 없습니다 — 직접 고르십시오" };
  const specific = groups.filter((g) => !isOtherGoodsGroup(g));
  const unchecked = specific.filter((g) => !checkerOf(g));
  if (unchecked.length) return { leave: `카테고리·상품명과 맞는 그룹이 없지만 '기타 재화'로 정할 수 없습니다 — 후보(${unchecked.join(" · ")})가 아닌지 사람이 보고 고르십시오` };
  const path = p.source.categoryPath.join(">");
  const hay = `${title} ${p.titleCheck.supplier} ${path} ${p.predictedCategory?.name ?? ""}`;
  const maybe = specific.filter((g) => !checkerOf(g)!(hay, path));
  if (maybe.length) return { leave: `${maybe.join(" · ")}일 수 있습니다(상품명·카테고리에 표지가 있음) — 고시 그룹을 직접 고르십시오` };
  return { group: other, source: `${specific.join(" · ")}이(가) 아님(상품명·카테고리에 그 그룹 표지 없음) — '기타 재화'` };
}

function fillNotice(
  p: RegisterPrepare,
  reg: DraftRegistration,
  title: string,
  facts: AutofillFacts,
  reads: ReturnType<typeof sourceReads>,
  makerNotReal: string | null,
  desc: ReturnType<typeof descFacts>,
  put: (field: string, label: string, value: string, source: string) => void,
  leave: (field: string, label: string, reason: string, retry?: boolean) => void,
): void {
  const groups = p.meta?.noticeGroups ?? [];
  let group = reg.notice && groups.includes(reg.notice.group) ? reg.notice.group : "";
  if (!group) {
    const chosen = chooseGroup(p, title, facts);
    if ("leave" in chosen) {
      leave("notice.group", "고시 그룹", chosen.leave);
      return;
    }
    group = chosen.group;
    reg.notice = { group, values: {}, references: {} };
    put("notice.group", "고시 그룹", group, chosen.source);
  }
  const notice = reg.notice!;
  const category = p.meta?.noticeCategories?.find((c) => c.name === group);
  if (!category?.fields.length) {
    leave("notice.group", "고시 그룹", "고시 상세 항목을 받지 못했습니다 — 카테고리 정보를 다시 불러오십시오");
    return;
  }
  const form: RegisterForm = formFromPrepare(p, reg);
  const inputs = noticeInputs(p, form);
  const images = noticeImages(p);
  const spec = form.spec;
  const hay = [title, p.titleCheck.supplier, ...p.source.categoryPath, reg.category?.name ?? "", p.predictedCategory?.name ?? ""].join(" ");
  const carGoods = CAR_GROUP.test(group) || p.source.categoryPath.some((seg) => CAR_GROUP.test(seg));
  const photos = noticePhotos(facts.ocr, images);
  const categoryName = reg.category?.name ?? (p.predictedCategory?.id === p.categoryCode ? p.predictedCategory?.name : null) ?? null;
  // 옵션의 색 — '색상' 단계로 이어진 옵션 값(고른 조합만)
  const colorStep = form.options ? form.options.setAttributes.findIndex((n) => n.trim() === "색상") : -1;
  const optionColors = colorStep >= 0 && p.options
    ? [...new Set(p.options.items.filter((it) => form.options!.picked.includes(it.key)).map((it) => it.values[colorStep]?.trim() ?? "").filter(Boolean))]
    : [];
  const itemLines = supplierItemLines(facts.supplier);

  for (const [i, field] of category.fields.entries()) {
    const name = field.name;
    const key = compact(name);
    // '품명'·'품명 및 모델명'은 저장하지 않는다 — 등록 화면이 상품명·모델명으로 그때그때 만든다(사람이 고치면 따라간다 · 검수 M7)
    if (key === "품명" || key === "품명및모델명") continue;
    const current = inputs[i];
    const content = current?.content.trim() ?? "";
    const refOk = Boolean(current?.referenceImage && images.includes(current.referenceImage));
    // 사람이 저장한 값 · 이미 제안되는 값(사양에서 온 원산지·제조자·연락처 …)은 그대로
    if (content && !(isDetailReference(content) && !refOk)) continue;
    if (!blank(notice.values[name])) continue;
    const field_ = `notice.values.${name}`;
    const set = (value: string, source: string) => {
      notice.values[name] = value;
      put(field_, name, value, source);
    };

    if (key === "종류") {
      if (categoryName) set(categoryName, "쿠팡 카테고리 이름");
      else leave(field_, name, "쿠팡 카테고리 이름을 모릅니다 — 등록 화면에서 카테고리를 확인하십시오");
      continue;
    }
    const materialField = /^(소재|재질|제품소재|주요소재)$/.test(key);
    const sizeField = /^(크기|치수)$/.test(key);
    if (materialField && isRealSpecValue(spec.material)) { set(spec.material!.trim(), "사양 · 재질"); continue; }
    if (sizeField && isRealSpecValue(spec.size)) { set(spec.size!.trim(), "사양 · 크기"); continue; }
    // 공급사 상세 글의 "라벨: 값"(라벨이 정확히 같을 때만 — '안감 재질'은 재질이 아니다)
    if (materialField && desc.material) { set(desc.material.value, descSource(desc.material.line)); continue; }
    if (sizeField && desc.size) { set(desc.size.value, descSource(desc.size.line)); continue; }
    if (/출시/.test(key) && desc.release) { set(desc.release.value, descSource(desc.release.line)); continue; }
    if (key === "색상") {
      if (p.optionsError !== null) { leave(field_, name, `옵션을 못 읽음(${p.optionsError.slice(0, 80)}) · 다시 시도`, true); continue; }
      if (optionColors.length) { set(optionColors.join(", ").slice(0, 1000), "매입처 옵션 값"); continue; }
      if (isRealSpecValue(spec.color)) { set(spec.color!.trim(), "사양 · 색상"); continue; }
      if (desc.color) { set(desc.color.value, descSource(desc.color.line)); continue; }
    }
    if (/품질보증기준/.test(key)) { set(QUALITY_STANDARD, "표준 문구(소비자분쟁해결기준)"); continue; }
    const only = onlyForDecision(name, carGoods);
    if (only) { leave(field_, name, only.leave); continue; }
    if (/적용차종/.test(key)) {
      const specText = Object.values(spec).filter((v): v is string => typeof v === "string").join(" ");
      if (!carGoods && !CAR_WORD.test(hay)) { set(NOT_APPLICABLE, "자동차에 쓰는 상품이 아님(상품명·카테고리 판정)"); continue; }
      if (ALL_CAR_WORD.test(`${title} ${p.titleCheck.supplier} ${specText}`)) { set(ALL_CARS, "상품명·사양의 '공용' 표기"); continue; }
    }
    const caution = /취급/.test(key);
    if (caution && facts.detail.caution?.lines.length) {
      set(facts.detail.caution.lines.join(" / ").slice(0, 1000), detailWrote(facts.detail.caution.from, "주의사항"));
      continue;
    }
    if (/구성/.test(key) && facts.detail.composition?.lines.length) {
      set(facts.detail.composition.lines.join(" / ").slice(0, 1000), detailWrote(facts.detail.composition.from, "구성품"));
      continue;
    }
    if (/구성/.test(key) && desc.composition) { set(desc.composition.value, descSource(desc.composition.line)); continue; }
    // 취급시 주의사항 — 공급사 상세 글 "주의사항: …" → 초안 사진 글자 → 공급사 상품 설명(글·사진 글자)의 주의·경고·취급·보관 줄을 그대로
    if (caution) {
      if (desc.caution) { set(desc.caution.value, descSource(desc.caution.line)); continue; }
      const fromScan = cautionLines(facts.ocr);
      const fromSupplier = fromScan.length ? [] : cautionLines([{ url: "supplier", lines: itemLines }]);
      const lines = fromScan.length ? fromScan : fromSupplier;
      if (lines.length) { set(lines.join(" / ").slice(0, 1000), fromScan.length ? `사진 글자(주의·경고·취급·보관 줄 ${lines.length}개)` : `공급사 상세 글·사진 글자(주의·경고·취급·보관 줄 ${lines.length}개)`); continue; }
    }
    // 상품정보고시 사진에 그 항목이 적혀 있으면 '상세페이지 참조' + 그 사진(고시 상세 참조 규칙 — noticeProblems 가 사진을 확인한다)
    const ref = NO_REFERENCE.test(name) ? undefined : REF_LABEL.find((r) => r.field.test(key));
    const photo = ref ? photos.find((pg) => pg.lines.some((l) => ref.label.test(l))) : undefined;
    if (ref && photo) {
      notice.values[name] = "상세페이지 참조";
      notice.references[name] = photo.url;
      put(field_, name, "상세페이지 참조", `상품정보고시 사진(사진 글자에 '${name}' 항목이 있음)`);
      put(`notice.references.${name}`, `${name} 근거 사진`, photo.url, "사진 글자로 찾은 상품정보고시 사진");
      continue;
    }
    if (!field.required) continue;
    // 3단 — 출시년월 · 제조자(수입자) · 취급시 주의사항 · 구성품
    const tier = TIER3.find((t) => t.field.test(key));
    if (tier) {
      if (/^제조자/.test(key) && makerNotReal) { leave(field_, name, `공급사 값 '${makerNotReal}'는 제조사 이름이 아님 — 확인`); continue; }
      if (reads.overseas) { leave(field_, name, "해외 초안 — 공급사 상세 없음 · 직접 넣으십시오"); continue; }
      // 공급사 상세(원문) · 상세 글·사진 전부 · 초안 사진 검사(주의 문구·고시 사진의 재료) — 하나라도 못 읽었으면 미제공이라 하지 않는다
      const bad = [reads.detail, reads.content, reads.scan].filter((r) => !r.ok);
      if (bad.length) { leave(field_, name, `자료를 못 읽음 — ${bad.map((r) => (r === reads.scan ? `${r.name}: ${r.why}` : r.why)).join(" / ")} · 다시 시도`, true); continue; }
      // 다 읽었다 — 그 항목 말이 공급사 상품 설명·초안 사진 글자에 보이면 값을 못 뽑은 것이지 없는 것이 아니다
      const corpus = [...itemLines, ...facts.ocr.flatMap((pg) => pg.lines)];
      const seen = corpus.find((l) => tier.present.test(l));
      if (seen) { leave(field_, name, `공급사 자료에 ${tier.label} 표기가 있습니다("${seen.slice(0, 40)}") — 보고 직접 넣으십시오`); continue; }
      set(NOT_PROVIDED, notProvidedSource(facts.supplier!.total));
      continue;
    }
    leave(field_, name, LEFT_REASON.find((r) => r.field.test(key))?.reason ?? `${name} 근거가 없습니다(공급사 자료·사양·사진 글자에서 못 찾음) — 직접 넣으십시오`);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 등록 게이트 요약 — 화면 게이트(registerGate)를 그대로 돌린다(규칙을 다시 만들지 않는다)
// ─────────────────────────────────────────────────────────────────────────

/** 사람만 할 수 있는 확인 — 자동으로 채우지 않는다 */
const HUMAN_GATES = new Set(["legalAck", "certExempt", "imageScan", "imageRights", "sellPrice", "trademark"]);

export interface GateSummary {
  /** 지금 저장값으로 등록 게이트를 다 통과하나(법무 확인·문구 확인은 등록할 때 사람이 표시하므로 여기서는 늘 막힘으로 센다) */
  registerable: boolean;
  /** 사람 확인(법무·인증 사유·이미지 문구·판매가)만 남았나 */
  humanOnly: boolean;
  blockers: { id: string; label: string; why: string; human: boolean }[];
}

export function gateSummary(p: RegisterPrepare, reg: DraftRegistration | null): GateSummary {
  const items: GateItem[] = registerGate(p, formFromPrepare(p, reg));
  const blockers = items.filter((g) => !g.ok).map((g) => ({ id: g.id, label: g.label, why: g.why, human: HUMAN_GATES.has(g.id) }));
  return { registerable: canRegister(items), humanOnly: blockers.length > 0 && blockers.every((b) => b.human), blockers };
}

/** 일괄 요약 — 등록 가능 수 · 사람 확인만 남은 수 · 다시 시도 · 미제공 · 남은 막힘(게이트 항목별) · 못 채운 칸(칸 이름별) */
export function summarizeAutofill(results: readonly AutofillDraftResult[]): Extract<DraftsAutofillRes, { ok: true }>["summary"] {
  const blockers = new Map<string, { label: string; human: boolean; count: number }>();
  const left = new Map<string, number>();
  for (const r of results) {
    for (const b of r.gate?.blockers ?? []) {
      const cur = blockers.get(b.label) ?? { label: b.label, human: b.human, count: 0 };
      cur.count++;
      blockers.set(b.label, cur);
    }
    for (const label of new Set(r.left.map((l) => l.label))) left.set(label, (left.get(label) ?? 0) + 1);
  }
  return {
    total: results.length,
    registerable: results.filter((r) => r.gate?.registerable).length,
    humanOnly: results.filter((r) => r.gate?.humanOnly).length,
    changed: results.filter((r) => r.changed).length,
    retry: results.filter((r) => !r.ok || r.left.some((l) => l.retry)).length,
    notProvided: results.filter((r) => r.filled.some((f) => f.value === NOT_PROVIDED)).length,
    blockers: [...blockers.values()].sort((a, b) => b.count - a.count),
    left: [...left.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
  };
}
