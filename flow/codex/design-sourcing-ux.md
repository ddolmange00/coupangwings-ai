# 소싱 탐색 UX · 키워드 루프 · 상품 선정 개선 설계문서 (RFC)

> 상태: 검토 대기. 승인 후 `flow/codex/plan-sourcing-ux.md`(구현계획)로 분해한다.
> 범위: Tracks A(흐름 연결) + B(키워드 루프) + C(진짜 마진 심사) + D(주제 중심 탐색).
> v2 변경: 대표님 요구사항 반영 — 주제 드릴다운 탐색, 직접 검색 온디맨드 분석, 광고비 반영 마진,
> 등록 상품수·검색량 추이, 도매매 포함 매입처 매칭, "한 번에 다 하지 않는" 단계적 심사 원칙.

## Overview

소싱 탐색기의 문제는 데이터 파이프라인이 아니라 **흐름**이다. 수집→판정까지는 정교하게 돌지만,
①탐색 화면에서 심사 화면으로 가는 링크가 끊겨 있고, ②심사에 필요한 조회를 사용자가 매번 손으로 눌러야 하며,
③사용자가 내린 판단(별표/제외)을 저장할 UI가 없어 다음 사이클이 학습되지 않고,
④외부 트렌드 신호가 수집 대상으로 흡수되는 통로가 없으며,
⑤탐색 자체가 "수집된 목록을 필터링"뿐이라 **주제 → 세부 키워드로 뻗어나가는 발견 경로**가 없다.

목표로 하는 최종 파이프라인(대표님 정의의 "진짜 소싱"):

```
[탐색] 취급 카테고리만 남기고 → 핫한 주제를 고르고 → 주제 안 세부 키워드 전개
       (검색량·경쟁도·등록 상품수·검색량 추이를 각각 표시)
   ↓
[발견] 직접 검색한 임의 키워드도 즉시 분석 — 수집 목록에 없어도
   ↓
[심사] 괜찮은 키워드 선택 → 매입처(도매꾹·도매매·1688·알리바바·테무·알리익스프레스)
       에서 상품 매칭으로 매입가 확인 + 네이버쇼핑·쿠팡 실제 판매가
   ↓
[판단] 수수료·배송비·광고비 제외 예상 마진, 손익분기, "얼마에 팔아야 경쟁력인지"
   ↓
[확정] 별표/제외가 다음 수집에 누적되는 학습 루프
```

본 문서는 네 트랙으로 개선한다:

- **Track A — 흐름 연결**: 탐색→심사→확정을 클릭 1~2회로 잇는다.
- **Track B — 키워드 루프**: 온디맨드 분석(직접 검색 즉시 응답), 트렌드 후보화, 판단 누적.
- **Track C — 진짜 마진 심사**: 광고비·ROAS까지 보이는 마진, 등록 상품수(경쟁 규모), 판매가 시나리오.
- **Track D — 주제 중심 탐색**: 카테고리 정리 → 핫한 주제 → 세부 키워드 드릴다운.

## Background & Motivation

### 현재 플로우와 고통 지점

| # | 지점 | 근거 |
|---|---|---|
| P1 | keywords 탭 키워드명이 링크가 아니다. 행 클릭은 펼침(공급패널)뿐 | `app/sourcing/SourcingRow.tsx:57` |
| P2 | category/[cat] 키워드 행도 동일 — 상품 드릴다운만 가능 | `app/sourcing/category/[cat]/KeywordRow.tsx:63-77` |
| P3 | 도매꾹 매입처 조회가 수동. 키워드를 넘어갈 때마다 반복 클릭 | `MultiSourceSourcing.tsx:232-236`, SupplyPanel 진입 대기 |
| P4 | 매칭 스테이지가 상위 40개 LIMIT. 나머지 confirmed는 영구 "매칭 대기" | `lib/sourcingPipeline.ts:10`, `matchTargets`:536-545 |
| P5 | 트렌드 급상승어 클릭 = keywords 검색뿐. seed_universe에 없으면 빈화면 | `LiveTrendPanel.tsx:52` |
| P6 | 사용자 판단 저장 UI 부재 (보존 로직은 이미 구현돼 있다) | `refreshWatchlist` `lib/sourcingPipeline.ts:120-140` |
| P7 | 리뷰수·평점이 선정에 미사용. market_item에 컬럼 자체가 없다 | `lib/sourcingSchema.ts:60-71`, `normalizeNaverProduct` `lib/marketSearch.ts:198-224` |
| P8 | 추천 카드가 숫자 나열. "왜 후보인지" 요약이 없다 | `app/sourcing/Pipeline.tsx:167` |
| **P9** | **검색이 DB에 수집된 키워드에서만 된다. 임의 키워드를 검색하면 빈 결과다** | `keywords/page.tsx:71-109` (`?q=` SQL LIKE) |
| **P10** | **주제→세부키워드 드릴다운이 없다. categories 탭은 수집 설정+대분류 통계표일 뿐** | `categories/page.tsx:11-31`, `CategoryReport.tsx:63-143` |
| **P11** | **광고비 반영 마진 계산기(`calcAdvanced`)가 lib에 있는데 소싱 화면 어디에도 안 쓰인다** | `lib/margin.ts:194-217` vs Pipeline/SupplyPanel이 base calcMargin만 사용 |
| **P12** | **등록 상품수(경쟁 규모)를 안 모은다. 시장가 표본 N건≠시장 전체 규모** | market_item DDL에 total 필드 없음 (`sourcingSchema.ts:60-71`) |
| **P13** | **검색량 변화 추이가 trends 탭 스냅샷 비교표로만 존재. 키워드별 시계열 뷰가 없다** | `trends/page.tsx` 스냅샷 diff, keyword_daily에는 데이터 축적됨 |
| **P14** | **매입처에 도매매가 없다** (도매꾹 API·1688·테무·알리익스프레스·쿠팡·네이버만) | `lib/multiSource.ts:24-30`, 크롤러 `incoming_crawlers/`(domea 없음) |

### 왜 기존 방식으론 깨지나

파이프라인은 "카테고리→키워드 확장"이라는 공급자 관점으로만 유니버스가 만들어진다. 실제 잘 팔리는
물건의 조기 신호(구글트렌드 급상승, 데이터랩 인기급등)는 화면에 *보여줄* 뿐 수집 대상이 되지 못한다(P5).
사용자가 매일 내리는 판단이 어디에도 축적되지 않아 후보 품질이 취향에 수렴하지 않는다(P6).
탐색 비용(수동 클릭 P1~P3)과 발견 경로 부재(P9, P10) 때문에 결국 홈 카드 상위 몇 개만 보게 되고,
나머지 데이터는 죽은 재고가 된다(P4). 그리고 마진 판단에서 광고비가 빠지면(P11)
"마진 25% = 좋음"이라는 오판이 생긴다 — 광고 10%를 넣는 순간 순익이 사라지는 구간(marginTier의
"광고 불가")이 실제로는 가장 흔한 함정이다.

## Goals / Non-Goals

**Goals (v1)**

1. 탐색 목록의 키워드명 클릭 → 심사 화면 직행 (P1, P2)
2. 키워드 상세 진입 시 오늘 도매꾹 조회가 없으면 quick 조회 자동 실행 (P3)
3. "상품단위 대조 실행" 버튼으로 단건 매칭 — 40 LIMIT 우회 (P4)
4. 트렌드/데이터랩 항목 "후보 추가" → 수요 확인 + watchlist 직행 + 공급 단건 즉시 수집 (P5)
5. 키워드별 `starred`/`excluded` 판단 저장·해제. starred는 confirmed처럼 수집 타깃, excluded는 전면 배제 (P6)
6. **직접 검색한 미수집 키워드도 즉시 분석**: 검색 즉시 keywordstool 조회 → 분석 카드 + "후보 추가" 액션 (P9)
7. **주제 중심 탐색 화면**: 취급 카테고리만 남긴 뒤, 핫한 주제 TOP → 주제 클릭 → 세부 키워드 전개 (P10)
8. 키워드 목록 컬럼 확장: 월 노출수(검색량)·경쟁도·광고 깊이·gap + **검색량 변화 스파크라인** (P13)
9. market_item에 `review_count` 추가 + 네이버 계열 파서가 reviewCount 추출. 부재는 NULL (P7)
10. **market_price에 등록 상품수(total) 기록** — 네이버쇼핑 응답 total 파싱 (P12)
11. **소싱 화면 전반에 광고비 반영 마진 표시**: calcAdvanced(withAd·minRoas·tier) 연결 — lib 이원화 없이 (P11)
12. **판매가 시나리오 뷰**: 손익분기~경쟁 중앙가 구간에서 판매가별 순익·경쟁력 포지셔닝 (신규)
13. 추천 카드 근거 요약 한 줄 ("수요 A · 공급 200+ · 광고포함 마진 18% · 경쟁 낮음") (P8)
14. **도매매 매입처 조사 과제 확정** — 접근성(로그인·약관) 검증 후 크롤러 신설 (P14, 선행조사)
15. 운전자본 경고·목표 기여도 배지 — margin.ts 기존 함수 연결만 (Track E)
16. starred 포트폴리오 뷰 + 주제 집중도 경고 (≥60%)
17. "광고 가능(마진 ≥30%)" 목록 프리셋 — lib 상수 재사용

**Non-Goals (v1 경계)**

- 폴링→SSE/WebSocket 전환 (기존 2.5s/30s 폴링 유지)
- MultiSourceSourcing "전체 6개 소스"(Chrome 크롤 1~3분) 자동화 — PC 부하·차단 위험 때문에 수동 유지
- LLM 임베딩 기반 주제 군집화 — seed(쿠팝 공식 카테고리) 그룹핑이면 충분 (→D10)
- 리뷰 기반 자동 필터링/강제 정렬 — v1은 표시와 점수 재료까지만
- 등록기(/products/new) 핸드오프 개편
- 알리바바(B2B) 신규 크롤러 — ali_1688.py가 1688을 담당하므로 v1은 현행 유지
- 도매매 크롤러 구현 자체 — v1은 조사 과제만 수행하고 구현은 별도 설계 (→D15)

## Key Decisions

| # | 결정 | 근거 |
|---|---|---|
| **D1** | 키워드명 진입은 `<Link>` 내비게이션. 행 펼침(공급패널 임베드)은 보조로 유지 | 펼침은 "가격만 훑기", 링크는 "심사하기" — 서로 다른 의도를 모두 지원 |
| **D2** | 도매꾹 자동조회는 **quick(네이버+도매꾹 HTTP)만**, full은 수동 유지. `MarketRefresh`의 "오늘 이미 있으면 스킵" 패턴 재사용 | Chrome 크롤 1~3분·차단 위험은 사용자 선택이 필요하다. 자동은 저렴하고 멱형인 경로만 |
| **D3** | 트렌드/직접검색 키워드의 흡수 경로는 settings.sourcingSeeds(시드)가 아니라 **watchlist 직행 후보**. `/api/watch-add`가 ①keywordstool 조회 ②keyword_daily 적재 ③watchlist insert ④공급 단건 즉시 수집 | 트렌드어·임의 검색어는 *시드가 아니라 후보 자체*. 시드로 넣으면 다음 60~90분 전체 수집을 기다려야 하고 focus 필터에 걸릴 수도 있다 |
| **D4** | 사용자 판단은 `watchlist.status`에 `'starred'`/`'excluded'` 값 추가. refreshWatchlist 보존 로직(candidate만 리셋)과 무충돌 | status는 TEXT 자유문자열이라 DDL 불필요. supplyTargets/matchTargets의 IN 절 확장만 필요 |
| **D5** | 단건 매칭은 새 엔드포인트 `POST /api/keyword-match-run {keyword}` — collectMatchStage를 1건 타깃으로 재사용 | 기존 `/api/product-match`는 dome_no 기반 *재대조*로 의미가 다르다. 스테이지 로직 중복 금지 |
| **D6** | review_count·total 등 새 지표의 부재·추출 실패는 0이 아니라 **NULL**로 저장하고 점수에서 제외 | "실패를 0건으로 치환 금지" 원칙. 0리뷰(신규상품)와 "모름"은 다른 정보 |
| **D7** | 경쟁 강도(comp_score)는 새 테이블 없이 `signal_daily(kind='competition')`로 기록 | signal_daily가 변화 신호의 범용 장치. kind 하나 추가로 끝난다 |
| **D8** | LLM 분류 상한 60을 settings.json `llmClassifyLimit`(기본 60)으로만 노출 | 동작 변경 없이 조절 가능하게. 값 재검토는 별도 과제 |
| **D9** | 직접 검색 온디맨드 분석의 창은 **모달이 아니라 심사 화면(`/sourcing/[keyword]`) 진입**으로 충족한다. 검색 결과에서 "분석 보기"가 곧 그 화면으로의 원클릭 진입이고, 진입하면 MarketRefresh(시장가)+A2(도매꾹 quick)가 자동 조회된다 | 팝업 요구의 본질은 "즉시 분석을 봐야 한다"는 것. 심사 화면이 이미 온디맨드 조회 체계를 갖추므로 모달을 새로 만들면 같은 로직이 두 군데 생긴다(이원화). 모달은 product register 금지("Modal as first thought")이기도 하다 |
| **D10** | 주제(topic)=seed 그룹핑. LLM 군집화 아님. "핫한 주제"=최신 스냅샷에서 seed별 {후보 수, 검색량 합, opp 평균} 순위 | seed_universe가 쿠팝 공식 카테고리 트리라 사람이 이해하는 주제 구조로 이미 존재. 새 인프라 0 |
| **D11** | 드릴다운 원칙(progressive disclosure): 한 화면 한 질문. 주제 목록 → 키워드 목록 → 심사, 3단 링크 | 대표님 요구사항 그 자체("한번에 다 하는게 아니라"). 각 단이 다음 단의 맥락(breadcrumb)을 유지 |
| **D12** | 등록 상품수는 네이버쇼핑 검색 응답의 total 필드를 파싱해 `keyword_market_stats`(또는 market_price 메타 컬럼)에 스냅샷 저장. BrightData/SerpApi/다나와 중 제공하는 경로에서만 수집, 실패는 NULL | 경쟁 규모의 유일한 공신력 있는 출처. 시장가 수집과 같은 호출에 얹히므로 추가 외부호출 0 |
| **D13** | 입찰가(CPC): 네이버 검색광고 estimate API 검증을 **선행조사 과제**로 분리. 확인 전까지 화면은 경쟁도+클릭률로 대체 표시하고, 마진의 광고비는 DEFAULT_AD_RATE(10%) [통설] 유지 | keywordstool 응답엔 CPC 필드가 없다(lib/naver.ts:10-20). 지어넣지 않는 margin.ts 규약("미확인은 추정하지 않는다") 준수 |
| **D14** | 광고비 반영 마진을 기본 표시로: SupplyPanel·Pipeline 카드·키워드 상세 결론블록이 `calcAdvanced`의 withAd·withAdRate·minRoas·tier를 함께 보여준다. calcMargin(SSOT) 위의 확장 — 산식 재구현 금지 | lib/margin.ts:118-119의 "이원화 금지" 규약. 이미 검증된 계산기를 UI에 연결만 한다 |
| **D15** | 도매매: v1은 `/api`·크롤러 없이 **조사 과제**(로그인 요구·약관·robots·데이터 품질)를 수행하고 결과를 이 문서 후속판에 반영. 인터페이스는 SourcePlatform에 'domea' 확장점만 미리 열어둔다 | incoming_crawlers에 domea.py가 없다. 무단 크롤링 리스크를 검증 없이 코드로 박지 않는다 |

## Proposed Design

### Track A — 흐름 연결

**A1. 링크 정비**

`SourcingRow.tsx`와 `KeywordRow.tsx`의 키워드명 `<span>`을 `<Link href={`/sourcing/${encodeURIComponent(row.keyword)}`}>` 로 교체. 행 클릭(펼침)과의 충돌은 링크에서 `e.stopPropagation()`.

**A2. 도매꾹 quick 자동조회 (`SupplyAutoQuick`)**

`MarketRefresh.tsx:45-83` 패턴 복제:

```
props: { keyword, suppliedToday }   // 서버가 supply_daily 오늘 스냅샷으로 판정
if (!suppliedToday) POST /api/supply { keyword }
완료 → router.refresh()
```

3상태 배지(idle 미표시 / running / done·failed). full 버튼은 MultiSourceSourcing에 그대로(D2).

**A3. 단건 매칭 실행**

키워드 상세 ProductMatchTable 위 "상품단위 대조 실행":

```
POST /api/keyword-match-run { keyword }
→ collectMatchForKeyword(db, keyword, today) — matchTargets 대신 [{keyword}] 1건
→ { ok, done, failed, rowsWritten } → router.refresh()
```

30~90초 소요임을 버튼 옆에 명시.

**A4. WorkerPanel 예상 완료 시간**

폴링(phase,total,done)에서 `경과/done×(total-done)` ETA 계산, 샘플 3개 미만이면 "계산 중".

### Track B — 키워드 루프 (온디맨드 분석 포함)

**B0. 직접 검색 온디맨드 분석 (P9)**

keywords 페이지 검색 흐름 재설계:

```
?q= 입력 →
  ①DB 매칭 행 표시 (현행 유지)
  ②결과 0건 또는 정확 일치가 없으면 상단에 "‘{q}’ 직접 분석" 카드:
     - 서버가 keywordTool([q]) 1회 조회 (5분 메모리 캐시)
     - 성공: 월 노출수(PC+모바일)·경쟁도·광고 깊이·클릭수 카드 + "심사하러 가기" 링크(/sourcing/{q})
     - 검색량 <3000이면 "수요 낮음" 배지를 함께 — 후보화를 말리는 근거 제공
     - 실패(ok:false): reason 그대로 노출 (API 키 미설정 등) — 빈값 치환 금지
  ③카드의 "후보 추가" → B1 재사용
```

심사 화면 자체가 온디맨드 조회(MarketRefresh+A2)를 돌리므로(D9) "팝업 상세 분석"은
이 진입 경로 + 자동조회로 자연히 충족된다.

**B1. 트렌드 → 후보 추가 (`POST /api/watch-add`)**

```
{ keyword }
1) naver.keywordTool(keyword) 1회 — 실패 시 { ok:false, reason }, 진행 안 함
2) keyword_daily 스냅샷 적재 (writeRows 경로 재사용)
3) watchlist INSERT … ON CONFLICT DO UPDATE SET active=1
   · status='excluded'면 판단 우선 — active로 되돌리지 않고 { ok:true, excluded:true }
4) collectSupplyForKeyword 백그라운드 실행 (fire-and-forget)
응답: { ok, totalQc, depth, status:"candidate"|"existing"|"excluded" }
```

UI: LiveTrendPanel·BuzzPanel 항목 우측 "＋ 후보" 버튼, B0 카드에도 동일 버튼. 추가 후 배지 전환(추가됨 → 심사 링크).

**B2. 사용자 판단 (`POST /api/watch-status`)**

```
{ keyword, status: "starred"|"excluded"|"candidate" }  ← 라우트에서 3값 화이트리스트 먼저
UPDATE watchlist SET status=@status WHERE keyword=@keyword   -- gate_note/gated_at 불변(자동판정 이력 보존)
```

타깃 쿼리 변경:

```sql
-- supplyTargets (sourcingPipeline.ts:142-148)
WHERE active=1 AND status IN ('candidate','confirmed','starred')
-- matchTargets (:536-545) 'starred' 추가
-- persistSignals (:652) WHERE status='confirmed' → IN ('confirmed','starred')
-- refreshWatchlist ON CONFLICT (:134-137)
active=CASE WHEN watchlist.status IN ('candidate','starred') THEN 1 ELSE watchlist.active END
-- excluded는 IN 절에 없으므로 자동 배제 (B1 3단계에서도 가드)
```

UI: 추천 카드와 키워드 상세 헤더에 ★/⊘ 토글. excluded 복구 경로는 keywords 프리셋 "내가 숨긴 키워드".

**B3. LLM 분류 상한 설정화**

`sourcingCollector.ts:298-358` 하드코딩 60 → `readSettings().llmClassifyLimit ?? 60`.

### Track C — 진짜 마진 심사

**C1. review_count 수집**

- `ShopItem`에 `reviewCount?: number|null` (`marketSearch.ts:23`)
- `normalizeNaverProduct`가 `reviewCount/reviewTotal/ratingReviewCount` 파싱 — 없으면 null
- `addColumn(db,"market_item","review_count","INTEGER")` (패턴: sourcingSchema.ts:172)

**C2. 등록 상품수(경쟁 규모) 수집 (P12)**

- 네이버쇼핑 경로(BrightData/SerpApi) 응답 루트의 total/totalCount 필드 파싱 → `shopItems` 반환 타입에 `total?: number|null` 동봉
- 저장처: market_price 스냅샷에 컬럼 추가(`product_total INTEGER NULL`) — 시장가와 같은 호출에서 나오므로 추가 외부호출 0
- 다나와 경로는 total 미제공 → NULL(D6)

**C3. 경쟁 강도 comp_score**

persistSignals 시점 confirmed(+starred) 키워드당:

```
items      = 오늘 market_item
sources    = COUNT(DISTINCT mall_name)
priceCV    = stdev(price)/avg(price)
reviewMed  = median(review_count NOT NULL)      -- 전부 NULL이면 항목 제외
comp_score = 0~100: 40×norm(sources) + 35×(1-norm(priceCV)) + 25×log-norm(reviewMed)
             -- reviewMed NULL이면 25점을 40:35 비율 재분배 (0점 처리 금지)
note       = "출처 {n} · 가격격차 {…}% · 리뷰 중앙 {n|미상} · 등록상품 {total|미상}"
INSERT INTO signal_daily(date,keyword,'competition',comp_score,note)
```

C2의 등록 상품수가 note와 심사 화면에 함께 표시된다 — comp_score 가중치에 넣지 않는 이유:
total은 플랫폼마다 정의가 달라(네파 전체 vs 쇼핑몰 수) 점수보다 *근거 표시*가 정확하기 때문.

**C4. 광고비 반영 마진 표시 (P11)**

- SupplyPanel 위탁/사입 마진 블록, Pipeline 카드, 키워드 상세 결론블록이 `calcAdvanced` 사용:
  `무광고 마진 {margin}원({marginRate%}) · 광고 10% 가정 {withAd}원({withAdRate%}) · 최소 ROAS {minRoas}%`
- tier 배지(marginTier): 양호/광고 불가/위험 — 기존 emerald/amber/rose 문법 재사용
- 🔴 calcMargin/calcAdvanced 산식을 UI에서 다시 계산하지 않는다 — 값은 lib에서 받아 표시만 (D14)

**C5. 판매가 시나리오 ("얼마에 팔아야 경쟁력?")**

키워드 상세 결론블록 아래 가격 사다리 뷰:

```
손익분기 {breakEvenPrice}
  └─ 여기까지만 벌면 0원
시장 최저가대 {segment.low} ~ 중앙 {median}
  ├─ 중앙가 판매 시: 무광고 마진 X% / 광고포함 Y%
  ├─ 중앙가 −10% (공격적): … / …
  └─ 중앙가 +10% (프리미엄): … / …
각 행 = calcAdvanced(sellPrice=그 가격) 1회씩 — 새 계산 로직 0
```

세그먼트 값은 기존 market_segment(sourcingPipeline.ts:255-276) 재사용.

### Track D — 주제 중심 탐색

**D1. 화면 구조 (progressive disclosure, D11)**

새 라우트 `/sourcing/topics` (탭명 "주제 탐색", SourcingTabs에 추가):

```
[1단] 주제 목록
  - 상단: 내 취급 카테고리 칩(FocusPicker 데이터 재사용) + "전체/관심만" 토글
  - 본문: 핫한 주제 TOP N 카드 — seed별 {후보 수, 검색량 합, opp 평균, 최근 추세}
    순위 기준: 최신 스냅샷 seed GROUP BY, 후보 수≥3인 주제만
[2단] /sourcing/topics/{seed} — 세부 키워드 전개
  - breadcrumb: 주제 탐색 › {seed}
  - 키워드 테이블(SourcingRow 확장): 키워드 · 월 노출수(스파크라인+현재값) · opp등급 ·
    경쟁도 · 광고깊이 · gap · 검색량 변화(전월 대비 %) · ★/⊘
  - 스파크라인: keyword_daily snapshot_date 시계열, 스냅샷 ≥2개부터 표시(1개면 "—")
  - 키워드 클릭(A1 링크) → [3단] 심사 화면
[3단] /sourcing/[keyword] — 기존 심사 화면 (MarketRefresh+A2+C4/C5 강화)
```

**D2. 취급 카테고리 정리**

- FocusPicker(≤30 포함 방식)를 유지하되 topics 1단 상단에서 바로 접근 가능하게
- legal_gates.json BLOCK 규칙 키워드는 주제/키워드 목록에서 자동 배지(“취급 불가”) + 후보화 차단(watch-add에서도 gate 검사) — 기존 합법성 게이트(db.ts gateSummary)와 동일 데이터 소스

**D3. 데이터 소스 (신규 인프라 0)**

| 표시 항목 | 출처 | 비고 |
|---|---|---|
| 주제 순위 | watchlist JOIN seed GROUP BY (최신 스냅샷) | db.ts에 집계 쿼리 1개 추가 |
| 월 노출수 | keyword_daily.total_qc | 기존 |
| 경쟁도·광고깊이 | keyword_daily.comp_idx/pl_avg_depth | 기존 |
| 검색량 변화 | keyword_daily 스냅샷 diff | trends/page.tsx가 이미 계산하는 로직을 함수화해 재사용 |
| 스파크라인 | 신설 인라인 SVG 컴포넌트(외부 차트 라이브러리 없음) | 의존성 추가 금지 |

**D4. 도매매 조사 과제 (P14, D15)**

산출물: 이 문서 후속판에 반영할 조사 메모 — ①로그인/회원권 필요 여부 ②약관·robots.txt 크롤링 허용 범위
③검색 URL 구조와 안정성 ④가격·배송비·MOQ 데이터 품질. 조사 결과 OK면 후속 설계에서
`SourcePlatform='domea'` + `incoming_crawlers/domea.py` 신설을 설계한다. 코드는 이 문서 범위 밖.

### Track E — 규모 셀러 관점 (월매출 10억 기준 보강)

> 원칙: 새 계산 로직을 만들지 않고 margin.ts의 검증된 함수(workingCapital·minPriceForTargetMargin·
> minRoas)를 소싱 판단에 연결한다. 10억 셀러의 병목은 "뭘 팔까"보다 **현금흐름·광고 여력·
> 포트폴리오 집중**이다.

**E1. 운전자본 경고 (심사 화면)**

키워드 상세 결론블록에 `workingCapital()` 결과를 얹는다:

```
운전자본 추정: 월매출 M × 원가율 c × 정산지연 30일 ≈ {amount}원
— 이 키워드 하나로 매출 N억을 만들면 매입 선결제로 {amount}원이 묶인다 [정산주기 실측 전 통설]
```

입력 M은 사용자가 시나리오로 고른다(목표매출 settings.monthlyTarget 재사용). basis 문구를 그대로 노출 — lib 규약 준수.

**E2. 목표 기여도 (추천 카드 + 심사 화면)**

`minPriceForTargetMargin()`으로 목표 마진율 역산가를 보여주고, 카드에 한 줄:

```
목표 {monthlyTarget}원 중 이 키워드 최대 기여치 ≈ 마진 {margin}원 × 예상건수 — 상위 후보일수록 크게
```

v1은 "목표 대비 포지션" 배지(기여 상위/중간/저기여)까지만 — 예상건수 지어넣기 금지(D6 동일 원칙).
기여 상위 = starred+confirmed 중 순이익 내림차순 상위 20%.

**E3. starred 포트폴리오 뷰 (topics 탭 안)**

starred 목록을 주제별로 묶어 보여주고, **한 주제 집중도 ≥60%면 경고 배지**(리스크 분산 신호):

```
내 확정(starred) 8개 — 생활용품 5 · 주방용품 2 · 반려동물용품 1
⚠︎ 생활용품 집중도 63% — 공급사·수수료 정책 변동에 취약
```

집중도 계산은 topicStats(db) 재사용, 새 테이블 없음.

**E4. 광고 여력 필터 프리셋**

keywords/topics 목록 프리셋에 "광고 가능(마진 ≥30%)" 추가 — marginTier 'good' 조건과 동일 값(0.3)을
프리셋이 하드코딩하지 않고 lib 상수를 import해 쓴다.
> **실행 메모(v1)**: Pipeline 카드 데이터에는 광고 반영 마진(`adv`)이 이미 계산돼 화면에 표시된다.
> 목록 *필터*는 서버 컴포넌트 안의 상태가 필요해 v1.1 후행 — 클라 필터 래퍼와 함께 추가할 것.

## API/Interface Changes

| 엔드포인트 | 메서드 | 요청 | 응답 | 비고 |
|---|---|---|---|---|
| `/api/watch-add` | POST | `{keyword}` | `{ok, totalQc?, depth?, status:"candidate"\|"existing"\|"excluded", reason?}` | B1. 실패는 ok:false+reason |
| `/api/watch-status` | POST | `{keyword, status}` | `{ok}` | B2. 3값 화이트리스트 |
| `/api/keyword-match-run` | POST | `{keyword}` | `{ok, done, failed, rowsWritten, reason?}` | A3 |
| `/api/keyword-preview` | GET `?q=` | — | `{ok, found:boolean, row?: KeywordRow, reason?}` | B0. keywordTool 5분 캐시. found=false여도 reason을 말한다 |
| `/api/supply` | POST | 기존 유지 | 기존 유지 | A2 재호출분 |

신규 lib 함수:

```ts
// lib/sourcingPipeline.ts
export async function collectMatchForKeyword(
  db: DatabaseSync, keyword: string, snapshotDate: string,
  deps?: SourcingPipelineDeps, emit?: Emit,
): Promise<StageResult>

export async function collectSupplyForKeyword(
  db: DatabaseSync, keyword: string, snapshotDate: string,
  deps?: SourcingPipelineDeps, emit?: Emit,
): Promise<StageResult>
```

```ts
// lib/topicStats.ts (신설)
export interface TopicStat {
  seed: string; candidates: number; totalQc: number;
  avgOpp: number | null; trendPct: number | null;
}
export function topicStats(db: DatabaseSync, snapshotDate: string): TopicStat[]
// watchlist×keyword_daily 최신 스냅샷 seed 집계 — topics 1단의 SSOT
```

## Data Model Changes

```sql
-- 1) market_item: 리뷰 수 (NULL = 미수집)
ALTER TABLE market_item ADD COLUMN review_count INTEGER;

-- 2) market_price: 등록 상품수 (네이버쇼핑 total, NULL = 미제공)
ALTER TABLE market_price ADD COLUMN product_total INTEGER;

-- 3) watchlist.status: 'starred'|'excluded' 값 추가만 — TEXT라 DDL 없음, idx_watch_status 재사용
-- 4) signal_daily: kind='competition' 행 — DDL 없음
-- 5) settings.json: llmClassifyLimit?: number (기본 60)
```

마이그레이션은 `ensureSourcingSchema`의 addColumn 패턴(`lib/sourcingSchema.ts:172`). 기존 행은 NULL, 재수집 시 채움.

## Alternatives Considered

| 대안 | 좋은 점 | 기각 사유 |
|---|---|---|
| 트렌드/검색 키워드를 settings.sourcingSeeds append | 구현 1줄 | 다음 전체 수집(60~90분)까지 대기 + focus 필터에 걸리면 무시됨. 트렌드는 시효가 짧다 (→D3) |
| starred를 별도 컬럼/테이블로 | 자동/사용자 판정 물리 분리 | status는 이미 상태 기계. gate_note가 근거 기록. 조인 3곳 추가 대비 이득 없음 (→D4) |
| 온디맨드 분석을 모달 팝업으로 | "팝업으로 자세히"라는 요구 표면 충족 | 심사 로직(자동조회·마진·합법성 게이트)이 이원화되고, product register의 modal-first 금지. 심사 화면 원클릭 진입+자동조회가 같은 목적을 더 적은 코드로 (→D9) |
| 주제 클러스터링을 LLM 임베딩 군집으로 | seed에 없는 신규 주제 발견 가능 | 비용·지연·재현성 문제. 쿠팝 공식 트리가 이미 소비자 언어의 주제 구조. 신규 주제 발굴은 트렌드 흡수(B1) 담당 (→D10) |
| MATCH_KEYWORD_LIMIT 40→200 | 코드 1줄 | BrightData 월 5,000 크레딧 상한(marketSearch.ts:396-445)을 전체 수집이 삼킴. 단건 실행이 예산 친화적 (→D5) |
| comp_score를 별도 테이블로 | 스키마 명시적 | signal_daily가 범용 장치. trends 비교 로직 재사용 (→D7) |
| 등록 상품수를 comp_score 가중치에 포함 | 점수 하나로 요약 | 플랫폼별 total 정의 불일치(전체 네파 건수 vs 쇼핑몰 수). 근거 표시로만 쓰는 게 정확 (→C2/C3) |
| 광고비 마진을 소싱용 새 계산기로 | 자유로운 커스텀 | margin.ts "이원화 금지" 규약 위반. calcAdvanced가 이미 withAd·minRoas·tier 제공 (→D14) |
| 도매매 v1 즉시 크롤러 개발 | 매입처 폭 즉시 확대 | 로그인·약관 검증 전 코드화는 무단크롤링 리스크. 조사→후속 설계 순서 (→D15) |
| 리뷰수 자동 필터링(1만+ 제외 등) | 후보 풀 즉시 축소 | 리뷰 많음=검증된 수요이기도 해 단서핑 위험. 프리셋으로 사용자 선택 (→Non-Goals) |
| 폴링 SSE 교체 | 실시간성 | 2.5초 폴링으로 충분, Electron 단일 사용자 환경 (→Non-Goals) |

## Open Questions (선행조사 과제)

| # | 질문 | 결과 | 후속 |
|---|---|---|---|
| Q1 | 네이버 검색광고 estimate API가 CPC(평균입찰가)를 주는가? | **✅ 해결(2026-08-25 실측)** — `POST /estimate/average-position-bid/keyword` body `{device,items:[{key,position}]}` 가 순위별 평균 입찰가를 돌려준다(텀블러: 1위 12,870원 · 3위 8,800원). `POST /estimate/performance/keyword` 도 입찰가별 예상 노출·클릭·비용 제공. 🔴 서명은 쿼리 없는 경로만 대상. 공식 스펙: naver/searchad-apidoc java-sample `rest/Estimate.java` | `lib/naver.ts averagePositionBid()` 구현 완료 — 프리뷰 카드·심사 화면 수요 패널에 표시. 마진의 광고비(통설 10%)를 실입찰가 기반으로 바꾸는 것은 별도 설계(CPC×클릭수/매출 모델 필요) |
| Q2 | 도매매 접근성·약관 | **✅ 해결(2026-08-25)** — 도매매는 domeggook OpenAPI의 market 파라미터로 접근된다(`market=dome`=사입, `market=supply`=위탁). 같은 `DOMEGGOOK_API_KEY` 로 두 마켓 모두 조회 확인(텀블러: supply 27,382건 · dome 31,435건). 크롤러 불필요 | 신설 크롤러 계획(D15) 철회. 위탁·사입 마진은 SupplyPanel이 이미 계산 중. multi-source 비교표에 dome 행 추가만 남음 |
| Q3 | BrightData/SerpApi 네이버쇼핑 응답의 total 필드 실재 값 검증 | SerpApi 경로는 `search_information.total_results`·`shopping_total` 파싱을 구현했으나 **실제 응답에서 값이 오는지는 표본 재검사 대기** — 안 오면 product_total은 NULL로 남는다(D6 원칙 유지) | 다음 실제 시장가 수집 스냅샷에서 product_total 채움 여부 확인 |

## Security & Privacy

- 신규 엔드포인트 4종 모두 로컬호스트 Electron 앱 내부 Route Handler. 외부 노출 없음.
- `/api/watch-add`, `/api/keyword-preview`는 외부 API(naver keywordstool)를 호출 — 기존 throttle(1.2s)과 collect_error 기록 규약 준수. 실패를 성공으로 위장하지 않는다(ok:false+reason).
- `/api/watch-status`는 status 3값 화이트리스트 검증 후 파라미터 바인딩.
- 사용자 판단(starred/excluded)은 data/sourcing.db에만 저장, 외부 전송 없음.
- 도매매 조사(Q2)에서 로그인 세션·쿠키를 다루게 될 경우, 자격증명은 .env(기존 env.ts 경유)로만 — 코드·설정파일에 박지 않는다.
