/**
 * S2 소싱 탐색 — Rust 네이티브(rust/server/src/sourcing.rs).
 *   #9  GET  /api/v2/sourcing/tree                    좌측 범위 목록(큐레이션 시장 › 기준 분류 칸)
 *   #10 GET  /api/v2/sourcing/keywords                공용 키워드 표 — 다섯 범위가 같은 행·같은 판정어
 *   #13 POST /api/v2/sourcing/keywords/{kw}/watch     ★ 확정 / 숨김 / 해제
 *
 * 🔴 GET(#9·#10)은 저장분만 읽는다 — 외부 호출 0 · DB 쓰기 0. 검색 조회·적재는 Node #11 이다.
 * 🔴 매입가·판매가·마진 열은 없다(S2 안 들어가는 기능). 클릭단가(bid3)는 수익성 증거일 뿐 광고비로 빼지 않는다.
 * 행 모양 변환은 이 서버 한 곳이다(ui/README.md A-4 ①) — 화면이 행을 다시 만들지 않는다.
 * Node 가 #11 결과를 keyword_lookup.row_json 에 **이 KeywordRow 모양 그대로** 저장한다 → 행 타입을 바꾸면 lead 와 먼저 맞춘다.
 */
import type { Res } from "./common";

export type Grade = "A" | "B" | "C" | "D";

/** 판정어 3개(A-4 ④) */
export type Lane = "통과" | "확인 대기" | "제외";

/**
 * 제외 종류(lane "제외"일 때만) — 화면 말 · 근거:
 *   legal      "법무 차단"    채점 표 keyword_score.legal_blocked, 또는 풀 판정의 keywordLegalBlock(lib/sourcingSeeds.ts:343 — BLOCK·GATE·CERT, 시장 보정 반영)
 *   scope      "범위 밖"      채점 표 scope_blocked — 쿠팡 판정 카테고리가 켜진 큐레이션 밖·제외 하위(lib/sourcingCollector.ts:558 applyPredictedCategories),
 *                             또는 풀 판정의 첫 조건 — 발굴 시드가 꺼짐(seed_universe.active=0, 시드가 없는 직접 검색 키워드는 해당 없음)
 *   nonProduct "비상품"       keyword_category.is_product=0 "비상품 판정" · sourcing_fit=0 "소싱 부적합 판정"(+ " — product_note"),
 *                             또는 검색어 형태 서비스·장소·정보탐색(lib/grade.ts:413 keywordShape)
 *   hardGate   "하드 게이트"  gradeKeyword blocked 중 형태 뒤에 남는 것 — 성인(lib/grade.ts:423-434)
 *   noSupply   "매물 0건"     supply_daily 최신 도매 매물 0건으로 확인(null 은 미확인이라 제외 아님)
 *   outOfRange "풀 창 밖"     월 검색이 1,000~60,000회(KEYWORD_POLICY) 밖이거나 광고 클릭 0
 *   rejected   "게이트 제외"  채점 행 없이 자동 선별 게이트가 뺀 것(watchlist.status='rejected', 사유 gate_note)
 * 풀 판정(nonProduct·hardGate·noSupply·outOfRange·legal)은 lib/sourcingRun.ts:609 poolExclusion 과 같은 함수·같은 순서·같은 문장이다
 * (채점·검색 저장 행 lib/keywordLookup.ts·Rust #10 이 모두 이것을 쓴다).
 */
export type ExcludedKind = "legal" | "scope" | "nonProduct" | "hardGate" | "noSupply" | "outOfRange" | "rejected";

/**
 * 공용 키워드 표 한 줄 — 8열: 키워드 · 상위›중위(+출처) · 월 검색 · 클릭단가 3위 · 공급 후보 · 근거 % · 점수·등급 · 판정·사유.
 * 의미는 app/sourcing/KeywordTable.tsx:12-30 KeywordTableRow 와 같고 bid3·excludedKind·watch 를 더했다.
 * 없는 값은 null(0 으로 채우지 않는다) — 화면은 "—".
 *
 * 채우는 규칙(서버 한 곳):
 *   top·mid·categorySource  lib/db.ts keywordLineageSql — ① 쿠팡 카테고리 판정 ② 키워드 자신이 큐레이션 시드일 때 그 계보 ③ 없으면 null(분류 대기). 말은 lib/lineageLabel.ts
 *   monthlyQc·bid3          keyword_daily(행 스냅샷)의 total_qc·bid3
 *   supplyCount             supply_daily market='supply' 최신 1건(lib/keywordResolve.ts readStored 와 같은 읽기)
 *   score·coverage          keyword_score(채점 스냅샷). 법무 제외 행·채점 행이 없는 행은 null
 *   lane·excludedKind·reason  처음 맞는 것(app/sourcing/category/[cat]/CategoryKeywords.tsx toTableRow 이식 + 풀 판정):
 *     채점 행이 있으면  ① legal_blocked=1 → 제외·legal(blocked_reason) ② scope_blocked=1 → 제외·scope(scope_reason)
 *                       ③ 지금 분류가 is_product=0·sourcing_fit=0 → 제외·nonProduct ④ verdict_screen 통과·확인 대기(reason_screen)
 *     채점 행이 없고 행 스냅샷에 있으면  poolExclusion(위 ExcludedKind 머리말) → 제외·그 종류.
 *                       걸리지 않았는데 분류가 없으면 lane null + "분류 대기 — 상품성 분류(비상품·소싱 적합) 전이라 추천 풀에 아직 들어가지
 *                       않았습니다"(lib/keywordLookup.ts UNCLASSIFIED_REASON)
 *     그 밖(풀 조건은 맞는데 채점 행이 없음 · 스냅샷에 없는 ★ 행 — 스냅샷에 없는 행은 ③ 비상품만 본다)
 *                       watchlist.status confirmed·starred → 통과 · candidate → 확인 대기 · rejected → 제외·rejected · 그 밖 null
 *     사유가 비면 gate_note, 그것도 없고 동일상품 확인 SKU 가 있으면 "동일상품 확인 SKU N개"
 *   grade                   제외가 아니고 score 가 있을 때만. 모집단 = 채점 스냅샷의 추천 풀(법무·범위 제외 뺀 keyword_score 전체).
 *                           20건 이상이면 lib/grade.ts gradeByPercentile(DEFAULT_CUTOFFS), 미만이면 gradeByReference.
 *                           → 같은 키워드는 어느 범위에서 봐도 같은 등급이다.
 *   watch                   사용자 판단 — watchlist.status starred → "starred" · excluded → "excluded" · 그 밖 null
 */
export interface KeywordRow {
  keyword: string;
  top: string | null;
  mid: string | null;
  /** 상위·중위를 정한 출처 — "쿠팡 판정" · "수집 계보" · "데이터랩 분야". 모르면 null */
  categorySource: string | null;
  monthlyQc: number | null;
  /** 파워링크 3위 예상 클릭단가(원) — 수익성 증거 */
  bid3: number | null;
  /** 도매 매물 수 */
  supplyCount: number | null;
  /** 근거 비율 0~1 */
  coverage: number | null;
  /** 채점 점수 0~100(수집 끝에 굳힌 값 — 다시 계산하지 않는다) */
  score: number | null;
  grade: Grade | null;
  lane: Lane | null;
  /** lane 이 "제외"일 때만 값이 있다 */
  excludedKind: ExcludedKind | null;
  reason: string | null;
  watch: "starred" | "excluded" | null;
  /**
   * "왜 지금 추천하나" 사유 카드 — keyword_score.reasons(JSON, 수집 끝 채점 때 굳힌 값 · lib/keywordSignals.ts). 채점 행이 없으면 빈 배열.
   * 순서 = good(점수 높은 순, 최대 3) → caution(최대 2) → unknown(전부). 옛 채점 행(reasons 열 없음·NULL)도 빈 배열 — 화면은 "사유 기록 없음".
   */
  reasons: KeywordReason[];
}

/** 신호 이름 — 판매 속도 · 가격 여유 · 검색 가속도 · 계절성 · 경쟁 과열 · 공급 안정성 · 내 판매 결과 */
export type SignalKind = "salesVelocity" | "searchMomentum" | "seasonality" | "overheat" | "supplyStability" | "myResults";

/**
 * 사유 한 줄. text 는 사람이 읽는 완결 문장(숫자·기간·표본 수 포함 — 예: "최근 14일 같은 상품 3개 리뷰 +1,240건(주 +620) · 풀 상위 5%").
 * tone: good = 추천 이유 · caution = 주의 · unknown = 재료가 없어 판단 못 함(text 에 무엇이 없는지).
 * asOf = 그 신호의 기준 날짜(YYYY-MM-DD) — 재료가 오래되면 화면이 날짜로 보인다. 재료가 없으면 null.
 */
export interface KeywordReason {
  signal: SignalKind;
  tone: "good" | "caution" | "unknown";
  text: string;
  asOf: string | null;
}

// ─────────────────────────────────────────────────────────────────────────
// #10 GET /api/v2/sourcing/keywords
// ─────────────────────────────────────────────────────────────────────────

/**
 * 범위(scope) — 행을 어디서 모으나. 스냅샷 = keyword_daily 최신 날짜, 채점 스냅샷 = keyword_score 최신 날짜(수집 중이면 하루 앞설 수 있다).
 *   recommend  lib/sourcingRun.ts recommendKeywords(screen) 그대로 — 저장된 채점에서 통과 → 확인 대기, 점수순, 상위›중위당 3개, 판정별 limit.
 *              점수·판정도 스냅샷 날짜의 채점을 쓴다(채점 전이면 200 Fail). 제외 행은 행에 없고 excluded 수만 있다.
 *   cat        lib/db.ts categoryKeywords 그대로 — 소속 상위 = top(필수)·중위 = mid, 범위 = 카테고리 리포트와 같은 SCOPE_SQL(월 1,000회 이상·
 *              광고 클릭 있음)·비상품 제외. 점수는 lib/db.ts keywordScores 처럼 채점 스냅샷에서 읽는다.
 *   market     큐레이션 시장 m(필수, 시장 이름) — cat 과 같은 모집단 식·행 규칙·제외 집계에 소속 상위·중위 대신 **소속 경로**로 고른다:
 *              소속 경로(쿠팡 판정 category_path, 없으면 키워드 자신인 시드의 경로)가 시장 앵커와 같거나 그 아래(" > " 경계)이고
 *              시장 수동 제외(exclude) 아래가 아닌 키워드. sub(선택) = 그 시장 앵커 안의 한 경로(#9 nodes[].path) — 그 아래만.
 *              m 없음 · 모르는 시장 · 앵커 밖 sub → 400 Fail(사유). 행 수(total)는 #9 의 그 시장·칸 keywords 와 같다.
 *   starred    watchlist.status='starred' 전부(★ 확정). 스냅샷에 없는 키워드도 행으로 싣는다(값은 null). portfolio 에 쏠림 경고.
 *   search     저장분만 — ① 채점 스냅샷 keyword_score 에서 keyword 가 q 를 포함하는 키워드(행 값은 채점 스냅샷 기준)
 *              ② keyword_lookup(#11 조회 저장분)에서 keyword 가 q 를 포함하는 행의 row_json.
 *              같은 키워드가 둘 다 있으면 keyword_lookup.looked_up_at 이 keyword_score.scored_at 보다 늦을 때 ②, 아니면 ①.
 *              keyword_lookup 표가 없으면(조회 이력 0) ②는 빈 결과로 정상.
 *
 * 필터(모든 범위 공통, 값이 없으면 걸지 않는다):
 *   top·mid       상위·중위 정확 일치(mid "(중분류 없음)" = 중위 없음). recommend 는 keyword_score.top/mid_category 에, 그 밖은 행의 top·mid 에.
 *   q             키워드 부분일치(앞뒤 공백 제거, 100자까지). search 에서는 필수.
 *   verdict       통과 · 확인 대기 · 제외
 *   minQc         월 검색 ≥ (값이 null 인 행은 빠진다)
 *   minSupply     공급 후보 ≥ (null 은 빠진다)
 *   minCoverage   근거 비율 ≥ — **0~1 소수**(화면 % ÷ 100). null 은 빠진다
 *   limit         recommend 전용 판정별 행 수. 기본 12, 1~300
 * scope 가 없으면 recommend. 숫자가 아닌 값·모르는 scope·verdict·0~1 밖의 minCoverage → 400 Fail.
 *
 * 응답 크기: 서버 페이지를 두지 않고 **필터 뒤 최대 400행을 한 번에** 준다(total·truncated 로 잘림을 알린다).
 *   근거 — S2 완료 조건 ③(범위 전환 요청 1회) · ④(400행 스크롤, 가상화 B-9), 카테고리 목록 상한 400(lib/db.ts categoryKeywords),
 *   정렬·필터·"제외 N건"이 전체 기준이어야 해서. 400행 ≈ 비압축 110KB · gzip 약 20KB.
 * 정렬: recommend = 통과 → 확인 대기, 각 점수↓·월 검색↓·키워드↑ · cat = 월 검색↓·키워드↑ · search = q 와 같은 키워드 먼저, 월 검색↓·키워드↑ ·
 *       starred = 월 검색↓(null 뒤)·키워드↑.
 * 상태 코드: 스냅샷 없음 409 Fail · 채점 전(recommend) 200 Fail · 표·열 부재 등 저장소 오류 500 Fail.
 */
export type KeywordScope = "recommend" | "starred" | "cat" | "market" | "search";

export interface KeywordFilters {
  top: string | null;
  mid: string | null;
  /** market 범위의 시장 이름(m)·기준 분류 경로(sub). 다른 범위는 null */
  market: string | null;
  sub: string | null;
  q: string | null;
  verdict: Lane | null;
  minQc: number | null;
  minSupply: number | null;
  minCoverage: number | null;
}

/**
 * 표 아래 "제외 N건" — 이 범위(필터 적용 전)에서 제외된 수. total = 제외 종류 합(분류 대기는 제외가 아니라 넣지 않는다).
 * recommend: legal·scope = recommendKeywords totals 그대로, nonProduct = 풀 창 안에서 분류가 비상품·부적합으로 끝난 수,
 *   unclassified = totals.unclassified, hardGate·noSupply·outOfRange·rejected = null(추천 범위는 풀 밖 전수를 세지 않는다 — 0 이 아니라 모름).
 * cat·market: nonProduct 에 목록이 비상품 제외로 뺀 수(lib/db.ts productFilter)도 더한다.
 */
export interface ExcludedSummary {
  total: number;
  legal: number;
  scope: number;
  nonProduct: number;
  hardGate: number | null;
  noSupply: number | null;
  outOfRange: number | null;
  rejected: number | null;
  /** 분류 대기(lane null) 행 수 */
  unclassified: number;
}

/** ★ 확정의 한 주제 쏠림 — lib/db.ts starredPortfolio + lib/topicStats.ts portfolioVerdict(임계 0.6) */
export interface Portfolio {
  topics: { topic: string; n: number }[];
  total: number;
  /** 최상위 주제 비중 ≥ 60% 이고 주제가 2개 이상이면 경고 문장, 아니면 null */
  warning: string | null;
}

/** recommend 범위의 채점 요약 — lib/sourcingRun.ts RecommendResult 그대로 */
export interface RecommendSummary {
  /** 조건검색 전 후보 수(법무·범위 제외 뺀 저장분) */
  poolSize: number;
  /** 쿼터·limit 전 판정별 수(조건검색 적용 뒤). legalExcluded·scopeExcluded 는 조건검색 전 */
  totals: { passed: number; pending: number; legalExcluded: number; scopeExcluded: number; unclassified: number };
  /** 판정별 limit · 상위›중위당 상한(KEYWORD_POLICY.maxPerMidCategory) */
  limit: number;
  perMid: number;
  /** 뽑혔지만 스냅샷 행이 없어 행을 만들지 못한 키워드(숨기지 않는다) */
  unresolved: string[];
}

export type KeywordsRes = Res<{
  scope: KeywordScope;
  /** 행 소속·월 검색·클릭단가를 읽은 스냅샷(keyword_daily). search 는 채점 스냅샷과 같다 */
  snapshotDate: string | null;
  /** 점수·판정·등급을 읽은 채점 스냅샷과 그 시각. 채점 전이면 null(그때 score·grade·채점 판정은 전부 null) */
  scoredSnapshotDate: string | null;
  scoredAt: string | null;
  /** 이 표에 무엇이 들어왔나 한 줄(분모) — 예: "주방용품 · 월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드" */
  populationLabel: string;
  filters: KeywordFilters;
  rows: KeywordRow[];
  /** 필터 뒤 400행 상한 전 행 수 */
  total: number;
  truncated: boolean;
  excluded: ExcludedSummary;
  /** 등급 모집단이 20건 이상이면 percentile, 미만이면 reference, 채점 전이면 null */
  gradeBasis: "percentile" | "reference" | null;
  /** recommend 에서만 */
  recommend: RecommendSummary | null;
  /** starred 에서만 */
  portfolio: Portfolio | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #9 GET /api/v2/sourcing/tree
// ─────────────────────────────────────────────────────────────────────────

/**
 * 큐레이션 시장(defaults/curated_markets.json — lib/sourcingSeeds.ts CURATED_MARKETS 와 같은 파일)과 시장 안 기준 분류 칸.
 * 켜짐 = settings.json sourcingFocus(lib/settings.ts readSettings 규칙: 파일·필드가 없으면 전 시장).
 * 수는 #10 market 범위와 **같은 모집단**에서 지금 센다(최신 keyword_daily 스냅샷 · SCOPE_SQL · 비상품 제외 · 소속 경로가 앵커 아래 ·
 * 수동 제외 아래 아님) → 시장의 keywords = scope=market&m= 의 total, 칸의 keywords = scope=market&m=&sub=path 의 total.
 * 앵커가 여럿이면 합집합(한 키워드는 한 번만 센다).
 * passed = 그 키워드 가운데 채점 스냅샷 keyword_score 가 통과(법무·범위 제외 아님)인 수 = 표의 "통과" 중 채점 행이 있는 것.
 *   표의 "통과"에는 채점 행 없이 확정(watchlist confirmed·starred)된 키워드도 들어갈 수 있어 표가 조금 더 많을 수 있다.
 * 칸(nodes): 앵커가 하나면 그 바로 아래 분류들(키워드 많은 순 — 예: 주방용품 → 수저/컵/식기 · 취사도구 …), 앵커가 여럿이면 앵커마다 하나
 *   (파일 순서, 0 개도 그대로 — 예: 파티/이벤트 → 포장/파티용품 · 이벤트꽃). 앵커 자리에 바로 붙은 키워드(더 깊은 경로 없음)는 칸 없이
 *   시장 전체 수에만 들어간다.
 */
export interface TreeNode {
  /** 경로 끝 마디 */
  label: string;
  /** 전체 경로 — #10 sub 로 그대로 보낸다 */
  path: string;
  keywords: number;
  /** 채점 전이면 null(0 이 아니라 모름) */
  passed: number | null;
}

export interface TreeMarket {
  label: string;
  note: string;
  enabled: boolean;
  /** 시장 기준 분류 경로(정리된 모양, 중복 없음) */
  anchors: string[];
  /** 스냅샷이 없으면 null */
  keywords: number | null;
  /** 스냅샷이 없거나 채점 전이면 null */
  passed: number | null;
  /** 스냅샷이 없으면 빈 배열 + countsReason */
  nodes: TreeNode[];
}

export type TreeRes = Res<{
  /** 수를 센 수집 스냅샷(keyword_daily 최신). 없으면 null */
  snapshotDate: string | null;
  /** passed 를 센 채점 스냅샷. 채점 전이면 null(passed 는 전부 null + countsReason) */
  scoredSnapshotDate: string | null;
  /** 모집단 말 — lib/db.ts REPORT_SCOPE_LABEL */
  scopeLabel: string;
  /** keywords·passed 를 못 센 사유(스냅샷 없음·채점 전). null 이면 수치가 유효하다 */
  countsReason: string | null;
  /** CURATED_MARKETS 순서, 켜진 것·꺼진 것 모두 */
  markets: TreeMarket[];
  /** sourcingFocus 에 있지만 큐레이션 시장에 없는 라벨 — 버리지 않고 알린다 */
  unknownFocus: string[];
  /** settings.json 을 읽지 못해 기본값(전 시장 켜짐)으로 본 사유. null 이면 파일대로(또는 파일 없음 = 기본) */
  settingsReason: string | null;
}>;

// ─────────────────────────────────────────────────────────────────────────
// #13 POST /api/v2/sourcing/keywords/{kw}/watch
// ─────────────────────────────────────────────────────────────────────────

/** starred = ★ 확정 · excluded = 숨김 · candidate = 해제. app/api/watch-status/route.ts 와 같은 3값 */
export type WatchStatus = "starred" | "excluded" | "candidate";

export interface WatchReq {
  status: WatchStatus;
}

/**
 * S2·S3 어디서든 모든 키워드가 대상이다.
 * - watchlist 에 있으면 status 만 바꾼다(lib/watchCandidates.ts setWatchStatus 와 같은 UPDATE).
 * - 없으면 저장분으로 한 줄 만든다(외부 호출 0): added_date = 오늘(서버 현지 날짜) · reason "화면에서 직접 판단" ·
 *   seed·base_qc·base_depth = 최신 keyword_daily 행(seed 가 비면 "직접 추가"), 수집 행이 없으면 keyword_lookup 행
 *   (seed "직접 추가" · base_qc = row_json.monthlyQc · base_depth null). 둘 다 없으면 409 "먼저 조회하십시오 — 저장된 수요 데이터가 없습니다".
 * - starred 는 법무 차단 키워드면 400 + 차단 사유(최신 keyword_score.legal_blocked=1 또는 keyword_lookup 행 excludedKind "legal").
 *   excluded·candidate 는 허용.
 * - gate_note·gated_at(자동 판정 근거)은 어느 경우에도 쓰지 않는다.
 * 처리자 = 쿠키 이름(없으면 "(이름 없음)" — app/api/drafts/review/route.ts 와 같은 규칙) → access_log action "watch-{status}",
 * target 키워드, detail "이전 → 새"(새 줄이면 "(새 후보) → 새"). 기록 실패는 logReason(변경은 성공).
 * 본문·status 오류 400 · watchlist 표 없음·저장소 오류 500.
 */
export type WatchRes = Res<{
  keyword: string;
  status: WatchStatus;
  /** 바꾸기 전 watchlist.status(자동 게이트 값 confirmed·rejected 포함). 새로 만든 줄이면 null */
  previous: string | null;
  logReason: string | null;
}>;
