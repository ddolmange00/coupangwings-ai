/**
 * S2 검색·S3 키워드 상세 — Node 어댑터(Next 라우트 `app/api/v2/**`)가 답한다.
 *   #8  POST /api/v2/collect                              수집 시작
 *   #11 POST /api/v2/sourcing/search                      직접 검색(그 자리에서 조회)
 *   #12 GET  /api/v2/sourcing/keywords/{kw}               키워드 상세(머리·판정 근거·추이·법무)
 *   #14 GET  /api/v2/sourcing/keywords/{kw}/skus          SKU 후보 표
 *   #15 POST /api/v2/sourcing/keywords/{kw}/lookup        상품 조회(깊이 quick·full·detail)
 *   #16 POST /api/v2/sourcing/keywords/{kw}/match         상품단위 대조
 *
 * 🔴 GET(#12·#14)은 **저장분만** 읽는다 — 외부 호출 0 · DB 쓰기 0(C-4: 진입 = 읽기만, 조회는 #15·#16 버튼).
 * 🔴 키워드 머리·판정 근거(#12)에는 매입가·마진 숫자가 없다(S3 완료 조건 ②). 돈 계산은 SKU 행(#14)에만.
 * 🔴 광고 입찰가(bid1·bid3)는 "수익성 증거"로만 싣는다 — 어디서도 광고비로 빼지 않는다(C-8, lib/sourcingPolicy.ts:7-9).
 * 쓰기(#8·#11·#15·#16)는 쿠키 이름을 처리자로 access_log 에 1줄 남긴다(app/api/drafts/review/route.ts:55-65 와 같은 규칙).
 *   logReason = 작업은 됐는데 기록만 실패한 사유(null = 기록 성공).
 *
 * Svelte 앱은 lib/ 를 import 할 수 없어 원본 타입을 **복사**했다. 원본 file:line 을 각 타입 위에 적는다 —
 * 원본이 바뀌면 여기와 어댑터(app/api/v2/_lib/*)를 같이 고친다.
 */
import type { Res } from "./common";
import type { ExcludedKind, KeywordReason, KeywordRow } from "./keywords";

/** 못 채운 항목과 사유. 조용히 비우지 않는다 — lib/keywordResolve.ts:105-106 의 missing 과 같은 모양 */
export interface Missing {
  field: string;
  reason: string;
}

// ─────────────────────────────────────────────────────────────────────────
// 원본 타입 복사 — 등급·성분·근거
// ─────────────────────────────────────────────────────────────────────────

/** lib/grade.ts:31 */
export type Grade = "A" | "B" | "C" | "D";

/** 성분 하나 — lib/grade.ts:33-45 Component. 판정 근거 표의 한 줄(성분 · 원값 · 산식 · 출처 · 점수 · 가중) */
export interface ScoreComponent {
  key: string;
  label: string;
  /** 0~1 정규화 점수. null = 미확인 → 0 으로 세지 않고 분모에서 뺀다 */
  value: number | null;
  weight: number;
  /** 화면이 그대로 보여줄 원본 수치 */
  raw: string;
  /** 이 값이 어디서 왔는지 */
  source: string;
  /** 정규화 산출식 그대로 */
  formula: string;
}

/** lib/grade.ts:47-60 Scored */
export interface Scored {
  /** 확인된 성분만 재가중한 0~100 */
  score: number;
  components: ScoreComponent[];
  evidence: {
    observed: number;
    total: number;
    /** 확인된 가중치 합 ÷ 전체 가중치 합 = 근거 비율 */
    coverage: number;
    label: "높음" | "보통" | "기초";
  };
  /** 채점 이전에 걸린 하드 게이트. 있으면 점수와 무관하게 최하위다 */
  blocked: string | null;
}

/** 12개월 추이 한 점 — lib/keywordResolve.ts:41-45. ratio 는 데이터랩 상대 지수, estimatedQc 는 **추정치**(절대 검색량으로 되돌린 값) */
export interface TrendPoint {
  period: string;
  ratio: number;
  estimatedQc: number | null;
}

/** lib/keywordResolve.ts:26-53 KeywordEvidence */
export interface KeywordEvidence {
  monthlyQc: number | null;
  pcQc: number | null;
  mobileQc: number | null;
  /** 파워링크 광고 깊이 0~10 */
  adDepth: number | null;
  monthlyClicks: number | null;
  compIdx: string | null;
  /** 광고 클릭 1회 예상 입찰가(1위) — 수익성 증거. 상품 가격도 광고비도 아니다 */
  bid1: number | null;
  /** 광고 클릭 1회 예상 입찰가(3위) — 수익성 증거(등급 산식은 3위 우선) */
  bid3: number | null;
  /** 도매 매물 수 */
  supplyCount: number | null;
  /** 네이버 등록 상품수 — 확보 경로가 아직 없어 대개 null */
  productCount: number | null;
  trendRatio: number | null;
  trendSeries: TrendPoint[] | null;
  newsShare: number | null;
  adult: boolean | null;
  sourcingFit: boolean | null;
  /** 시장 상위 상품 리뷰 중앙값 — 판매 흔적 축(lib/grade.ts salesProofScore) */
  reviewMedian: number | null;
  /** 시세 중앙값 — 가격대 축(판매 쪽 시세. 매입가·마진이 아니다) */
  marketMedianPrice: number | null;
}

/** 소속 출처 — lib/keywordResolve.ts:84-89 · 화면 말은 lib/lineageLabel.ts:6-10(쿠팡 판정 · 수집 계보 · 데이터랩 분야) */
export type LineageSource = "coupang-predict" | "seed" | "datalab";

/** lib/keywordResolve.ts:75-107 KeywordCandidate — 어떤 경로로 왔든 이 모양이다 */
export interface KeywordCandidate {
  keyword: string;
  /** snapshot = 수집 배치가 쌓아둔 것 · category = 분야 랭킹 · live = 이 자리에서 조회 */
  origin: "snapshot" | "category" | "live";
  category: {
    cid: string | null;
    path: string | null;
    rank: number | null;
    source: LineageSource;
  } | null;
  /** 수집 끝 채점이 추천에서 뺀 이유. legal = 인증·판매금지 품목 · scope = 켜진 큐레이션 밖. 채점 전이면 null */
  exclusion: { kind: "legal" | "scope"; reason: string } | null;
  score: number;
  /** 근거가 없으면(검색량 미확인) null — "나쁨"이 아니라 "모름" */
  grade: Grade | null;
  action: string | null;
  scored: Scored;
  evidence: KeywordEvidence;
  /** 이 값들이 확인된 시각 */
  collectedAt: string;
  missing: Missing[];
}

// ─────────────────────────────────────────────────────────────────────────
// 원본 타입 복사 — 법무·SKU·초안
// ─────────────────────────────────────────────────────────────────────────

/** lib/legalGateView.ts:10 */
export type GateLevel = "BLOCK" | "GATE" | "CERT" | "AGE" | "IP";

/** lib/legalGateView.ts:12-20 */
export interface GateHit {
  id: string;
  level: GateLevel;
  label: string;
  detail: string;
  action: string;
  /** 무엇 때문에 걸렸는지 — 오탐을 바로 알아볼 수 있게 */
  matchedOn: string;
}

/** 법무 판정 — judge lib/legalGate.ts:75 결과(GateVerdict lib/legalGateView.ts:22-26)에 판정 헬퍼 두 개(:52-59)를 더했다 */
export interface LegalJudgement {
  hits: GateHit[];
  worst: GateLevel | null;
  /** 규칙표를 못 읽었을 때만 사유 */
  reason: string | null;
  /** BLOCK 이 하나라도 있으면 true — 등록 불가(isBlocked) */
  blocked: boolean;
  /** GATE·CERT·AGE 가 있으면 true — 확인 체크 필요(needsAck) */
  needsAck: boolean;
  /** 한 줄 요약. 걸린 게 없으면 "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)" */
  summary: string;
}

/** 상품이 놓인 네 자리 — lib/productResolve.ts:52-60 Quadrant */
export type Quadrant =
  /** 도매에 있고 같은 상품이 시장에서 확인됨 → 마진 확정 */
  | "confirmed"
  /** 같은 상품은 없지만 비슷한 상품들이 팔린다 → 시세 밴드로 판매가 */
  | "band"
  /** 시장에서 비슷한 것조차 못 찾음(또는 아직 대조 전) */
  | "unknown"
  /** 해외에 있음 → 국내 판매가를 역으로 확인해야 기회인지 안다 */
  | "overseas";

/** 신규등록 가격의 사업성 — lib/sourcingPolicy.ts:73 NewListingViability(판정 규칙 :75-101) */
export type NewListingViability = "strong" | "viable" | "watch" | "uncompetitive" | "floor_only";

/** lib/productDraft.ts:35-45 DraftStatus */
export type DraftStatus = "draft" | "ai_reviewed" | "ready" | "held" | "approved" | "listed" | "dropped" | "trashed";

// ─────────────────────────────────────────────────────────────────────────
// #8 POST /api/v2/collect — 본문 없음
// ─────────────────────────────────────────────────────────────────────────

/**
 * POST /api/refresh 의 시작과 같은 동작(중복 실행 방지 60초 · 진행 중 이력 확인 포함).
 * 진행은 #4 status(kind "collect")로 본다.
 */
export type CollectRes = Res<{
  /** false = 이미 수집 중이거나 방금 실행함 — reason 에 사유 */
  started: boolean;
  reason: string;
  /** 직전 실행의 실패 사유(없으면 null) */
  previousError: string | null;
  logReason: string | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #11 POST /api/v2/sourcing/search
// ─────────────────────────────────────────────────────────────────────────

export interface SearchReq {
  /** 1~100자. 앞뒤 공백 제거 */
  q: string;
}

/**
 * resolveKeywords mode search(lib/keywordResolve.ts:531-566) 결과 한 줄.
 * 저장분이 있으면 그 위에 비어 있는 축만 실시간으로 채운다(검색광고·입찰가·검색 지문·성인·도매 매물·12개월 추이).
 * 검색량을 못 받으면 Fail(사유) — 빈 성공으로 숨기지 않는다.
 * 성공하면 keyword_lookup 표에 저장한다(lib/keywordLookup.ts): row_json = keywords.ts KeywordRow(Rust #10 scope=search 가 싣는 행,
 * 판정·등급은 추천 표와 같은 규칙) · candidate_json = 이 candidate 전체(#12 가 12개월 추이를 여기서 읽는다).
 * 결과 표시: 화면은 이 응답으로 **팝업**(키워드 정보 + 카테고리 + 판정)을 바로 띄운다 — 판정은 row(저장한 표 행)라
 * 추천 창 밖(제외)이어도 숨지 않는다. 표는 #10 scope=search 로 다시 읽는다(화면통일 — 검색 결과 = 추천 표와 같은 행).
 * 🔴 검색은 도매·시장가 외부 조회를 하지 않는다 — 그것은 팝업의 버튼(#15 quick)이 한다.
 *
 * 카테고리 = 쿠팡 카테고리 추천(lib/coupangOps.ts predictCategory) — 연관어·수집 계보가 아니다.
 * lib/sourcingCollector.ts predictKeywordCategory 가 수집과 같은 캐시(keyword_category_predict)·같은 규칙으로 1건을 묻고 적는다.
 * 확정되면 candidate.category 를 이 경로(source "coupang-predict")로 바꾼 뒤 저장한다 — 표 행 상위›중위도 같은 경로다.
 */
export type SearchRes = Res<{
  query: string;
  candidate: KeywordCandidate;
  category: SearchCategory;
  /** 저장한 표 행(keyword_lookup.row_json — 판정·제외 사유·등급). 저장하지 못했으면 null(사유는 storedReason) */
  row: KeywordRow | null;
  /** keyword_lookup 에 저장했나. false 면 storedReason 에 사유(조회 결과는 이 응답에만 있다) */
  stored: boolean;
  storedReason: string | null;
  logReason: string | null;
}>;

/** 검색 키워드의 쿠팡 카테고리 — keyword_category_predict 한 줄(CategoryPredictRow lib/sourcingCollector.ts)에 cached 를 더했다 */
export interface SearchCategory {
  /** ok = 상위·중위까지 있는 경로 확정 · failed = reason 에 사유(빈칸으로 두지 않는다) */
  status: "ok" | "failed";
  categoryId: string | null;
  /** " > " 경로(depth1 부터). 실패여도 1단계 경로면 값이 있을 수 있다 */
  path: string | null;
  top: string | null;
  mid: string | null;
  reason: string | null;
  /** 예측한 시각(ISO) */
  predictedAt: string;
  /** 확정 실패를 다시 물을 수 있는 시각. null = 다음 검색·수집 때 다시 묻는다 */
  retryAfter: string | null;
  /** true = 이번에 묻지 않고 저장분을 썼다 */
  cached: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// #12 GET /api/v2/sourcing/keywords/{kw}
// ─────────────────────────────────────────────────────────────────────────

/** 키워드 판정어 3개(A-4 ④) — keywords.ts Lane 과 같다. 제외 종류는 KeywordExcludedKind */
export type KeywordVerdict = "통과" | "확인 대기" | "제외";

/** 제외 종류 — S2 표와 같은 말(Rust 소유 keywords.ts ExcludedKind 그대로: legal·scope·nonProduct·hardGate·noSupply·outOfRange·rejected) */
export type KeywordExcludedKind = ExcludedKind;

/** watchlist.status — ★ 확정 = starred · 숨김 = excluded. 쓰기는 #13(Rust) */
export type WatchStatus = "candidate" | "confirmed" | "rejected" | "starred" | "excluded";

export interface KeywordHead {
  keyword: string;
  /** 소속 상위·중위·경로 — keywordLineageSql lib/db.ts:166(① 쿠팡 판정 ② 수집 계보). LLM 분류는 쓰지 않는다 */
  top: string | null;
  mid: string | null;
  path: string | null;
  lineageSource: "coupang-predict" | "seed" | null;
  /** 화면 말 — "쿠팡 판정" · "수집 계보" */
  lineageLabel: string | null;
  /**
   * 판정 — S2 공용 표 행(keywords.ts KeywordRow 머리말의 채우는 규칙 1~6)과 같은 순서·같은 채점 스냅샷(keyword_score 최신 날짜).
   * 채점 표에 없으면 추천 풀 진입 조건(poolExclusion)으로 제외 사유를 내고(분류 없음 = null + "분류 대기"), 걸리지 않으면 watchlist 판단.
   * 사유가 비면 gate_note → "동일상품 확인 SKU N개"(keywords.ts 와 같다).
   * 직접 검색 저장분(keyword_lookup)이 채점보다 늦으면 그 행(row_json 과 같은 규칙) — #10 scope=search 의 선택과 같다.
   * null 이면 사유는 missing field "verdict"
   */
  verdict: KeywordVerdict | null;
  /** verdict 가 "제외"일 때만 값이 있다. 분류 대기(상품성 분류 전)는 verdict null + verdictReason "분류 대기 — …" */
  excludedKind: KeywordExcludedKind | null;
  verdictReason: string | null;
  /** 판정과 같은 출처의 점수·근거 비율(수집 끝 채점 값). 법무 제외면 null. candidate.score 는 저장분으로 이 자리에서 다시 잰 값 */
  recommendScore: number | null;
  coverage: number | null;
  /** 이 키워드가 수집된 최신 스냅샷 날짜(YYYY-MM-DD) */
  snapshotDate: string | null;
  /** 그 스냅샷을 채점한 시각(ISO). 채점 전이면 null */
  scoredAt: string | null;
  watchStatus: WatchStatus | null;
  /**
   * "왜 지금 추천하나" 사유 카드 — keywords.ts KeywordRow.reasons 와 같은 출처·같은 순서(최신 채점 스냅샷의 keyword_score.reasons).
   * 채점 행이 없거나 옛 행이면 빈 배열(화면 "사유 기록 없음"). 기록이 손상됐으면 #12 가 500 Fail(키워드·사유) — 빈 카드로 숨기지 않는다.
   */
  reasons: KeywordReason[];
}

/** 월 검색량 수집 이력 — keyword_daily 스냅샷마다 실측(추정 아님) */
export interface QcHistoryPoint {
  snapshotDate: string;
  monthlyQc: number;
}

export type KeywordDetailRes = Res<{
  keyword: string;
  /**
   * keyword_daily 에 있나. false 면 수집된 적 없는 키워드 — head 는 키워드만, candidate null.
   * 화면은 "수집된 적 없음 · [조회]"(#11)를 띄운다(S3 빈 상태).
   */
  collected: boolean;
  head: KeywordHead;
  /**
   * 저장분으로 만든 한 줄 — resolveKeywords mode list(trends:false, lib/keywordResolve.ts:600-641).
   * 판정 근거 표 = candidate.scored.components · 근거 비율 = candidate.scored.evidence · 미확인 = candidate.missing.
   * 입찰가(evidence.bid1·bid3)는 저장분만(keyword_daily.bid1·bid3) — 없으면 null + missing.
   */
  candidate: KeywordCandidate | null;
  trend: {
    /** 12개월 추이 — 직접 검색 저장분(keyword_lookup.candidate_json)에서. 조회 이력이 없으면 null(사유는 missing field "trendSeries") */
    series: TrendPoint[] | null;
    /** series 의 estimatedQc 는 추정치다 — 화면은 "추정치" 라벨을 붙인다 */
    estimated: true;
    /** 수집 스냅샷별 실측 월 검색량(오래된 순) */
    history: QcHistoryPoint[];
  };
  /** 법무 — judge({keyword, categoryPath}) — 입력은 app/sourcing/[keyword]/page.tsx:140-142 와 같다 */
  legal: LegalJudgement;
  missing: Missing[];
}>;

// ─────────────────────────────────────────────────────────────────────────
// #14 GET /api/v2/sourcing/keywords/{kw}/skus
// ─────────────────────────────────────────────────────────────────────────

/** SKU 출처(S5 라우트 /sourcing/sku/:origin/:no 의 origin). supply = 도매매(위탁) · dome = 도매꾹(사입) */
export type SkuOrigin = "supply" | "dome" | "1688" | "temu" | "aliexpress";

/** 경로 열(A-3 6단계). EXACT = quadrant confirmed · 신규등록 = band·overseas. unknown 이면 null(관찰) */
export type SkuRoute = "EXACT" | "신규등록";

/** 매입처 — supply=위탁 · dome=사입 · 1688·temu·aliexpress=해외 */
export type SkuBuyVia = "위탁" | "사입" | "해외";

/** SKU 판정어 4개(A-4 ④) */
export type SkuVerdict = "S급" | "검토" | "관찰" | "탈락";

/** 판매 근거 수준 — same=같은 상품 실가 · band=이 상품과 비슷한 것들의 시세 · pool=키워드 전체 표본 · none=모름 */
export type SaleBasis = "same" | "band" | "pool" | "none";

export interface SkuRow {
  /** {origin}:{no} — lib/productResolve.ts:64 id 규칙과 같다 */
  id: string;
  origin: SkuOrigin;
  no: string;
  title: string;
  /** 대표 사진 URL(원격). 없으면 null */
  image: string | null;
  quadrant: Quadrant;
  route: SkuRoute | null;
  buyVia: SkuBuyVia;
  /** 매입 — 해외는 환율표 환산가(관세·국제배송 미반영, costNote 에 명시) */
  cost: {
    /** 매입가(원). 환산 실패 등으로 모르면 null */
    amount: number | null;
    /** 원 통화 가격(해외만 원 통화, 국내는 amount 와 같다) */
    original: number;
    currency: string;
    moq: number | null;
    shipFee: number | null;
    /** 배송비 부담 주체 원문(도매꾹 표기). 모르면 null */
    shipBearer: string | null;
    url: string | null;
    costNote: string | null;
  };
  /** 판매 근거 */
  sale: {
    basis: SaleBasis;
    /** 판매 근거가(원). basis none 이면 null */
    price: number | null;
    /** 사람이 읽는 한 줄 — "같은 상품 · 네이버 9,900원 · 유사도 0.82" 같은 원문 */
    label: string;
    /** same 일 때 짝 상품 */
    matchTitle: string | null;
    matchUrl: string | null;
    similarity: number | null;
    /** 신규등록 가격의 근거 분포(ProductCandidate.suggested.marketEvidence lib/productResolve.ts:207-216) */
    market: {
      source: "band" | "keyword" | "none";
      sampleN: number;
      soldSamples: number;
      low: number | null;
      p25: number | null;
      median: number | null;
      p75: number | null;
      high: number | null;
    } | null;
    viability: NewListingViability | null;
  };
  /** 개당 마진·마진율. 판매 근거가 없으면 둘 다 null — 짐작으로 채우지 않는다 */
  margin: {
    unit: number | null;
    rate: number | null;
    /** confirmed = 같은 상품 실가 기준 · suggested = 신규등록 추천가 기준(참고) · detail = 상세 확인(#15 detail) 결과 */
    basis: "confirmed" | "suggested" | "detail" | null;
  };
  /** 판매 방식별 최소마진 — minMarginRateFor lib/sourcingPolicy.ts:47(위탁 10% · 사입 15% · 해외 15%) */
  minMarginRate: number;
  /** 마진율 − 최소마진(비율 차). 마진율을 모르면 null */
  vsMin: number | null;
  /**
   * 판정 — 명세 S4 아래 가정 문단(ui/README.md:223, 확정 C-2):
   *   법무 BLOCK · 최소마진 미달 · 신규등록 가격이 시장 75% 선 위(uncompetitive) → 탈락
   *   최소마진 이상 + EXACT → S급 · 최소마진 이상 + 신규등록(표본 충분 strong·viable) → 검토
   *   판매가 미확인 · 표본 부족(watch·floor_only) → 관찰
   */
  verdict: SkuVerdict;
  verdictReason: string;
  legal: LegalJudgement;
  /** 이 SKU 의 최신 초안(product_draft). 없으면 null. 등록됨 = status "listed" */
  draft: { id: string; status: DraftStatus; updatedAt: string } | null;
  /** 이 행을 만든 저장분 — match = 상품단위 대조(product_match) · source = 다중 소스 조회 캐시 · detail = 상세 확인(프로세스 메모리) */
  from: ("match" | "source" | "detail")[];
  /** 이 행의 사실이 확인된 시각(ISO 또는 YYYY-MM-DD) */
  checkedAt: string;
  missing: Missing[];
}

/** 소스별 조회 상태 한 줄 — "성공 N건 / 실패 사유" */
export interface SkuSourceStatus {
  /** naver · coupang · domeggook · 1688 · temu · aliexpress · naver_extended · coupang_index(다중 소스) · match(상품단위 대조) · detail(상세 확인) */
  source: string;
  label: string;
  ok: boolean;
  count: number;
  reason: string | null;
  checkedAt: string | null;
  /** 저장분 유효기간이 지났나(다중 소스 캐시 expires_at). 지났어도 보여주되 다시 조회를 권한다 */
  stale: boolean;
}

/** "다른 상품으로 판정" 접힘 한 줄 — 다중 소스 대조(assessItemMatch lib/multiSource.ts:145)가 excluded 로 뺀 것 */
export interface OtherProduct {
  platform: string;
  title: string;
  reason: string;
  url: string | null;
}

export type SkusRes = Res<{
  keyword: string;
  /** looked-up = 저장된 조회 결과가 하나라도 있음 · not-looked-up = "아직 상품을 조회하지 않았습니다 · [빠른 조회]" */
  state: "looked-up" | "not-looked-up";
  /** 정렬: 판정(S급→검토→관찰→탈락) → 마진율 내림차순 */
  rows: SkuRow[];
  sources: SkuSourceStatus[];
  otherProducts: OtherProduct[];
  missing: Missing[];
}>;

// ─────────────────────────────────────────────────────────────────────────
// #15 POST /api/v2/sourcing/keywords/{kw}/lookup
// ─────────────────────────────────────────────────────────────────────────

/**
 * quick  = 빠른(수 초): 다중 소스 quick(네이버+도매꾹) · 시장가(market-refresh) · 공급 수(supply-refresh) — 끝난 뒤 응답
 * full   = 전체 소스(1~3분): 다중 소스 full(네이버·쿠팡·1688·Temu·AliExpress·도매꾹) · 시장가 · 공급 수 — jobId 즉시 반환
 * detail = 상세 확인(건당 약 50초, 저장된 "자동" 조건): products/extract — jobId 즉시 반환
 */
export type LookupDepth = "quick" | "full" | "detail";

export interface LookupReq {
  depth: LookupDepth;
  /**
   * true = 다중 소스 저장분이 유효기간 안(quick 6시간 · full 24시간, app/api/multi-source/route.ts:26-27)이어도 다시 조회.
   * 생략·false = 유효한 저장분이 있으면 그것을 쓴다(외부 호출 없음 — steps.reason 에 "저장분" 표시)
   */
  refresh?: boolean;
}

export type LookupStepName = "source" | "market" | "supply" | "detail";

export interface LookupStep {
  step: LookupStepName;
  /** 화면 말 — "다중 소스" · "시장가" · "공급 수" · "상세 확인" */
  label: string;
  /** null = 아직 진행 중(full·detail 의 시작 응답) */
  ok: boolean | null;
  /** 받아 온 건수(모르면 null) */
  count: number | null;
  reason: string | null;
}

export type LookupRes = Res<{
  keyword: string;
  depth: LookupDepth;
  /** quick = null(끝난 결과가 steps 에 있다) · full·detail = 진행을 #4 status 에서 찾는 id */
  jobId: string | null;
  /** false = 같은 키워드·깊이가 이미 돌고 있어 그 작업에 합류했다(jobId 는 그 작업) */
  started: boolean;
  steps: LookupStep[];
  logReason: string | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #16 POST /api/v2/sourcing/keywords/{kw}/match — 본문 없음
// ─────────────────────────────────────────────────────────────────────────

/**
 * 상품단위 대조(collectMatchForKeyword lib/sourcingPipeline.ts:697 — 도매매 상위 6건 × 시장가 검색, 30~90초).
 * 1분을 넘길 수 있어 jobId 를 즉시 반환하고, 끝나면 결과는 product_match 에 저장돼 #14 가 읽는다.
 */
export type MatchRes = Res<{
  keyword: string;
  jobId: string;
  /** false = 같은 키워드 대조가 이미 돌고 있어 합류했다 */
  started: boolean;
  logReason: string | null;
}>;
