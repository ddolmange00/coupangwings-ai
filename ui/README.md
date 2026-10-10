# ui/ — 화면 전면 개편 초안 (Svelte 5 + TypeScript SPA)

> **상태: 승인 2026-09-24 — 화면 명세의 정본** · 작성 2026-09-23 · 역할 슬롯 `uiux-production / design-lead`
> 대표님: "권장안대로 진행해 알바도 폰으로도 쓸거야" — C절 권장안 전부 채택, C-14 = **폰 사용 → 390px 폭이 1급 화면**.
> 이 파일이 화면 명세의 정본이다(화면을 고치면 명세를 같이 고친다). 수정은 lead 만 한다.
> **2026-09-24 목업 확정(E절)**: 흰 바탕 + 강조 역할 8가지, 알바 대신 **동업자(친구)** 가 공개 https 주소로 가입 요청 → 대표님 승인 → 설정·작업 기록만 뺀 모든 작업. E절이 B·S0·S14 의 해당 부분보다 우선한다.

## 목적

- 대표님 말씀 인용: "UI는 전체적으로 개편시키자 지금 너무 AI티나거든? UIUX스킬 활용해서 개편시켜놔. 렉 최대한 줄여"
- 함께 반영할 말씀: "화면통일 매우 중요" · "필요한 정보만 쏙쏙" · 등록 상품은 "어떻게 등록되었는지 알 수 있어야 하고 앱에서 바로 수정도 가능"
- 해석(진짜 목표 1줄): **대표님과 알바가 매일 저녁 같은 링크로 들어와, 한 화면에서 한 가지 결정만 빠르게 내리고(키워드 → SKU → 초안 → 등록 → 운영), 기다림 없이 다음 행으로 넘어가게 한다.**

## 목차

- [0. 조사 범위와 근거](#0-조사-범위와-근거)
- [A. 화면 명세](#a-화면-명세)
  - [A-1 현재 24개 라우트 판정표](#a-1-현재-24개-라우트-판정표)
  - [A-2 새 정보 구조와 내비게이션](#a-2-새-정보-구조와-내비게이션)
  - [A-3 소싱 8단계 ↔ 화면 대응](#a-3-소싱-8단계--화면-대응)
  - [A-4 화면 통일 규칙](#a-4-화면-통일-규칙)
  - [A-5 화면별 명세 S0~S14](#a-5-화면별-명세-s0s14)
  - [A-6 기능 소유표 (겹침 검사 결과)](#a-6-기능-소유표-겹침-검사-결과)
  - [A-7 Rust API 목록](#a-7-rust-api-목록)
- [B. 디자인 방향](#b-디자인-방향)
- [C. 대표님 결정 항목](#c-대표님-결정-항목)
- [D. 승인 뒤 순서](#d-승인-뒤-순서)
- [E. 2026-09-24 목업 확정 — 강조 역할 · 동업자 접근](#e-2026-09-24-목업-확정--강조-역할--동업자-접근)

---

## 0. 조사 범위와 근거

| 항목 | 내용 |
| --- | --- |
| 읽은 코드 | `app/layout.tsx` · `Sidebar.tsx` · `NavLink.tsx` · `WorkerName.tsx` · `globals.css` · `Panels.tsx` · `TodayCards.tsx` · `GoalPanel.tsx` · `GoalEditor.tsx` · `RefreshControls.tsx` · `CacheStamp.tsx` · `Icons.tsx` · `BrandMark.tsx`, 라우트 24개 페이지와 그 컴포넌트 전부, `app/api/**/route.ts` **49개**(메서드·import 전수), `lib/nav.ts`, 데이터 출처 확인용 `lib/*` 함수 정의 줄 |
| 스킬 절차 | `impeccable` context.mjs → PRODUCT.md·DESIGN.md, `reference/product.md`, `encyclopedia.md` → `anti-ai.md` · `catalog.md` · `specimens.md` · `brief-grammar.md`, `layout.md § Box gate`, `catalog.mjs latest/search` 실행 |
| 실측 (2026-09-23, 서버 :3000, 읽기 GET 1회씩) | HTML `/` 58,166B·16.6초 · `/sourcing` 114,842B·3.4초 · `/sourcing/keywords` 49,019B·1.07초 · `/products` 38,476B·0.64초. `/sourcing/keywords` JS 10청크 **gzip 합계 207,917B**(가장 큰 청크 비압축 229,156B → gzip 71,628B), CSS 73,032B(비압축 요청). 표본 1회라 편차 미확인 |
| 실측 부작용 | `/` GET 은 서버 렌더에서 쿠팡·네이버·시장가 **읽기 호출**을 일으킨다(page.tsx:26-73, 메모리 캐시만 채움, DB 쓰기 없음 — lib/coupangCache.ts:40-44). 그 뒤로는 반복하지 않았다 |
| 하지 않은 것 | **브라우저 실렌더·스크린샷 미실시.** 모든 화면 셸의 `AutoRefresh`(RefreshControls.tsx:47)가 `GET /api/refresh` 를 폴링하는데, 이 GET 이 `recoverInterruptedSourcingRuns()` 로 DB 를 고친다(app/api/refresh/route.ts:96-98 → lib/sourcingCollector.ts:755-763). 읽기 전용 원칙을 지키려고 curl 만 썼다 |
| 부재 확인 | `lib/nav.ts:2` 가 가리키는 `docs/IA.md` 는 없다(docs/ 에는 `coupangwingsplan.html` 하나). `rust/server/src/main.rs` 는 `fn main() {}` 한 줄 — Rust API 는 전부 이 문서의 **제안**이다 |

---

# A. 화면 명세

## A-1 현재 24개 라우트 판정표

판정어: **유지**(같은 질문을 계속 맡음) · **통합**(다른 화면의 한 부분으로) · **분해**(기능을 여러 화면으로 나눔) · **삭제**(대체되거나 유입 없음).

| # | 현재 라우트 | 지금 하는 일 | 판정 | 새 위치 | 근거 |
| --- | --- | --- | --- | --- | --- |
| 1 | `/` | 목표 패널·오늘 카드 6개·수집 통계 3카드·연결 진단·빈 것 목록 | 분해 | S1 오늘 · S13 · S14 · S6 | 한 화면에 질문 5개(page.tsx:127-221). 건수는 S1, 연결 진단 S14, 수집 통계 S6, AI 전략 S13 |
| 2 | `/cs` | 미답변 문의·반품 | 통합 | S11 주문·문의(탭) | 주문과 같은 "오늘 손으로 처리할 큐" |
| 3 | `/growth` | 로드맵·꿀팁·메모·상담 | 통합 | S13 파트너 | 상담이 3곳(growth/Consult.tsx, partner/page.tsx, GoalEditor.tsx:118) |
| 4 | `/ops` | 판매 원장(추이·묶음 표) | 통합 | S12 성과 › 판매 기록 | 대표님 요구 "운영 데이터 누적 차트"의 정본 |
| 5 | `/orders` | 결제완료 승인·송장 | 통합 | S11 주문·문의(탭) | — |
| 6 | `/partner` | AI 상담 | 통합 | S13 파트너 | — |
| 7 | `/products` | 내 쿠팡 상품·노출제한·경보·옵션 관리 | 유지 + 상세 신설 | S9 내 상품 · S10 상품 상세 | 등록 이력·바로 수정이 들어갈 자리가 없음(products/page.tsx 에 등록 경로 표시 없음) |
| 8 | `/products/new` | 초안 목록 + 등록 폼 | 분해 | S7 검수 큐 · S8 검수·등록 | 초안 목록이 `/sourcing/drafts` 와 2벌(RegistrationDraftQueue.tsx) |
| 9 | `/profit` | 30일 매출·수수료·상품별 실마진·지급 예정 | 통합 | S12 성과 › 정산 | 상품별 실마진(profit/page.tsx:59-83)이 `/ops` 상품 묶음과 같은 산식 → `/ops` 쪽만 남김 |
| 10 | `/settings` | 연결 키·기준값·시드 | 유지 | S14 설정 (+연결 진단) | 시드·분류 한도는 S6 로 이동 |
| 11 | `/tax` | 분기 부가세 집계 | 통합 | S12 성과 › 부가세 | — |
| 12 | `/sourcing` | 작업 현황·추천 키워드·확정 포트폴리오·SKU 손익 카드·수집 이력 | 분해 | S2 탐색(추천) · S4 후보 SKU · S6 · 셸 상태 띠 | 5개 질문이 한 화면(sourcing/page.tsx:28-43) |
| 13 | `/sourcing/[keyword]` | 구형 키워드 심사(신호·광고 시뮬·다중 소스·가격 급·수요·공급·상품 대조·매입처·같은 계열) | 통합 | S3 키워드 상세 | 키워드 상세가 드로어(KeywordWorkbench.tsx:277)와 2벌 — "화면통일" 위반의 핵심 |
| 14 | `/sourcing/categories` | 수집 시장 켜기 + 대분류 리포트 | 분해 | S2 좌측 범위 트리 · S6 수집 시장 | — |
| 15 | `/sourcing/category/[cat]` | 대분류 키워드 표(+드로어) | 통합 | S2 `scope=cat` | 표·드로어는 이미 공용, 라우트만 따로 |
| 16 | `/sourcing/criteria` | 소싱 조건·시험·자동 추출 | 통합 | S6 소싱 기준(조건) · S3(키워드 단위 상세 확인) | 자동 추출 결과는 저장되지 않음(lib/extractionRun.ts:8-9) |
| 17 | `/sourcing/drafts` | 승인 대기 초안·매일 소싱 실행·최근 기록 | 분해 | S7 검수 큐 · S6 자동 실행 · S14 작업 기록 | 알바의 주 업무라 최상위로 올림 |
| 18 | `/sourcing/item/[market]/[no]` | 도매 상품 상세(대조·마진·해외 대안) | 통합 | S5 SKU 상세 | SKU 화면 5벌 중 하나 |
| 19 | `/sourcing/keywords` | 키워드 검색(목록/분야/검색 3모드)+드로어 | 통합 | S2 `scope=search` | 네이버 데이터랩 분야(KeywordWorkbench.tsx:360-434)는 쿠팡 큐레이션 트리와 **다른 카테고리 체계** → 삭제(C-12) |
| 20 | `/sourcing/product/[platform]/[id]` | 시장 상품 → 공급 찾기 / 해외 신규 분석 | 통합 | S5 SKU 상세 · S3 SKU 후보(EXACT) | ProductAnalysisDrawer 와 같은 내용이 라우트로 한 벌 더 |
| 21 | `/sourcing/special` | 특수상품 안내(정적) | 통합 | S6 › 특수상품 안내(접힘) | 참고 문서 |
| 22 | `/sourcing/topics` | `/sourcing/keywords` 로 리다이렉트만 | 삭제 | 구 URL 리다이렉트 표로 | topics/page.tsx:7-9 |
| 23 | `/sourcing/topics/[seed]` | 주제별 키워드 표(스파크라인) | 삭제 | S2 `scope=cat` | **유입 링크 0**(전수 grep). 다른 열·다른 판정어 표 → 화면통일 위반 |
| 24 | `/sourcing/trends` | `/sourcing` 로 리다이렉트만 | 삭제 | 구 URL 리다이렉트 표로 | trends/page.tsx:7-9 |

**함께 지우는 부품·API (소비자 없음 확인)**

| 대상 | 확인 |
| --- | --- |
| `app/sourcing/SourcingRow.tsx`, `app/sourcing/AddCandidateButton.tsx` | import 하는 파일 0(전수 grep, lib/productResolve.ts:28 주석 언급만) |
| `POST /api/keyword-bids`, `GET /api/keyword-preview`, `GET /api/datalab-rank`, `POST /api/product-interpret`, `GET /api/costs` | app·electron·scripts 어디서도 호출 없음(flow/codex 설계 문서 언급만) |
| `POST /api/watch-add` | 유일한 호출자 AddCandidateButton.tsx:39 가 고아 |
| `GET /api/datalab-categories` | 분야 모드 삭제 시 소비자 없음(C-12 승인 조건) |
| AdSimulator(`app/sourcing/[keyword]/AdSimulator.tsx`) · "광고 집행 시 마진"(ItemPanel.tsx:339-376 ← app/api/item/route.ts:129-142) | "광고 입찰가는 광고비가 아니라 좋은 후보라는 증거" 원칙과 충돌 — 주문당 광고비·광고 차감 마진을 계산함(C-8) |

**구 URL → 새 URL (SPA 라우터가 처리)**

| 구 | 새 |
| --- | --- |
| `/sourcing/keywords?q=X` · `/sourcing/[keyword]` · `/sourcing/topics/[seed]` | `/sourcing?scope=search&q=X` · `/sourcing/k/:keyword` · `/sourcing?scope=cat&top=…` |
| `/sourcing/category/[cat]?cat2=` | `/sourcing?scope=cat&top=cat&mid=cat2` |
| `/sourcing/item/[market]/[no]` · `/sourcing/product/[platform]/[id]?keyword=` | `/sourcing/sku/:market/:no` · `/sourcing/sku/:platform/:id?keyword=` |
| `/sourcing/categories` · `/sourcing/criteria` · `/sourcing/special` | `/sourcing/setup#markets` · `#criteria` · `#special` |
| `/sourcing/drafts?status=` · `/products/new?draftId=` · `/products/new?no=` | `/review?status=` · `/review/:draftId` · `/review/new?no=` |
| `/orders` · `/cs` · `/profit` · `/ops` · `/tax` · `/growth` | `/orders?tab=approve` · `/orders?tab=inquiry` · `/results?tab=settlement` · `/results?tab=sales` · `/results?tab=tax` · `/partner` |

## A-2 새 정보 구조와 내비게이션

> 2026-10-10 개편(대표님 "이 방식들로 자유롭게 운영 가능하게 · PC·모바일 다르게"): 매입 방식 3가지(국내 위탁 · 해외 구매대행 · 해외 사입)를
> 운영하는 자리를 넣고, 메뉴를 **하는 일 순서의 묶음**으로 나눴다. 정본은 `src/lib/shell/nav.ts`(NAV_GROUPS · NAV_ITEMS · DOCK_ITEMS).

최상위 **9개**(오늘 + 묶음 4개 안 6 + 보조 2). 소싱 하위 탭 3개, 승인 대기는 알바의 주 업무라 최상위 "검수·등록".

```
DDOL X 윙스                               [상단 바] 화면 이름 · 기준 시각 · 상태 띠 · OO 님 (이름 바꾸기)
├─ 오늘          /                         S1  지금 처리할 일 + 방식별 운영(국내 위탁 · 해외 구매대행 · 해외 사입)
── 찾기
├─ 소싱          /sourcing                 S2  탐색(추천·★확정·카테고리·검색)
│   ├─ 키워드     /sourcing/k/:keyword      S3
│   ├─ 후보 SKU   /sourcing/skus            S4
│   ├─ SKU        /sourcing/sku/:origin/:no S5
│   └─ 기준       /sourcing/setup           S6  수집 시장·조건·자동 실행·이력·특수상품
── 올리기
├─ 검수·등록      /review                   S7  초안 큐
│   └─ 초안       /review/:draftId · /review/new   S8  검수 → 등록
── 팔기
├─ 내 상품        /products?mode=…          S9  방식 탭(전체 · 국내 위탁 · 해외 구매대행 · 해외 사입 · 방식 모름)
│   └─ 상품       /products/:sellerProductId S10 등록 이력 · 바로 수정
├─ 주문·발주      /orders?mode=…&tab=…      S11 방식 탭 · 승인·송장·문의·반품 · 해외 구매 할 일(mode=overseas_proxy)
├─ 사입 재고      /stock                    해외 사입 재고·입고·다시 주문
── 보기
├─ 성과          /results?tab=…            S12 판매 기록·정산·부가세
── (보조) ─────
├─ 파트너         /partner                  S13 상담·로드맵·메모
└─ 설정          /settings                 S14 연결·키·기준값·목표·작업 기록 (주인만)
```

- **넓은 화면(≥768px)**: 좌 내비 208px(접으면 56px 레일). 묶음 이름(찾기 · 올리기 · 팔기 · 보기)은 펼친 내비에서만 보조 글씨(12px · 600 · ink-3)로,
  대문자·자간 장식 없이. 접으면 묶음 사이 괘선만. 오늘·보조 묶음은 이름 없이 괘선.
- **좁은 화면(<768px)**: 주 내비는 **아래 탭 막대**(홈 · 주문 · 검수 · 상품 · 더보기, 칸 높이 56px + safe-area-inset-bottom).
  [더보기] → 아래에서 올라오는 시트: 탭 막대에 없는 메뉴(소싱 · 사입 재고 · 성과 · 파트너 · 설정, 묶음 이름 그대로) + 이름 바꾸기.
  상단 바의 [메뉴]는 없앴다 — 단, 판정 단추를 화면 아래에 붙이는 작업 화면(`/review/:draftId`, nav.ts `hidesDock`)은 탭 막대를 숨기고
  상단 바 [메뉴]가 전체 메뉴 시트를 연다. 본문 아래 여백 = `--dock-h`(Shell 이 정한다, 탭 막대 없으면 0).
- **방식 = 판매자 상품코드·등록 장부**(`src/lib/api/contract/operations.ts` modeOfVendorSku · modeOfListing). 등록 장부에 없는 상품은 "방식 모름" — 국내로 간주하지 않는다.
- 홈의 방식 칸이 가리키는 곳: 국내 위탁 → `/orders?mode=domestic` · 해외 구매대행 → `/orders?mode=overseas_proxy`(해외 구매 할 일) · 해외 사입 → `/stock`.
- 라우트 수 24 → 16. 소싱 3탭은 상단 분절 컨트롤.
- 사이드바 구역 제목의 작은 대문자 라벨(Sidebar.tsx:127)과 주기 글자(:130), "프로토타입" 배지(:162-166)는 없앤다(묶음 이름은 위 규칙의 한글 보조 글씨).

## A-3 소싱 8단계 ↔ 화면 대응

대표님 파이프라인: 카테고리/주제 → 키워드 데이터 → 키워드 판정(마진 없음) → 통과 → SKU 후보 → 2경로(EXACT / 신규등록) → 점수·마진 → 최종(자동 S급 / 사람 검토 / 탈락·관찰).

| 단계 | 화면 | 보이는 것 | 코드상 근거 |
| --- | --- | --- | --- |
| 1 카테고리/주제 | S2 좌측 범위 트리 | 켜진 큐레이션 시장의 상위›중위, 키워드 수·통과 수 | CURATED_MARKETS lib/sourcingSeeds.ts:185 · categoryReport lib/db.ts:856 |
| 2 키워드 데이터 | S2 표 · S3 판정 근거 | 월 검색·클릭단가 3위·공급 후보·12개월 추이 | KeywordEvidence lib/keywordResolve.ts:26-45 |
| 3 키워드 판정 | S2 판정 열 · S3 성분 표 | 한 줄 결론(팔 만함·후보 미탐색·미달 등) + 사유, 목록 안 순위, **찾은 상품 수**(남음·미달·확인 전). **키워드 줄에 매입가·판매가·남는 돈 없음** — 키워드 안 상품마다 다르므로 줄을 펼친 "찾은 상품" 목록에서 상품별로만(대표님 2026-10-10, /api/v2/sourcing/keyword-economics items). 키워드를 열면 목록은 순위·키워드만 남고 상세가 나머지 폭을 쓴다(≥1024px). 좌측은 켜진 시장 한 줄씩, 시장 안 세부 분류는 표 위 칩 | recommendKeywords lib/sourcingRun.ts:783 · KeywordTable.tsx:5-11 |
| 4 통과 | S2 기본 필터 | 판정=통과가 기본, 확인 대기는 접힘 | KeywordRecommendations.tsx:258-281 |
| 5 SKU 후보 | S3 SKU 후보 표 | 매입처·매입가·판매 근거 | resolveProducts lib/productResolve.ts:740 |
| 6 2경로 | S3 표의 "경로" 열 · S5 배지 | EXACT = quadrant `confirmed` · 신규등록 = `band`·`overseas` · `unknown` = 관찰 | Quadrant lib/productResolve.ts:52-60 |
| 7 점수·마진 | S3 행 · S4 · S5 결론 줄 | 개당 마진·마진율, 최소마진 위탁 10% / 사입 15% / 해외 15% 대비 | minMarginRateFor lib/sourcingPolicy.ts:47 · PRODUCT_MARGIN_POLICY :31-41 |
| 8 최종 | S3·S4 판정 열 → S7 큐 | S급 / 검토 / 관찰 / 탈락 → 초안은 검수 큐로 | product_draft 상태 lib/productDraft.ts:35-45 · 등록은 사람 승인만(drafts/page.tsx:121-123) — "자동 S급" 뜻은 C-2 |

광고 입찰가(클릭단가 1위·3위)는 **2·3단계의 증거 열**로만 쓴다. 어느 화면에서도 상품 손익에서 빼지 않는다(Pipeline.tsx:234-235 주석과 같은 규칙).

## A-4 화면 통일 규칙

대표님 요구: 키워드를 직접 검색했을 때의 결과 화면이 카테고리를 타고 들어간 추천 화면과 **동일**해야 한다.

1. **표 1개**: 키워드가 나오는 모든 목록은 S2 의 공용 키워드 표 하나다. 행 모양 변환은 지금 세 곳(KeywordRecommendations.tsx:34-46 · KeywordWorkbench.tsx:95-110 · CategoryKeywords.tsx:96-124)에서 따로 하므로, **서버(v2 API) 한 곳**으로 옮긴다.
2. **상세 1개**: 키워드를 누르면 어디서 왔든 `/sourcing/k/:keyword`(S3)다. 지금 진입 7곳 — 추천·검색·카테고리 드로어, Pipeline.tsx:410·434, TodayCards.tsx:249, topics/[seed]/page.tsx:108, item/[market]/[no]/page.tsx:43 — 이 두 벌(드로어 vs 구형 페이지)로 갈라져 있다.
3. **SKU 1개**: 상품을 누르면 `/sourcing/sku/:origin/:no`(S5)다. 지금 5벌(item 페이지 · ProductAnalysisWorkspace · OverseasDiscoveryWorkspace · ProductAnalysisDrawer · SupplyPanel 행 카드).
4. **판정어 3개**: 키워드 = 통과 · 확인 대기 · 제외. SKU = S급 · 검토 · 관찰 · 탈락. 다른 말(예: "키워드 숨김" [keyword]/page.tsx:196, "추천가도 허용")은 화면에 쓰지 않는다.
5. **필터 공통**: 판정·월 검색·공급·근거 필터가 추천에만 있다(KeywordRecommendations.tsx:54-72) → 모든 범위에 같은 필터.
6. **드로어 중첩 없음**: 키워드 드로어(z-60, KeywordWorkbench.tsx:300) 위에 상품 드로어(z-70, ProductAnalysisDrawer.tsx:78)를 겹치지 않고 URL 전환으로 바꾼다. 넓은 화면(≥1440px)에서는 목록을 왼쪽에 유지한 채 오른쪽 칸에 상세를 연다(범위·필터는 URL 쿼리로 복원).

## A-5 화면별 명세 S0~S14

표기: `[읽]` 읽기 · `[쓰]` 쓰기(서버 상태·파일·외부 계정 변경). 데이터 출처는 **현재 코드 file:line → 새 API**(A-7 번호).

### S0 셸·이름 게이트 (모든 화면)

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S0 · 셸(사이드바·상단 바·상태 띠) + 이름 게이트(이름 쿠키 없을 때 모든 URL 대신) |
| 이 화면의 질문 | 지금 누가 쓰고 있고, 무엇이 진행 중인가? |
| 들어가는 기능 | [읽] 최근 들어온 사람(최대 5) 한 번에 고르기 · [쓰] 새 이름 입력(접속 기록) · [읽] 상단 "OO 님" · [쓰] 이름 바꾸기 · [읽] 상태 띠 1줄: 키워드 수집(단계·N/M·실패 수) / 매일 소싱 / 판매 적재 진행, 직전 실패 사유 · [읽] 내비게이션 9항목(A-2 묶음 · 좁은 화면은 아래 탭 막대) · [읽] 화면마다 기준 시각(as-of) |
| 안 들어가는 기능 | 수집 시작 버튼 → S2 · 수집 단계별 이력 → S6 · 작업 기록 전체 → S14 |
| 데이터 출처 | 최근 사람: recentWorkers lib/worker.ts:122 (layout.tsx:18-21) → #2 · 이름 저장: app/api/session/route.ts:19 → #3 · 현재 이름: workerNameFromCookie lib/worker.ts:46 (layout.tsx:37) → #1 · 진행 상태: app/api/refresh/route.ts:96, app/api/sourcing-run/route.ts:37, dailySourcingState lib/dailySourcing.ts:264 → #4(첫 값) + #5(SSE 이벤트) |
| 겹침 검사 | 진행 표시가 3곳에서 각자 폴링: AutoRefresh 배너(RefreshControls.tsx:47-126, 15초), WorkerPanel(WorkerPanel.tsx:48-99, 수집 중 2.5초·평소 30초), RunControls(drafts/RunControls.tsx, 5초) → **상태 띠 1곳 + SSE 1개**. 이름 표시·바꾸기는 WorkerBadge(WorkerName.tsx:268) 한 곳 유지 |
| 빈 상태·오류 | 최근 사람 0 → 이름 칸만(자동 포커스) · 최근 목록 조회 실패 → 서버 사유 그대로(WorkerName.tsx:252-256 계승) · 상태 조회 실패 → 띠에 "상태 확인 실패 — 사유" 1줄(화면 막지 않음) · SSE 끊김 → "실시간 연결 끊김 · 다시 연결 중" |
| 완료 조건 | ① 이름 없이 접속하면 게이트 외 데이터 요청 0건 ② 이름 선택 뒤 상단에 "OO 님" ③ 수집 중 어느 화면에서든 띠 1줄, 주기 폴링 요청 0건 ④ 모든 화면 머리에 기준 시각 |

이름 게이트는 최근 재설계(커밋 42e8943)된 구조 — 최근 사람 목록 + 새 이름 — 를 **그대로 두고** 토큰·서체만 바꾼다. 게이트 카드 1장은 상자 조건표(B-6)를 통과하는 유일한 "독립 객체" 표면이다.

### S1 오늘 `/`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S1 · 오늘 · `/` |
| 이 화면의 질문 | 지금 사람이 처리해야 할 일이 몇 건이고, 어디서 처리하나? |
| 들어가는 기능 | [읽] 처리 대기 목록 — **한 패널 안 8행**: 검수 대기 초안 · 결제완료 주문(승인 대기) · 송장 입력 대기 · 미답변 문의 · 반품 처리 대기 · 노출제한 상품 · 공급사 경보 미해소 · 손익분기 미달 상품. 행마다 건수 · 가장 오래된 건의 경과 · 이동 · 실패 사유 · [읽] 이번 달 목표 1줄(목표 · 최근 30일 매출 · 남은 거리 · 남은 일수 · 출처) · [읽] 소싱 1줄(마지막 수집 시각 · 통과 키워드 수 · 최소마진 이상 SKU 수) · [쓰] 이 화면 새로고침(쿠팡 캐시 무효화) |
| 안 들어가는 기능 | 목표 금액 수정 → S14 · AI 전략 피드백 → S13 · 연결 진단·키 상태·"아직 비어 있는 것" → S14 · 수집 통계 카드(추적 키워드·수집 일수·시드) → S6 · 성장 단계 → S13 · **오늘 주목 키워드 → 삭제**(S2 추천이 대체, notableKeywords lib/db.ts:1324) |
| 데이터 출처 | 초안 건수: 인라인 SQL drafts/page.tsx:100-103 · 주문: fetchOrders lib/coupangOps.ts:108 (TodayCards.tsx:61-66) · 문의: fetchInquiries :166 (TodayCards.tsx:67) · 반품: fetchReturns :138 (:68) · 노출제한: fetchViolations :289 (:57-59) · 경보: watchAlerts lib/db.ts:1633 · 손익분기 미달: checkFloor lib/priceFloor.ts:25 (products/page.tsx:64-72) · 목표·매출: readSettings lib/settings.ts:104 + fetchRevenue lib/coupangOps.ts:321 (GoalPanel.tsx:20-38) · 소싱 줄: dbStatus lib/db.ts:234 + 추천 totals(app/api/keywords/resolve/route.ts:79-86) + matchSummary lib/db.ts:1273 → **모두 #7 한 번** · 새로고침: app/api/coupang-refresh/route.ts:16 → #6 |
| 겹침 검사 | 건수가 두 번: 오늘 카드 6개(TodayCards.tsx:108)와 각 화면 숫자 카드(products/page.tsx:172, cs/page.tsx:38, orders/page.tsx:118) → **건수는 S1, 각 화면은 탭·필터 라벨의 건수만**. 목표 패널과 수익·정산이 같은 fetchRevenue(30) → S1 은 1줄, 세부는 S12 |
| 빈 상태·오류 | 전부 0 → 행은 남기고 0 을 흐린 숫자로(지우지 않음) + "처리할 일이 없습니다 · 마지막 확인 HH:MM" · 행별 실패 → 그 행에 사유, 429 면 "쿠팡 요청 한도 — 잠시 뒤 새로고침"(TodayCards.tsx:298-302 계승) · 업체코드 미설정 → 쿠팡 행들 대신 "쿠팡 업체코드 미설정 → 설정" 1줄 |
| 완료 조건 | ① 첫 진입 요청 1회(#7) ② 8행 모두 건수 또는 사유(빈칸 0) ③ 행을 누르면 해당 화면·탭·필터로 이동 ④ 목표 줄에 "쿠팡 정산 API · 최근 30일" 출처 |

**2026-10-10 추가(S1)**: 맨 위 **방식별 운영** 한 패널(국내 위탁 · 해외 구매대행 · 해외 사입 세 칸 — 할 일 수 · 경고 · 올린 상품 · 30일 주문·매출, 이름 → 그 방식의 일하는 곳, 출처 `GET /api/v2/operations/summary`).
처리 대기 목록은 **지금 할 일**로 이름을 바꾸고 방식 할 일 5행(구매대행 출고 기한 임박 · 해외 구매 처리 · 도매 발주 · 사입 출고 대기 · 사입 재고 부족)을 더해 급한 순서로 정렬, 0건 행은 아래에 낮게·흐리게(지우지 않음).
국내 위탁 경고(품절·가격 인상)는 "공급사 경보 미해소"와 같은 감시 기록이라 행을 따로 두지 않는다. 요약은 #7 다음에 1회(쿠팡 동시 호출 429 회피) — 실패하면 방식 칸 "모름" + 사유 한 줄.
좁은 화면: 처리할 일만 카드(맨 위 = 가장 급한 일, 틴트) → 0건은 이름만 한 줄 → 방식 3칸(칸 전체가 링크) → 목표 · 소싱.

### S2 소싱 탐색 `/sourcing`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S2 · 소싱 탐색 · `/sourcing?scope=recommend·starred·cat·search&top=&mid=&q=&verdict=&minQc=&minSupply=&minCoverage=` |
| 이 화면의 질문 | 어떤 키워드가 판정을 통과했고, 다음에 어느 키워드를 열어 볼까? |
| 들어가는 기능 | [읽] 좌측 범위 목록: 오늘 추천 · ★ 확정 · 켜진 큐레이션 시장의 상위›중위 트리(키워드 수·통과 수) · [쓰] 검색창: 아무 키워드나(수집 안 됐으면 그 자리에서 조회·적재) — 결과도 **같은 표** · [읽] 공용 키워드 표 8열: 키워드 · 상위›중위(출처 툴팁) · 월 검색 · 클릭단가 3위(수익성 증거) · 공급 후보 · 근거 % · 점수·등급 · 판정·사유 · [읽] 공통 필터(판정 · 월 검색 ≥ · 공급 ≥ · 근거 ≥) · [읽] 표 아래 "제외 N건" 접힘(법무·범위·비상품) · [읽] ★ 확정의 한 주제 쏠림 경고 1줄 · [쓰] 최신 수집 시작 · [읽] 행 선택 → S3 |
| 안 들어가는 기능 | 매입가·판매가·마진 → S3 SKU 후보·S5 · 수집 시장 켜기 → S6 · 수집 이력 → S6 · 시장가 엑셀 → S6 · **네이버 데이터랩 분야 탐색·스냅샷 전체 목록 모드 → 삭제**(C-12) |
| 데이터 출처 | 트리: app/api/sourcing-categories/route.ts:16 (CURATED_MARKETS lib/sourcingSeeds.ts:185) + readSettings().sourcingFocus + categoryReport lib/db.ts:856 → #9 · 추천: app/api/keywords/resolve/route.ts:66-122 (recommendKeywords lib/sourcingRun.ts:783) → #10 `scope=recommend` · 카테고리: categoryKeywords lib/db.ts:1108 + keywordScores :1060 → #10 `scope=cat` · ★: starredPortfolio lib/db.ts:503 + portfolioVerdict lib/topicStats.ts:42 → #10 `scope=starred` · 검색: resolveKeywords lib/keywordResolve.ts:531 mode search (route.ts:130-136) → #11(조회·적재) 후 #10 `scope=search` · 클릭단가: KeywordEvidence.bid3 lib/keywordResolve.ts:35 · 행 모양: KeywordTableRow app/sourcing/KeywordTable.tsx:12-30 · 수집: app/api/refresh/route.ts:79 → #8 |
| 겹침 검사 | 키워드 목록이 5벌: 추천(KeywordRecommendations) · 검색(KeywordWorkbench) · 카테고리(CategoryKeywords) · 주제(topics/[seed], 다른 표) · "상품 대조가 필요한 키워드"(Pipeline.tsx:421-449) → **표 1개**, 마지막 것은 필터 "SKU 미대조"로. 카테고리 체계 2개(쿠팡 큐레이션 vs 네이버 데이터랩 cid) → 큐레이션 1개 |
| 빈 상태·오류 | 스냅샷 없음(route 409) → "아직 수집 전입니다 · [최신 수집]" · 채점 전 → 서버 사유 그대로(route.ts:74-78) · **필터 0건** → "조건에 맞는 키워드 0 · [조건 지우기]"(첫 사용과 구분) · 분류 대기 N → 사유 계승(KeywordRecommendations.tsx:250-257) · 검색 외부 실패 → 사유 + 저장분 있으면 저장분 · 트리 실패 → 좌측에만 사유, 추천·검색은 동작 |
| 완료 조건 | ① 추천·★·카테고리·검색 네 범위가 같은 열·같은 판정어 ② 범위·필터·선택이 URL 에 남아 뒤로가기로 복원 ③ 범위 전환 요청 1회, 추천 범위 외부 호출 0 ④ 400행에서 스크롤 끊김 없음(가상화, B-9) |

### S3 키워드 상세 `/sourcing/k/:keyword`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S3 · 키워드 상세 · `/sourcing/k/:keyword` (넓은 화면: 직전 S2 목록을 왼쪽에 유지) |
| 이 화면의 질문 | 이 키워드는 팔 만한가(판정·근거), 그렇다면 어떤 SKU 로 들어가나? |
| 들어가는 기능 | [읽] 머리: 키워드 · 상위›중위(출처: 쿠팡 판정/수집 계보) · 판정+사유 · 수집 시각 · [쓰] ★ 확정 / 숨기기 · [읽] **판정 근거 표**(성분 · 원값 · 산식 · 출처 · 점수 · 가중: 수요 · 클릭단가(수익성 증거) · 광고 깊이 · 경쟁 · 공급 · 추이) + 근거 비율 + 미확인 항목 · [읽] 12개월 추이 선("추정치" 라벨) · [읽] 법무 판정(걸린 규칙 · 근거 · 조치; 없으면 "규칙표 해당 없음 — 블랙리스트 방식" 1줄) · [읽] **SKU 후보 표**: 경로(EXACT/신규등록) · 상품 · 매입처(위탁/사입/해외) · 매입가 · 판매 근거 · 개당 마진·마진율 · 최소마진 대비 · 판정(S급/검토/관찰/탈락) · 초안·등록 상태 · [읽] 소스별 조회 상태(성공 N건 / 실패 사유) · [쓰] 조회 깊이: 빠른(네이버+도매꾹, 수 초) / 전체 소스(1~3분) / 상세 확인(건당 약 50초, 저장된 조건) · [쓰] 상품단위 대조(30~90초) · [읽] "다른 상품으로 판정" N건 접힘 · 행 → S5 |
| 안 들어가는 기능 | 광고비 시뮬레이션 → **삭제**(C-8) · 시장 가격 급·5분위 → S5 신규등록 판매 근거 · 추가 통계 원문 JSON(MultiSourceSourcing.tsx:268-273) → 삭제 · 같은 계열 키워드 칩 → "같은 중위 보기" 링크 1개(S2) · 급별 수익(SupplyPanel.tsx:189-219, 키워드 단위 돈 계산) → 삭제 · 조건 편집 → S6 |
| 데이터 출처 | 판정·성분·evidence·추이: resolveKeywords lib/keywordResolve.ts:531 (KeywordCandidate :75, evidence :26-45) · 이력·watch·seed: keywordDetail lib/db.ts:667 · 소속: keywordCategory lib/db.ts:1557 · 법무: judge lib/legalGate.ts:75 ([keyword]/page.tsx:140-142) · 입찰가: averagePositionBid lib/naver.ts:81 (:144-162) → **#12 한 번** · ★/숨김: app/api/watch-status/route.ts:27 → #13 · SKU 후보: resolveProducts lib/productResolve.ts:740 (app/api/products/resolve/route.ts:16) + productMatches lib/db.ts:1215 + 초안 상태 → #14 · 조회: app/api/multi-source/route.ts:207 · market-refresh :58 · supply-refresh :50 · products/extract :116·:132 → #15 · 대조: app/api/keyword-match-run/route.ts:46 → #16 |
| 겹침 검사 | 키워드 상세 2벌(드로어 KeywordWorkbench.tsx:277 vs /sourcing/[keyword]) → 1벌. 공급 후보 3벌(SupplySummary · SupplyPanel · MultiSourceSourcing "국내 공급 후보") → SKU 후보 표 1벌. 상품단위 비교표(ProductMatchTable [keyword]/page.tsx:561) → 같은 표의 EXACT 행. 키워드 단위 "자동 추출 실행"(CriteriaWorkbench.tsx:224-232) → 여기 "상세 확인" 깊이 |
| 빈 상태·오류 | 수집된 적 없는 키워드 → 즉시 조회, 실패하면 사유 + [다시 조회](지금의 404 [keyword]/page.tsx:117 대체) · SKU 미조회 → "아직 상품을 조회하지 않았습니다 · [빠른 조회]" · 조회했는데 0건 → 소스별 사유 목록 · 일부 소스 실패 → 성공분 + 실패 소스 줄 · 제외 판정 → 사유를 머리에 두되 조회 버튼은 유지(판정 오류 가능) |
| 완료 조건 | ① 검색·추천·카테고리 어느 길로 와도 같은 URL·같은 화면 ② 키워드 머리·근거 표에 매입가·마진 숫자 0개(SKU 행에만) ③ 입찰가는 "수익성 증거"로만, 광고비 차감 0 ④ 화면 진입만으로 쓰기 요청 0(조회는 버튼 — C-4) |

### S4 후보 SKU `/sourcing/skus`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S4 · 후보 SKU · `/sourcing/skus?lane=pass·below·unpriced&sort=unit·rate` |
| 이 화면의 질문 | 지금 최소마진을 넘는 SKU 는 무엇이고, 개당 얼마 남나? |
| 들어가는 기능 | [읽] SKU 표: 상품 · 발견 키워드 · 경로 · 매입처 · 매입가 · 판매가(근거) · 개당 마진 · 마진율 · 판매 방식별 최소마진 대비 · 경쟁 · ★ · 초안 상태 · [읽] 레인 탭: 최소마진 이상 / 미달 / 판매가 미확인 · [읽] 요약 1줄(대조 SKU 수 · 레인별 수 · 회차) · [읽] 제외 요약(카테고리 밖 N · 인증 필요 N) · 정렬: 개당 순이익(기본) · 마진율 · 행 → S5 |
| 안 들어가는 기능 | 키워드 판정 → S2·S3 · 초안 승인 → S7·S8 · 판정 기준 설명·수집 이력 → S6 |
| 데이터 출처 | latestMatchedProducts lib/db.ts:1240 · confirmedSupply :515 · activeSeedTree :1950 · keywordLegalBlock lib/sourcingSeeds.ts:466 · calcMargin lib/margin.ts:59 · minMarginRateFor lib/sourcingPolicy.ts:47 · latestCompetition lib/db.ts:356 · matchSummary :1273 (조합 로직 Pipeline.tsx:41-137) + listDrafts lib/productDraft.ts:348 → #17 |
| 겹침 검사 | SKU 카드 격자(Pipeline.tsx:209-419)와 미달 목록(:451-485) → 표 1개 + 레인 탭. 오늘의 "상품매칭 현황"(TodayCards.tsx:184-223) → S1 1줄 + 여기. 자동 추출 결과(CriteriaWorkbench.tsx:511-649)는 저장되지 않아(lib/extractionRun.ts:8-9) 여기 올 수 없음 → C-3 |
| 빈 상태·오류 | 대조 SKU 0 → "동일상품으로 확인된 SKU 가 아직 없습니다 · 키워드 상세에서 [상품단위 대조]" · 이상 0 → 미달 탭 건수 안내(Pipeline.tsx:200-207 문구 계승) · 공급 조회 실패 → 사유 그대로(:185-194) |
| 완료 조건 | ① 카드 0개, 표 1개 ② 마진은 SKU 행에만, 행마다 판매 방식별 최소마진 명시 ③ 초안 있는 SKU 는 S8 링크, 초안 내용을 여기서 다시 그리지 않음 |

S4 레인과 8단계 최종 판정(S급/검토/관찰/탈락)의 대응은 현재 저장 데이터로 **가정**만 가능하다: 최소마진 이상+EXACT → S급, 최소마진 이상+신규등록 → 검토, 판매가 미확인·표본 부족 → 관찰, 미달·법무 차단 → 탈락. 확정은 C-2.

### S5 SKU 상세 `/sourcing/sku/:origin/:no`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S5 · SKU 상세 · `/sourcing/sku/:origin/:no` (origin = supply·dome·1688·temu·aliexpress…, `?keyword=` 문맥) |
| 이 화면의 질문 | 이 상품을 이 값에 사서 이 값에 팔면 남는가, 등록해도 되는가? |
| 들어가는 기능 | [읽] 머리: 대표 이미지 · 상품명 · 경로 배지(EXACT/신규등록) · 매입처·상품번호 · 발견 키워드 · 마지막 확인 · [읽] **결론 줄**: 판매 근거가 · 매입가 · 손익분기 · 개당 마진·마진율 · 최소마진 판정 · 판매가 근거 수준(같은 상품/시세 밴드/표본/하한) · [읽] 매입 방식 비교 표: 위탁(도매매) / 사입(도매꾹: MOQ·초기금·계단가) / 해외(현지가·환산·관세 반영 원가·배송 미표기 표시) · [읽] 판매 근거: EXACT = 동일상품 짝(시장 상품명·가격·유사도·이미지 판정·판정 사유) / 신규 = 국내 시장 분포(하위·25%·중앙·75%·상위·표본·판매흔적) + 가격격차 경고 · [읽] 등록 가능 점검: 법무·KC·모델명(GTIN)·이미지 사용권·재고·옵션 수·난이도 · [쓰] 시장가 대조 / 다시 대조 · [쓰] 해외 교차 확인 · [쓰] **등록 준비** → S8(`/review/new`), 법무 차단이면 비활성+사유, 인증·연령 조건이면 확인 체크 · [읽] 원문 링크 |
| 안 들어가는 기능 | "광고 집행 시 마진" → **삭제**(C-8) · 키워드 판정 → S3 · 상세페이지 편집 → S8 |
| 데이터 출처 | 도매 상품: app/api/item/route.ts:22 (supplyDetail lib/domeggook.ts:268 · calcMargin · judge · difficulty) · 저장 대조: productByNo lib/db.ts:1701 · 위탁/사입 비교: app/api/supply/route.ts:119 · 동일도: app/api/supply-match/route.ts:18 (interpretSupplyMatches lib/supplyMatchInterpretation.ts:97) · 해외 신규: app/api/source-product/route.ts:7 (sourceProductSnapshot lib/multiSourceCache.ts:101) + multi-source mode market (OverseasDiscoveryWorkspace.tsx:35-39) + assessOverseasOpportunity lib/overseasOpportunity.ts:56 → #18 · 대조: app/api/product-match/route.ts:43 → #19 · 해외: app/api/global-sourcing/route.ts:45 (searchGlobal lib/exa.ts:253) + multi-source full → #20 |
| 겹침 검사 | SKU 화면 5벌 → 1벌(경로 배지로 구분). "이 상품 등록" 입구 5곳(ItemPanel.tsx:581 · SupplyPanel.tsx:274-279 · ProductAnalysisWorkspace.tsx:396·483 · Pipeline 카드) → 여기 1곳 |
| 빈 상태·오류 | 상품번호 조회 실패 → 사유 + 저장분 있으면 저장분 · 대조 전 → 손익분기만 + [시장가 대조] · 동일상품 없음 → "시장가 검색에 동일 상품 없음"(회색, ItemPanel.tsx:107-112) + 신규등록 판정 안내 · 해외 배송비 미표기 → "조건부 계산" 라벨, 등록 준비 비활성 · 스냅샷 만료 → "검색 결과에서 다시 선택"(product/[platform]/[id]/page.tsx:23-35) |
| 완료 조건 | ① EXACT·신규 둘 다 같은 레이아웃 ② 마진 옆에 판매가 근거 수준이 항상 ③ 광고비 항목 0 ④ 등록 입구 1개 |

### S6 소싱 기준 `/sourcing/setup`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S6 · 소싱 기준 · `/sourcing/setup#markets·criteria·automation·history·special` |
| 이 화면의 질문 | 자동 소싱이 어느 시장에서, 어떤 잣대로, 언제 돌았고, 어떻게 됐나? |
| 들어가는 기능 | [쓰] 수집 시장 16개 켜기/끄기(상위>중위>하위 트리 · 제외/보정 사유) · [쓰] 사용자 추가 시드 · 한 번에 분류할 키워드 수 · [쓰] 소싱 조건(자동/검색 프로필: 최소마진 위탁·사입 · 매입가 범위 · 근거 수준 · 최소 등급 · MOQ · 매입 경로) 저장·기본값 · [읽] 조건 시험(키워드 1개 → 통과 N/전체, 막는 조건, "풀면 +N") · [쓰] 매일 소싱 지금 실행 · [쓰] 승인대기 폴더와 맞추기 · [읽] 마지막 실행 결과·상품별 한 줄 · [읽] 수집 이력(단계·날짜·성공/전체·실패·적재) · 선별 제외 사유 · 수집 규모(키워드 수·일수·시드) · [읽] 특수상품 안내(정적, 접힘) · [읽] 시장가 엑셀 내려받기 |
| 안 들어가는 기능 | 최신 수집 시작 → S2 · 키워드 표 → S2 · 초안 검수 → S7 · 연결 키 → S14 |
| 데이터 출처 | 트리: app/api/sourcing-categories/route.ts:16 → #9 · 켜기·시드·한도: app/api/settings/route.ts:22 (FocusPicker.tsx:73-77, settings/page.tsx:247·257) → #59 · 조건: app/api/criteria/route.ts:22·33 (AUTO_CRITERIA lib/criteria.ts:75 · SEARCH_CRITERIA :92 · applyCriteria :274) → #21 · 시험: app/api/products/resolve/route.ts:16 + 인라인 SQL criteria/page.tsx:14-34 → #22 · 매일 소싱: app/api/sourcing-run/route.ts:10·37 + dailySourcingState lib/dailySourcing.ts:264 + runDetails :302 + 인라인 SQL drafts/page.tsx:104-108 → #24·#25 · 폴더: app/api/drafts/sync/route.ts:11 (syncApprovalFolder lib/approvalQueue.ts:277 · approvalDir :26) → #26 · 이력: collectRuns lib/db.ts:765 · gateSummary :586 · dbStatus :234 → #24 · 엑셀: app/api/price-compare/export/route.ts:56 → #27 |
| 겹침 검사 | "자동 S급"을 만드는 길이 2개: 조건 화면의 자동 추출(결과 저장 안 됨) vs 매일 소싱(초안 저장) → C-3. 수집 이력이 Pipeline 접힘(:547-585) · WorkerPanel · AutoRefresh 로 흩어짐 → 이력은 여기, 진행은 셸 |
| 빈 상태·오류 | 트리 실패 → 라벨 칩으로 켜고 끄기 유지(FocusPicker.tsx:145-152 계승) · 켜진 시장 0 → 경고 1줄 · 시험 키워드 없음 → criteria/page.tsx:44-48 문구 · 실행 기록 없음 → "아직 자동 실행 기록이 없습니다" · 실행 중 → 셸과 같은 진행 값 |
| 완료 조건 | ① 자동 실행은 **저장된** 조건만 쓴다(저장 전 실행 시 안내) ② 시장 켜기 저장 뒤 "다음 수집 범위" 문구 즉시 반영 ③ 수집 이력이 이 화면 한 곳 |

### S7 검수 큐 `/review`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S7 · 검수·등록 큐 · `/review?status=ai_reviewed·approved·draft·dropped·listed&q=` |
| 이 화면의 질문 | 사람이 볼 차례인 상세페이지 초안은 무엇이고, 누가 처리했나? |
| 들어가는 기능 | [읽] 상태 탭 5개(사람이 볼 차례 · 승인됨 · 검수 전 · 접음 · 등록됨, 건수) · [읽] 초안 표: 대표 사진(48px) · 상품명 · 키워드 · 매입처 · 매입→권장 판매가 · 마진 · 가격 근거 수준 · AI 재검증 차단/경고 수 · 마지막 처리자·시각 · [읽] 검색(상품명·키워드·상품번호) · [읽] 마지막 자동 실행 1줄(→S6) · 행 → S8 |
| 안 들어가는 기능 | 승인·반려·다시 읽기·등록 → S8 · 매일 소싱 실행·폴더 동기화 → S6 · 작업 기록 전체 → S14 |
| 데이터 출처 | listDrafts lib/productDraft.ts:348 + 상태 집계(drafts/page.tsx:100-103) + lastAccessByTarget lib/worker.ts:157 → #28 (기존 `GET /api/drafts` app/api/drafts/route.ts:12 는 orca/control 이 읽는 표면 — 호환 유지) · 사진: app/api/img/route.ts:65 → #36 |
| 겹침 검사 | 초안 목록 2벌: `/sourcing/drafts` 카드(DraftRow) vs `/products/new` 목록(RegistrationDraftQueue) → 1벌. 최근 기록(drafts/page.tsx:188-205) → S14 |
| 빈 상태·오류 | 볼 차례 0 → "검수할 초안이 없습니다 · 마지막 자동 실행 HH:MM · 초안 N건" · 검색 0 → [검색 지우기] · 조회 실패 → 사유 · 사진 없음 → "사진 없음" 칸 |
| 완료 조건 | ① 초안 목록 UI 1벌 ② 행마다 처리자·시각 ③ 200행 초과 시 가상화 |

### S8 검수·등록 `/review/:draftId` · `/review/new`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S8 · 검수·등록 · `/review/:draftId` (초안 없이 직접: `/review/new?no=&market=&keyword=&price=`) |
| 이 화면의 질문 | 이 상세페이지를 이대로 쿠팡에 올려도 되는가? 되면 무엇을 채워 올리나? |
| 들어가는 기능 | [읽] 상세페이지 미리보기(전송 HTML 과 같은 함수) · [읽] 근거: 매입 원문 · 같은 상품/시세 밴드 · 판매처 수 · 쿠팡 최저 · 별점 · [읽] AI 재검증: 차단 줄·경고 줄을 상태어로(이모지 대신) · [쓰] 승인 / 반려(사유 입력 인라인) / 다시 열기 · [쓰] 사진·사양 다시 읽기(수 분) · [쓰] 편집: 요약 · 강조 문구 · 사양 · 이미지 선택(저장 API 는 C-5) · [읽·쓰] 등록 정보(승인 뒤 활성): 카테고리 코드(추천값) · 필수 구매옵션 · 고시 그룹 · 인증 유형/번호 · 원산지 · 판매가 · [읽] 등록 게이트 체크(모델명 · 판매가 · 고시 · 카테고리 변경 재수집 · 필수옵션 · 인증 표기 · 원산지 · 재고 · 이미지 사용권 · 유사상품 확인) · [쓰] 쿠팡 등록(임시저장 / 승인요청까지) · [읽] 결과(상품ID · 장부 경고) → S10 · 이전/다음 초안(J/K) |
| 안 들어가는 기능 | 초안 목록·필터 → S7 · 등록 뒤 가격·옵션 변경 → S10 · SKU 경제성 재계산 → S5 |
| 데이터 출처 | readDraft lib/productDraft.ts:342 → #29 · 판정: app/api/drafts/review/route.ts:17 → #30 · 다시 읽기: app/api/drafts/rebuild/route.ts:18 → #31 · 편집 저장: **없음** → #32 신설(C-5) · 등록 재료: app/api/products/prepare/route.ts:51 → #33 · 미리보기: buildDetailHtml lib/detailPage.ts:72 (ProductRegistrar.tsx:290-305) → #34(C-6) · 등록: app/api/products/create/route.ts:89 → #35 · 이미지: #36 |
| 겹침 검사 | 판정 버튼(DraftRow.tsx:199-249)과 등록 폼(ProductRegistrar)이 다른 화면 → 한 화면 2단계. 등록 입구 5곳 → S5·S7 두 곳에서만 들어옴 |
| 빈 상태·오류 | 초안 id 오류 → "초안을 찾지 못했습니다 · 목록으로" · 재료 수집 실패 → 사유 + [다시] · 게이트 미충족 → 등록 버튼 비활성 + 미충족 항목을 버튼 옆에 · 등록 실패 → 쿠팡 사유 원문 + 요청 본문 보기 · 등록 성공·장부 실패 → 경고 유지(ProductRegistrar.tsx:367-372 계승) |
| 완료 조건 | ① 검수부터 등록까지 한 URL ② 미리보기 = 전송 HTML ③ 승인 전 등록 불가(create 라우트의 fail-closed 유지) ④ 처리 뒤 다음 초안으로 이동 |

### S9 내 상품 `/products`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S9 · 내 상품 · `/products?filter=blocked·alert·belowFloor·all&q=` |
| 이 화면의 질문 | 쿠팡에 올린 상품 중 지금 손봐야 할 것은 무엇인가? |
| 들어가는 기능 | [읽] 상품 표: 상품ID · 상품명 · 상태 · 노출제한 유형 · 공급사 경보 · 손익분기 판정 · 원가 등록 여부 · **등록 경로(이 앱/외부)·등록자** · 등록일 · [읽] 필터 칩: 노출제한 · 공급사 경보 · 손익분기 미달 · 전체(각 건수) · [읽] 조회 상한(50건) 도달 경고 · [쓰] 공급사 재고 지금 확인 · [쓰] 새로고침 · 행 → S10 |
| 안 들어가는 기능 | 옵션 가격·재고·판매 상태 수정 → S10 · 새 상품 등록 → S5·S7·S8 · 판매 실적 → S12 |
| 데이터 출처 | fetchProducts lib/coupangOps.ts:195 · fetchViolations :289 · watchAlerts lib/db.ts:1633 · checkFloor lib/priceFloor.ts:25 · readListings lib/listings.ts:30 · readCosts lib/costs.ts:28 · readApprovalLog lib/approvalsLog.ts:45(등록자) → #37 · 재고 확인: app/api/watch-refresh/route.ts:20 → #41 · 새로고침 → #6 |
| 겹침 검사 | 노출제한 상품이 유형별 카드(products/page.tsx:197-226)와 전체 표(:228-258)에 두 번 → 표 1개 + 열·필터. 숫자 카드 4개(:172-183) → 필터 칩 건수 |
| 빈 상태·오류 | 상품 0 → "등록된 상품이 없습니다 · 검수·등록으로" · 업체코드 미설정 → 설정 안내 · 조회 실패 → 사유(429 안내) · 목록 응답에 판매가 없음 → 손익분기 "판정 불가 — 목록 응답에 판매가 없음"(products/page.tsx:164-169 사실 계승) |
| 완료 조건 | ① 같은 상품이 화면에 한 번만 ② 경보·노출제한·하한 미달이 열로 보이고 필터로 좁혀짐 ③ 앱으로 등록한 상품은 등록 경로·등록자 표시 |

**2026-10-10 추가(S9)**: 방식 탭(`?mode=all·domestic·overseas_proxy·overseas_stock·unknown`, 탭 건수 = 모든 상품 기준, "방식 모름"은 1건 이상일 때만) — 필터 칩 건수는 고른 방식 안에서.
행마다 `mode`(#37 응답 — 등록 장부 listings.json 의 sourcingMode, 장부에 없으면 null). "전체" 탭에서만 방식 열. 좁은 화면은 표 대신 상품 카드(상태 · 방식 · 이름 2줄 · ID·등록 · 손볼 것 꼬리표).

**2026-10-11 추가(S9 — 판매 중 상품 관리)**: 상태 열 → **등록 상태 칩**(임시저장 · 승인 대기 · 승인완료 · 반려 · 노출제한 · 삭제됨 · 상태 모름 — `chip`, 노출제한은 목록의 노출제한 위반으로).
**가격 점검 열**(저장된 마지막 점검 #41a 의 제안: 올림·최소마진 미달 / 내림·같은 상품이 더 쌈 / 올림·시세보다 쌈 / 유지 / 모름 · 점검 전). 반려면 상품명 아래 반려 사유 2줄.
필터 칩에 **가격 점검 필요 · 반려** 추가(`?filter=priceCheck·rejected` — 오늘 화면 두 줄의 도착지). [쓰] **상태·가격 점검**(#41b `?fresh=1`, 쿠팡 읽기만) — 점검이 6시간 넘게 묵었거나 점검 전 상품이 있으면 앱을 켠 뒤 처음 열 때 한 번 캐시로 자동 점검.
원가 열은 뺐다(가격 점검 열이 "모름 — 원가 없음"·외부 등록은 "원가 없음"으로 말한다 — 상품명 열 폭 확보).

### S10 상품 상세 `/products/:sellerProductId`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S10 · 상품 상세 · `/products/:sellerProductId` |
| 이 화면의 질문 | 이 상품은 어떻게 등록됐고, 지금 무엇을 바꿔야 하나? |
| 들어가는 기능 | [읽] 머리: 상품명 · 상태 · 노출제한 · 쿠팡 상품ID · [읽·쓰] **옵션 표 칸 안 수정**: 옵션명 · 모델명 · 판매가 · 재고 · 판매 상태 — 수정하면 행 아래 확인 줄(변경 전→후, 50% 넘는 가격 변경은 강제 체크) · 판매중지/재개 · [읽·쓰] 원가(매입가 · 셀러 부담 배송비) · [읽] **등록 이력**: 언제 · 누가 · 원천(도매꾹/도매매 상품번호·원문) · 등록 판매가 · 원가 · 카테고리 · 승인요청 여부 · 초안(→ S8 읽기 전용) · [읽] 공급사 감시 이력(품절·가격 인상) · [읽] 이 상품의 쓰기 기록(가격·재고 변경) · [읽] 판매 요약 1줄(→ S12 상품 묶음) |
| 안 들어가는 기능 | 상품명·상세페이지의 쿠팡 쪽 수정 → 현재 API 없음(C-7) · 판매 추이 차트 → S12 |
| 데이터 출처 | 옵션: app/api/products/item/route.ts:11 · 수정: :34 (approvals.log 기록) → #38·#39 · 등록 이력: approvals.log `action:"product-create"` 기록(app/api/products/create/route.ts:531-556 — worker · before{market, title, sellPrice, costPrice, shippingFee, categoryCode, draftId, requestApproval} · extra.sellerProductId) + readListings lib/listings.ts:30(dome_no · supplyPrice · registered_at) + readDraft lib/productDraft.ts:342 — 같은 연결을 이미 운영 원장이 한다(lib/opsLedger.ts:1526, lib/approvalsLog.ts:43 주석) · 원가: readCosts lib/costs.ts:28 · app/api/costs/route.ts:11 → #40 · 경보: watchAlerts lib/db.ts:1633 → 전부 #38 한 번 |
| 겹침 검사 | 옵션 관리가 목록 행 안 펼침(ItemActions.tsx) → 상세 한 곳. 원가 입력이 주문 승인 행(ApprovalRow.tsx:75)에도 있음 → 원가의 집은 S10, S11 은 "원가 미입력 → 상품 상세" 링크 |
| 빈 상태·오류 | 앱 밖에서 등록 → "이 앱의 등록 기록 없음(외부 등록 또는 장부 이전)" · 장부 손상 → listingsFileIssue lib/listings.ts:44 사유 · 옵션ID 없음(임시저장) → 수정 비활성 + 사유(ItemActions.tsx:128) · 수정 실패 → 쿠팡 사유 원문, 입력값 보존 |
| 완료 조건 | ① 앱 등록 상품은 원천 상품번호·등록자·초안까지 한 화면에서 추적 ② 가격·재고·판매 상태·원가를 이 화면에서 바로 수정 ③ `window.prompt/confirm` 0(지금 ItemActions.tsx:54·60·63·72) |

**2026-10-11 추가(S10 — 판매 중 상품 관리, `ListingCheckPanel` · #41c·#41d)**: 머리 아래 두 칸.
① **등록 상태** — 칩 · 그 상태가 된 시각 · 반려면 **반려 사유**(쿠팡 상태변경이력의 반려 줄 설명 그대로 — 상품 조회 응답에는 사유 칸이 없다) + "고칠 곳 — 초안 등록 패널"(/review/{draftId}) · 쿠팡 Wing 열기
(고치는 일은 Wing 상품 수정 — 이 앱의 등록은 새 상품을 만든다) · 임시저장이면 **[승인요청 보내기]**(InlineConfirm, 🔴 쿠팡 쓰기 — 보내기 직전에 상태를 새로 읽어 임시저장일 때만, 이 앱 등록 상품만, 최소마진 미달이면 확인 문구에 경고) · 상태 이력(접힘).
② **가격 점검** — 최소마진 기준(위탁 10 · 사입·해외 15%) · 판매수수료(등록 카테고리 경로) · 같은 상품 시세(저장된 근거만: 초안 근거·상품 대조, 날짜·리뷰 수, 판매 흔적 없거나 30일 넘으면 참고만) ·
옵션별 제안(같은 판정·같은 값끼리 묶음: 판매가→제안 · 마진→제안 후 · 최소마진가 · 원가 · 근거 문장) · **[이 가격으로 바꾸기]**(InlineConfirm 전→후·마진, 옛 #39 경로로 옵션마다 차례로 · 10원 단위 · force=false · 임시저장·50% 넘는 변경은 비활성 + 사유). 자동 적용 없음.
검수 반영(2026-10-11): 같은 상품 값(market_price·초안 근거 price 는 **그 시장 상품 하나(묶음)의 값**, 개당 아님)은 묶음(units>1)·추가금 옵션·수량 표기 모름이면 비교하지 않고("구성 수량·옵션이 달라 비교하지 않음"), 양쪽 묶음 개수를 알면 개당 환산.
잰 날 = 근거의 collectedAt(없으면 market_item 스냅샷, 그것도 없으면 모름 → 판정 제외). **#39 서버 관문**: 원가를 알면 최소마진가 아래 판매가 409, 원가 모름은 화면의 "원가 모름 확인"(costUnknownAck)일 때만.

### S11 주문·문의 `/orders`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S11 · 주문·문의 · `/orders?tab=approve·invoice·inquiry·return` |
| 이 화면의 질문 | 오늘 손으로 처리할 주문·송장·문의·반품은 무엇인가? |
| 들어가는 기능 | 탭 4개(건수 라벨) · [읽·쓰] 결제완료 승인: 주문 · 상품 · 수량/판매가 · 내 상품 상태 · 예상 수익(원가 없으면 "계산 불가") · [승인] · [읽·쓰] 송장: 택배사 · 송장번호 · [등록] · [읽·쓰] 문의: 원문 · AI 초안 생성 · 편집 · [쿠팡에 전송](1회, 되돌릴 수 없음) · [읽·쓰] 반품·취소: 접수 · 유형 · 사유 · 상태 · [입고 확인] · [승인(환불)] · 모든 쓰기 = 인라인 2단 확인 |
| 안 들어가는 기능 | 원가 입력 → S10(링크) · 매출 집계 → S12 · 배송 추적(현재 없음) |
| 데이터 출처 | fetchOrders lib/coupangOps.ts:108 (orders/page.tsx:29-35, 순차 호출) · fetchProducts :195 · readCosts lib/costs.ts:28 · calcMargin lib/margin.ts:59 → #42 · 승인: app/api/orders/approve/route.ts:41 → #43 · 송장: app/api/orders/invoice/route.ts:14 → #44 · fetchInquiries :166 · fetchReturns :138 → #45 · 초안: app/api/cs-draft/route.ts:6 → #46 · 답변: app/api/cs/reply/route.ts:15 → #47 · 반품: app/api/returns/action/route.ts:15 → #48 |
| 겹침 검사 | 주문·문의 두 화면 → 탭 한 화면. 숫자 카드(orders:118, cs:38) → 탭 라벨. 개발 메모 `Note`(orders:179-183, cs:129-133)·설명 상자(orders:165-177, cs:117-127) → 화면에서 빼고 문서로 |
| 빈 상태·오류 | 탭별 0건 → 원인 문장("최근 7일 결제완료 주문 없음") · 조회 실패 → 사유 · 원가 없음 → "계산 불가 — 원가 미입력 → 상품 상세" · 전송 실패 → 쿠팡 사유 원문, 입력 보존 |
| 완료 조건 | ① 4개 큐가 한 화면 ② 확인이 브라우저 대화상자가 아닌 인라인(지금 InvoiceForm.tsx:48 · CsDraftRow.tsx:73 · ReturnActions.tsx:31) ③ 모든 쓰기에 처리자(approvals.log worker) |

### S12 성과 `/results`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S12 · 성과 · `/results?tab=sales·settlement·tax&period=&group=&sort=&at=` |
| 이 화면의 질문 | 무엇이 잘 팔리고, 남고, 덜 돌아왔나 — 그리고 얼마가 들어오나? |
| 들어가는 기능 | **판매 기록**: [읽] 합계 줄(주문 · 순판매 · 순매출 · 실마진(원가 등록분) · 반품률 · 취소율, 값마다 분모) · [읽] 기간별 순매출·실마진 막대(주/월, 막대 선택 → 표 좁힘) · [읽] 묶음 차트: 순매출 가로 막대 + 마진율·반품률 열(상위 카테고리 · 중위 · 상품군 · 판매 방식 · 상품) · [읽] 묶음 표(정렬 3종) · [읽] 연결·원가·접수 빈칸 집계 · [쓰] 지금 적재 · **정산**: [읽] 지급 예정(최근 3개월) · 30일 매출·수수료·실효 수수료율 · **부가세**: [읽] 분기 집계(30일 상한 표기) · 매출 부가세 · 매입세액 · 신고 주의 |
| 안 들어가는 기능 | 상품별 실마진 30일 표 → **삭제**(판매 기록 "상품" 묶음과 같은 산식, profit/page.tsx:59-83) · 목표 금액 → S14 |
| 데이터 출처 | loadOpsScreen lib/opsLedger.ts:1518 → #49 · 적재: app/api/ops/snapshot/route.ts:17 (runOpsSnapshot lib/opsLedger.ts:468) → #50 · fetchRevenue lib/coupangOps.ts:321 · fetchPayouts :362 (profit/page.tsx:18-44) → #51 · tax/page.tsx:28-65 → #52 |
| 겹침 검사 | `/profit` 상품별 표 ↔ `/ops` 상품 묶음 → `/ops` 쪽만. `/profit`·`/tax`·GoalPanel 이 각자 fetchRevenue → 서버 캐시 1회, 화면은 뷰만 |
| 빈 상태·오류 | 적재 이력 없음 / 성공 없음 / 판매 0 세 갈래(ops/page.tsx:213-225 계승) · 부분 실패 → 경고 목록(:169-174) · 원가 미등록 → 따로 셈 · 정산 일부 월 실패 → partialError(profit/page.tsx:157-161) |
| 완료 조건 | ① 카테고리·상품군·판매 방식별 순매출·마진율·반품률이 차트+표로 ② 모든 비율 옆에 분모 ③ 같은 산식이 두 화면에 없음 |

### S13 파트너 `/partner`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S13 · 파트너 · `/partner` |
| 이 화면의 질문 | 지금 데이터로 보면 무엇부터 해야 하나? |
| 들어가는 기능 | [쓰] 상담(스트리밍, 엔진 표기 — 로컬/Claude 폴백) · 제안 질문(목표 대비 지금 할 일 3가지 — 기존 StrategyButton 질문문 GoalEditor.tsx:137-142) · [읽·쓰] 성장 로드맵 체크(현재 단계만 펼침) · [읽·쓰] 메모 · [읽] 참고사항(플레이북, 접힘) |
| 안 들어가는 기능 | 목표 금액 → S14 · 실적 숫자 → S12 |
| 데이터 출처 | app/api/partner/route.ts:111 → #53 · app/api/llm-status/route.ts:5 → #54 · app/api/growth/route.ts:7·11 (readGrowth lib/growth.ts:22 · currentStage lib/roadmap.ts:183) → #55 · app/api/notes/route.ts:6·10 → #56 · readPlaybook lib/growth.ts:105 → #57 |
| 겹침 검사 | 상담 입구 3곳(partner/page.tsx · growth/Consult.tsx · GoalEditor.tsx:118 StrategyButton) → 1곳. 성장 단계 카드(TodayCards.tsx:145-152) → 여기 |
| 빈 상태·오류 | LLM 연결 안 됨 → 사유 + 설정 링크(로드맵·메모는 동작) · 대화 실패 → 원문 사유 · 메모 0 → 입력칸만 |
| 완료 조건 | ① 상담 입구 1개 ② 넓은 화면에서 대화 중에도 로드맵·메모가 보임 |

### S14 설정 `/settings`

| 필드 | 내용 |
| --- | --- |
| 화면 id·이름 | S14 · 설정 · `/settings#health·keys·ai·market·basis·goal·activity` |
| 이 화면의 질문 | 연결은 살아 있고, 계산 기준값은 무엇이며, 누가 무엇을 했나? |
| 들어가는 기능 | [읽] 연결 진단(쿠팡 · 네이버 검색광고 · 시장가 체인 · AI — 사유 원문) · [읽] 선행 조건 부족 목록 · [읽·쓰] 연결 키: **"설정됨 · N자"만 표시**, 새 값 입력(password 칸)·저장 — 값은 응답·화면 어디에도 없음 · [읽·쓰] 로컬 AI 주소·모델 · [읽·쓰] 시장가 공급자 키 · [읽] 마진 계산 기준값 표 · [쓰] 이번 달 목표 매출 · [읽] **작업 기록**: 이름 · 행동 · 대상 · 시각(접속·초안 판정 + 쿠팡 쓰기), 이름·종류 필터 · [읽] 데이터 폴더·설정 파일 경로(C-9) |
| 안 들어가는 기능 | 수집 시장·조건·시드·분류 한도 → S6 · 전환율 가정(adCvr) → 소비자 사라짐(C-8) |
| 데이터 출처 | 연결 진단: page.tsx:26-73 (coupangGet 브랜드 · keywordTool lib/naver.ts:43 · shopSupply lib/marketSearch.ts:1145 · llmStatus lib/llm.ts:96) → #61 · 키 상태: masked lib/env.ts:164 · has :154 · 막히는 화면 수 settings/page.tsx:51-53 → #58 · 키 저장: app/api/config/route.ts:5 → #60 · 목표: app/api/settings/route.ts:22 (writeSettings lib/settings.ts:137) → #59 · 작업 기록: recentAccessLog lib/worker.ts:147 + readApprovalLog lib/approvalsLog.ts:45 → #62 |
| 겹침 검사 | 연결 진단(page.tsx:160-195)과 키 상태(settings/page.tsx:113-145) → 여기. 목표 편집(GoalEditor) → 여기. 최근 기록(drafts/page.tsx:188-205) → 여기 |
| 빈 상태·오류 | 키 미설정 → "(미설정)" + 막히는 화면 수 · 진단 실패 → 사유 원문(429 등) · 기록 0 → "아직 기록이 없습니다" · 장부 깨진 줄 → readApprovalLog issues 표시 |
| 완료 조건 | ① 키 값 조각이 HTML·JSON 어디에도 0 ② 기록을 이름으로 거를 수 있음 ③ 연결 진단이 이 화면 한 곳 |

## A-6 기능 소유표 (겹침 검사 결과)

현재 두 곳 이상에 있는 기능과 새 집. **한 기능 = 한 화면**, 다른 화면에는 건수·링크만.

| 기능 | 지금 있는 곳 | 새 집 | 다른 화면에 남는 것 |
| --- | --- | --- | --- |
| 키워드 목록 | 추천·검색·카테고리·주제·Pipeline 대조 필요 | S2 | 없음 |
| 키워드 상세 | 드로어 · `/sourcing/[keyword]` | S3 | 없음 |
| SKU 경제성 | item 페이지 · product 페이지 · 두 Workspace · 드로어 · SupplyPanel · Pipeline 카드 | S5(상세) · S4(목록) · S3(키워드별 행) | 없음 |
| 초안 목록 | `/sourcing/drafts` · `/products/new` | S7 | S1 건수 |
| 초안 판정 + 등록 | DraftRow · ProductRegistrar | S8 | 없음 |
| 옵션 가격·재고·판매 상태 | ItemActions(목록 안) | S10 | 없음 |
| 원가 입력 | ApprovalRow · (등록 시 자동) | S10 | S11 링크 |
| 수집 진행 | AutoRefresh · WorkerPanel · Pipeline 배지 · RunControls | S0 상태 띠 | S6 이력 |
| 수집 이력·선별 제외 사유 | Pipeline 접힘 | S6 | 없음 |
| 목표 매출 | GoalPanel(표시·편집) | S14(편집) | S1 1줄 |
| AI 상담 | partner · growth/Consult · StrategyButton | S13 | 없음 |
| 연결 진단·키 상태 | `/` · `/settings` | S14 | S1 은 실패 시 1줄 |
| 상품별 실마진 | `/profit` · `/ops` | S12 판매 기록 | S10 1줄 |
| 작업 기록 | `/sourcing/drafts` 최근 기록 | S14 | S7·S10 행별 처리자 |
| 노출제한 상품 | 오늘 카드 · 유형별 카드 · 전체 표 | S9 | S1 건수 |

## A-7 Rust API 목록

원칙: ① **GET 은 부작용 0**(지금 `GET /api/refresh` 가 DB 를 고치고 route.ts:96-98, `GET /api/keywords/resolve` 가 쓰기 모드로 DB 를 연다 route.ts:64) ② 화면 첫 진입은 집계 엔드포인트 1회 ③ 응답마다 `asOf`·`source`·실패 `reason` ④ 1분 넘는 작업은 `jobId` 즉시 반환 + #5 SSE 진행 ⑤ 키 값은 어떤 응답에도 없음.

| # | 메서드 | 경로 | 읽기/쓰기 | 현재 대응 | 외부 호출 | 화면 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | GET | `/api/v2/me` | 읽기 | workerNameFromCookie lib/worker.ts:46 | 없음 | S0 |
| 2 | GET | `/api/v2/session/recent` | 읽기 | recentWorkers lib/worker.ts:122 | 없음 | S0 |
| 3 | POST | `/api/v2/session` | 쓰기(access_log) | app/api/session/route.ts:19 | 없음 | S0 |
| 4 | GET | `/api/v2/status` | 읽기 | app/api/refresh/route.ts:96 · sourcing-run/route.ts:37 (중단 행 정리는 서버 기동 시 1회로 이동) | 없음 | S0·S6 |
| 5 | GET | `/api/v2/events` (SSE) | 읽기 | 신설 — 수집·매일 소싱·적재·조회 작업 진행 | 없음 | 전 화면 |
| 6 | POST | `/api/v2/cache/invalidate` | 쓰기(메모리) | app/api/coupang-refresh/route.ts:16 | 없음 | S1·S9·S11·S12 |
| 7 | GET | `/api/v2/today` | 읽기 | TodayCards.tsx:52-98 · GoalPanel.tsx:19-38 · drafts/page.tsx:100-103 · dbStatus · matchSummary | 쿠팡 조회(캐시) | S1 |
| 8 | POST | `/api/v2/collect` | 쓰기 | app/api/refresh/route.ts:79 | 네이버 검색광고·데이터랩, 로컬 LLM, 쿠팡 카테고리 판정 | S2 (+scripts/collect-keywords.mjs) |
| 9 | GET | `/api/v2/sourcing/tree` | 읽기 | app/api/sourcing-categories/route.ts:16 · categoryReport lib/db.ts:856 · readSettings | 쿠팡 카테고리 조회(lib/sourcingCategoryTree.ts:29) | S2·S6 |
| 10 | GET | `/api/v2/sourcing/keywords` | 읽기 | keywords/resolve/route.ts:57 (recommend) · categoryKeywords lib/db.ts:1108 · keywordScores :1060 · starredPortfolio :503 | 없음(저장분만) | S2 |
| 11 | POST | `/api/v2/sourcing/search` | 쓰기(적재) | resolveKeywords lib/keywordResolve.ts:531 mode search | 네이버 검색광고·데이터랩 | S2 |
| 12 | GET | `/api/v2/sourcing/keywords/:kw` | 읽기 | resolveKeywords(저장분) · keywordDetail lib/db.ts:667 · keywordCategory :1557 · judge lib/legalGate.ts:75 · averagePositionBid lib/naver.ts:81 | 입찰가 캐시 없을 때 네이버 조회 | S3 |
| 13 | POST | `/api/v2/sourcing/keywords/:kw/watch` | 쓰기 | app/api/watch-status/route.ts:27 | 없음 | S2·S3 |
| 14 | GET | `/api/v2/sourcing/keywords/:kw/skus` | 읽기 | app/api/products/resolve/route.ts:16 (resolveProducts lib/productResolve.ts:740) · productMatches lib/db.ts:1215 · 저장된 다중 소스 결과 · 초안 상태 | 도매꾹 조회 | S3 |
| 15 | POST | `/api/v2/sourcing/keywords/:kw/lookup` `{depth: quick·full·detail}` | 쓰기(캐시·적재) | multi-source/route.ts:207 · market-refresh :58 · supply-refresh :50 · products/extract :116·:132 | 네이버쇼핑·쿠팡·도매꾹·1688·Temu·AliExpress(Chrome)·시장가 체인 | S3 |
| 16 | POST | `/api/v2/sourcing/keywords/:kw/match` | 쓰기(product_match) | keyword-match-run/route.ts:46 | 도매꾹·시장가 체인 | S3 |
| 17 | GET | `/api/v2/sourcing/skus` | 읽기 | Pipeline.tsx:41-137 조합(latestMatchedProducts lib/db.ts:1240 외) · listDrafts | 없음 | S4·S1 |
| 18 | GET | `/api/v2/sourcing/skus/:origin/:no` | 읽기 | item/route.ts:22 · productByNo lib/db.ts:1701 · supply/route.ts:119 · source-product/route.ts:7 · assessOverseasOpportunity | 도매꾹 조회 | S5 |
| 19 | POST | `/api/v2/sourcing/skus/:origin/:no/match` | 쓰기 | product-match/route.ts:43 | 시장가 체인 | S5 |
| 20 | POST | `/api/v2/sourcing/skus/:origin/:no/overseas` | 쓰기(캐시) | global-sourcing/route.ts:45 · supply-match/route.ts:18 · multi-source full | Exa · 로컬 LLM · Chrome 크롤 | S5 |
| 21 | GET·PUT | `/api/v2/sourcing/criteria` | 읽기·쓰기 | criteria/route.ts:22·33 | 없음 | S6 |
| 22 | GET | `/api/v2/sourcing/criteria/trial?keyword=` | 읽기 | products/resolve/route.ts:16 (minMarginRate=0) · criteria/page.tsx:14-34 SQL | 도매꾹 조회 | S6 |
| 23 | PUT | `/api/v2/sourcing/markets` | 쓰기(settings) | settings/route.ts:22 (sourcingFocus) | 없음 | S6 |
| 24 | GET | `/api/v2/sourcing/runs` | 읽기 | collectRuns lib/db.ts:765 · gateSummary :586 · dbStatus :234 · dailySourcingState · runDetails · drafts/page.tsx:104-108 SQL | 없음 | S6 |
| 25 | POST | `/api/v2/sourcing/daily-run` | 쓰기 | sourcing-run/route.ts:10 | 도매꾹·시장가·비전 LLM | S6 (+scripts/run-daily-sourcing.mjs) |
| 26 | POST | `/api/v2/drafts/sync` | 쓰기(폴더·DB) | drafts/sync/route.ts:11 | 없음 | S6 |
| 27 | GET | `/api/v2/sourcing/export.xls` | 읽기 | price-compare/export/route.ts:56 (키워드 없으면 저장분만) | 키워드 지정 시만 시장가·쿠팡 | S6 |
| 28 | GET | `/api/v2/drafts` | 읽기 | drafts/route.ts:12 · listDrafts · lastAccessByTarget | 없음 | S7 (+orca/control) |
| 29 | GET | `/api/v2/drafts/:id` | 읽기 | readDraft lib/productDraft.ts:342 | 없음 | S8·S10 |
| 30 | POST | `/api/v2/drafts/:id/decision` | 쓰기(상태·access_log·폴더 md) | drafts/review/route.ts:17 | 없음 | S8 |
| 31 | POST | `/api/v2/drafts/:id/rebuild` | 쓰기 | drafts/rebuild/route.ts:18 | 도매꾹·비전 LLM | S8 |
| 32 | PATCH | `/api/v2/drafts/:id` | 쓰기 | **없음 — 신설(C-5)** | 없음 | S8 |
| 33 | GET | `/api/v2/register/prepare` | 읽기 | products/prepare/route.ts:51 | 도매꾹·비전 LLM·쿠팡 카테고리 메타 | S8 |
| 34 | POST | `/api/v2/register/preview` | 읽기(계산) | buildDetailHtml lib/detailPage.ts:72 (C-6) | 없음 | S8 |
| 35 | POST | `/api/v2/register` | 쓰기(쿠팡 등록·approvals.log·listings·costs) | products/create/route.ts:89 | **쿠팡 쓰기** | S8 |
| 36 | GET | `/api/v2/img?u=&w=` | 읽기 | img/route.ts:65 | 원격 이미지 | S5·S7·S8 |
| 37 | GET | `/api/v2/products` | 읽기 | products/page.tsx:35-73 조합 · readListings · readApprovalLog | 쿠팡 조회 | S9 |
| 38 | GET | `/api/v2/products/:id` | 읽기 | products/item/route.ts:11 + 등록 이력 조인(approvals.log · listings · costs · draft) + watchAlerts | 쿠팡 조회 | S10 |
| 39 | PATCH | `/api/v2/products/:id/items/:vendorItemId` | 쓰기 | products/item/route.ts:34 | **쿠팡 쓰기** | S10 |
| 40 | PUT | `/api/v2/costs/:key` | 쓰기(costs.json) | costs/route.ts:11 | 없음 | S10 |
| 41 | POST | `/api/v2/products/watch-check` | 쓰기(경보) | watch-refresh/route.ts:20 | 도매꾹 조회 | S9 |
| 41a | GET | `/api/v2/products/checks` | 읽기 | 저장된 마지막 점검 listing_check + 원가·등록 기록·초안 근거·상품 대조 (lib/listingCheckStore.ts) | 없음 | S9 |
| 41b | POST | `/api/v2/products/checks` | 쓰기(내 저장소 listing_check) | 상품 조회 + 상태변경이력(반려·대기만) 캐시 경유·순차, 429 에서 멈춤 | 쿠팡 조회 | S9 |
| 41c | GET | `/api/v2/products/:id/check` | 읽기 | 같은 조회(캐시) — 저장 안 함 | 쿠팡 조회 | S10 |
| 41d | POST | `/api/v2/products/:id/approval` | 쓰기(approvals.log `product-approval-request`) | PUT …/seller-products/{id}/approvals (lib/coupangOps.ts requestProductApproval) | **쿠팡 쓰기** | S10 |
| 42 | GET | `/api/v2/orders` | 읽기 | orders/page.tsx:26-108 조합 | 쿠팡 조회 | S11 |
| 43 | POST | `/api/v2/orders/:shipmentBoxId/approve` | 쓰기 | orders/approve/route.ts:41 | **쿠팡 쓰기** | S11 |
| 44 | POST | `/api/v2/orders/:shipmentBoxId/invoice` | 쓰기 | orders/invoice/route.ts:14 | **쿠팡 쓰기** | S11 |
| 45 | GET | `/api/v2/cs` | 읽기 | cs/page.tsx:16-28 | 쿠팡 조회 | S11 |
| 46 | POST | `/api/v2/cs/inquiries/:id/draft` | 읽기(생성만, 저장 없음 — generateCsDraft 호출만 확인 cs-draft/route.ts:25) | cs-draft/route.ts:6 | LLM | S11 |
| 47 | POST | `/api/v2/cs/inquiries/:id/reply` | 쓰기 | cs/reply/route.ts:15 | **쿠팡 쓰기** | S11 |
| 48 | POST | `/api/v2/cs/returns/:receiptId/action` | 쓰기 | returns/action/route.ts:15 | **쿠팡 쓰기** | S11 |
| 49 | GET | `/api/v2/results/sales` | 읽기 | loadOpsScreen lib/opsLedger.ts:1518 | 없음 | S12 |
| 50 | POST | `/api/v2/results/sales/snapshot` | 쓰기(원장) | ops/snapshot/route.ts:17 | 쿠팡 조회 | S12 |
| 51 | GET | `/api/v2/results/settlement` | 읽기 | profit/page.tsx:18-44 | 쿠팡 조회 | S12 |
| 52 | GET | `/api/v2/results/tax` | 읽기 | tax/page.tsx:28-65 | 쿠팡 조회 | S12 |
| 53 | POST | `/api/v2/partner/chat` (스트리밍) | 읽기(저장 없음) | partner/route.ts:111 | 로컬 Ollama / Claude 폴백 | S13 |
| 54 | GET | `/api/v2/llm/status` | 읽기 | llm-status/route.ts:5 | 로컬 Ollama | S13·S14 (+scripts/serve.mjs(probe·nodeUp)) |
| 55 | GET·PUT | `/api/v2/partner/roadmap` | 읽기·쓰기 | growth/route.ts:7·11 | 없음 | S13 |
| 56 | GET·POST | `/api/v2/partner/notes` | 읽기·쓰기 | notes/route.ts:6·10 | 없음 | S13 |
| 57 | GET | `/api/v2/partner/playbook` | 읽기 | readPlaybook lib/growth.ts:105 | 없음 | S13 |
| 58 | GET | `/api/v2/settings` | 읽기 | settings/route.ts:18 · masked lib/env.ts:164 · 기준값(settings/page.tsx:7-12) | 없음 | S14·S6 |
| 59 | PUT | `/api/v2/settings` | 쓰기(settings.json) | settings/route.ts:22 | 없음 | S14·S6 |
| 60 | POST | `/api/v2/settings/keys` | 쓰기(.env) — 응답은 masked 만 | config/route.ts:5 | 없음 | S14 |
| 61 | GET | `/api/v2/settings/health` | 읽기 | page.tsx:26-73 checkAll | 쿠팡·네이버·시장가·LLM | S14 |
| 62 | GET | `/api/v2/activity` | 읽기 | recentAccessLog lib/worker.ts:147 · readApprovalLog lib/approvalsLog.ts:45 | 없음 | S14 |

**호환이 필요한 외부 소비자**: `scripts/collect-keywords.mjs`(→ `/api/refresh`) · `scripts/run-daily-sourcing.mjs`(→ `/api/sourcing-run`, `/api/refresh`) · `scripts/serve.mjs(probe·nodeUp)`(→ `/api/llm-status`) · orca/control(→ `GET /api/drafts`, HANDOFF-detail-review-queue.md §4). 구 경로 별칭 유지 또는 스크립트 동시 수정이 필요하다(C-1).

**v2 로 옮기지 않는 기존 라우트**: `keyword-bids` · `keyword-preview` · `datalab-rank` · `datalab-categories` · `product-interpret` · `watch-add` · `GET costs` (A-1 표 아래 근거).

---

# B. 디자인 방향

## B-1 현재 UI 의 AI 티 목록 (실제로 있는 것만)

| # | 증상 | 위치 (file:line) | 왜 티가 나는가 | 새 규칙 |
| --- | --- | --- | --- | --- |
| 1 | 같은 모양 숫자 카드 격자 — 작은 라벨 + 큰 숫자 | Panels.tsx:25-51(`Stat`), 사용처 products/page.tsx:172 · cs/page.tsx:38 · profit/page.tsx:93 · tax/page.tsx:86 · orders/page.tsx:118 · ops/page.tsx:228 · TodayCards.tsx:108(6장) | 면적이 우선순위를 말하지 않고 격자를 채움(W7), 같은 건수를 두 번 보여줌 | 건수는 S1 한 곳, 화면 안에서는 탭·필터 라벨 |
| 2 | hero-metric 템플릿 | GoalPanel.tsx:48(`text-4xl`)+진행 막대 :54-58 · page.tsx:142-158(추적 키워드·수집 일수·시드 카드 3장) · CriteriaWorkbench.tsx:655(`text-3xl`) · ItemPanel.tsx:298·321 | 큰 숫자 + 작은 라벨로 권위 연출 | 700 굵기는 화면당 2곳, 핵심 수치는 결론 줄 안에 |
| 3 | 모든 곳의 둥근 큰 카드 | `rounded-2xl` 21곳(12파일, 예: Pipeline.tsx:213 · [keyword]/page.tsx:76 · ItemPanel.tsx:130 · Roadmap.tsx:52) · `rounded-full` 74곳(33파일) | 경계가 정보 구조 대신 장식 | radius 12/8/4, pill 은 켜고 끄는 칩과 계량기만 |
| 4 | 상자 안 상자 (4~5겹) | [keyword]/page.tsx:76 Panel → SupplyPanel.tsx:172 → :192 → :238 → :128 MarginBlock · [keyword]/page.tsx:225 → :231 타일 · AdSimulator.tsx:77 · KeywordWorkbench.tsx:171·234-264 드로어 안 MetricCard | 중첩 반경이 어긋나고 밀도가 2.4배 떨어짐(layout.md Box gate 실측) | 상자 깊이 1, 안쪽은 괘선·여백 |
| 5 | 행마다 카드 | Pipeline.tsx:209-419(SKU 카드 격자) · SupplyPanel.tsx:238 · DraftRow.tsx:123 · Playbook.tsx:21-33 | 반복 항목을 상자로 흩어 비교가 안 됨(W8) | 반복 = 표·목록 |
| 6 | 영문 대문자 eyebrow | KeywordWorkbench.tsx:304 "KEYWORD ANALYSIS" · ProductAnalysisDrawer.tsx:82 "PRODUCT ANALYSIS" | 한국어 도구에 영문 킥커 — 2023년식 스캐폴드 | 제목 하나로 충분 |
| 7 | 한글에 대문자·자간 라벨 | Panels.tsx:44·116 · TodayCards.tsx:186·228·292 · page.tsx:86 · Sidebar.tsx:127 (`uppercase tracking-wide`) | 한글엔 효과가 없고 템플릿 흔적만 남음 | 자간 0, 구역 제목은 18px/600 |
| 8 | 이모지 장식 | WorkerPanel.tsx:14-22(정거장 🔍🧠💰…) · :115-116(🤖 `animate-bounce`) · :156(✅) · special/page.tsx:23·37·53·67·78 · products/page.tsx:95·104·188 · tax/page.tsx:126 · ProductRegistrar.tsx:595 · KeywordWorkbench.tsx:217 · ItemPanel.tsx:570 · GoalEditor.tsx:64 | "귀엽게"를 이모지로 대신, 상태 의미가 그림에 실림 | 상태어 + 1가지 아이콘 세트 |
| 9 | 장식 모션 | WorkerPanel.tsx:115 bounce · :155 pulse · partner/page.tsx:128-130 튀는 점 3개 · 배너마다 깜빡 점(RefreshControls.tsx:107 · MultiSourceSourcing.tsx:363 등) | 상태 변화가 아닌 움직임 | 진행은 숫자와 막대, 모션은 상태 전환에만 |
| 10 | 유리·큰 그림자 | KeywordWorkbench.tsx:302 · ProductAnalysisDrawer.tsx:80 (`bg-white/95 backdrop-blur`) · :300 · :78 (`shadow-[-18px_0_50px…]`) | 콘텐츠층 글래스·떠 있는 연출 | 겹침 층(메뉴·시트)만 그림자 1단 |
| 11 | 드로어 위 드로어 | KeywordWorkbench.tsx:296-300(z-60) + ProductAnalysisDrawer.tsx:74-78(z-70), 포커스 관리 코드 없음(app/sourcing 에서 `.focus(`·`inert` 미발견) | 모달이 첫 선택(product.md 금지), 뒤로가기 불가 | URL 전환 + 분할 칸 |
| 12 | 색띠 강조 | RegistrationDraftQueue.tsx:143 (`shadow-[inset_3px_0_0_var(--accent)]`) | side-stripe 변형(절대 금지 목록) | 선택 = 배경 한 단계 |
| 13 | 색 체계 3벌 | 토큰 globals.css:14-31 vs 원색 팔레트(emerald·rose·amber·blue… 275줄) vs 하드코딩 hex 28곳(KeywordWorkbench.tsx:73-76 · CriteriaWorkbench.tsx:65-70 외) | 화면마다 초록·빨강 뜻이 다름 | 토큰만, 컴포넌트에 색값 0 |
| 14 | 죽은 다크 모드 | `dark:` 623줄(67파일) — globals.css:5 가 `.dark` 클래스일 때만 켜는데 layout.tsx:40-44 는 `.dark` 를 달지 않음 | 쓰지 않는 코드가 모든 줄에 붙음 | 라이트 한 벌(C-11) |
| 15 | 작은 글자 | `text-[10px]·[10.5px]·[11px]·[11.5px]` 275줄(44파일, 예: KeywordTable.tsx:58 열 머리 10px · CriteriaWorkbench 42줄) | DESIGN.md 최소 0.75rem·대표님 취향 "보조 12px 이상" 위반 | 최소 12px, 설명·복구 문장은 15px |
| 16 | 주 버튼 모양 3종 | 검정 채움 17곳(예: products/page.tsx:85 · ItemPanel.tsx:392 · FocusPicker.tsx:245) · 틸 채움 12곳(예: DraftRow.tsx:205 · KeywordWorkbench.tsx:539) · 밑줄형 2곳(MultiSourceSourcing.tsx:330 · KeywordRecommendations.tsx:224) — 정규식 확인 범위 | "저장 버튼이 두 곳에서 다르게 생기면 하나는 틀렸다"(product.md 금지) | 버튼 3종(주·보조·조용한)만 |
| 17 | 개발 메모를 화면에 | `Note`(Panels.tsx:132-137) 사용처 orders/page.tsx:179-183 · cs/page.tsx:129-133 · profit/page.tsx:210-213 · products/page.tsx:260-264, 설명 상자 orders:165-177 · cs:117-127 · profit:197-208 · tax:136-143 "다음에 붙일 것" · page.tsx:197-220 · Sidebar.tsx:162-166 "프로토타입" | 사용자 결정과 무관한 API 날짜 형식·로드맵이 매 화면 하단을 차지 | 문서로 옮기고 화면은 결정에 필요한 것만 |
| 18 | 브라우저 대화상자로 쓰기 | `window.prompt` ItemActions.tsx:54·63 · DraftRow.tsx:66, `window.confirm` ItemActions.tsx:60·72 · InvoiceForm.tsx:48 · CsDraftRow.tsx:73 · ReturnActions.tsx:31 | 가격 수정 같은 핵심 작업을 시스템 창으로 | 칸 안 수정 + 인라인 2단 확인 |
| 19 | 표 의미 깨짐 | KeywordTable.tsx:76-92 `<tr role="button">` | 표 행이 버튼이 되어 스크린리더에서 열 머리 연결이 끊김 | APG grid(행 포커스·화살표·Enter) |

## B-2 장면과 테마

- **장면 한 문장**: 저녁 6시 자동 수집이 끝난 뒤, 대표님과 알바가 각자 자리에서 같은 Tailscale 링크로 들어와 실내 조명 아래 1~2시간 동안 흰 배경 상품 사진과 상세페이지 초안 수십 건, 키워드 표 수백 행을 넘기며 승인·반려를 누르는 **조용하고 반복적인 검수 작업**. (18:00 수집·초안 대기는 lib/dailySourcing.ts:1-15 · 둘이 같은 권한은 메모리 확정 사실 · 조명·자리는 **가정**)
- **테마 결정: 라이트 한 벌.** ① 검수 대상인 상품 사진·상세페이지가 흰 바탕이라 미리보기가 쿠팡 실물과 같아야 한다 ② 대표님이 이미 라이트 작업대를 선택했다(globals.css:3-4 주석) ③ 다크는 지금도 꺼져 있다(B-1 #14). 다크가 필요하면 토큰만 바꿔 추가(C-11).

## B-3 색

- **전략: Restrained** — 무채색(R=G=B) 바탕·잉크·괘선 + 포인트 1색 자두 보라(≤10% 면적: 선택·주 버튼·포커스·링크만). 의미색(통과·주의·위험)은 반드시 글자(상태어)와 함께.
- **2026-09-24 개정(대표님 지시)**: 청록 폐기 — "청록 유지 안할거야 쿠팡 애초에 청록이 없어" · "기본 베이스는 흑백으로 가면서 강조나 색감 들어갈 디자인요소에는 색감 추가" · "자두 보라로 가자 커맨더센터랑 맞춰". 포인트 색은 DDOL X 마크의 보라 기운에서 뽑은 커맨더센터 `--pt`(#8f2fc4, OKLCH 52% 0.22 310, control 57d9c58)와 같은 값이고 상태색 hue(30·64·162)와 떨어져 있다. 마크는 DDOL X 돌 타일(app/icon.svg, 무채색)로 교체.

| 토큰 | 역할 | OKLCH | hex | 대비(계산값) |
| --- | --- | --- | --- | --- |
| `canvas` | 앱 바탕 | 97.6% 0 0 | #f7f7f7 | — |
| `surface` | 표·패널 면 | 100% 0 0 | #ffffff | canvas 대비 1.07 |
| `surface-2` | 사이드바·표 머리·선택 전 단계 | — (무채색) | #f2f2f2 | surface 대비 1.12 |
| `ink` | 본문·값 | — (무채색) | #1d1d1d | surface 16.86 · canvas 15.74 |
| `ink-2` | 보조 글 | — (무채색) | #585858 | surface 7.11 · surface-2 6.36 |
| `ink-3` | 결측 "—"·비활성 | — (무채색) | #6c6c6c | surface 5.25 · canvas 4.90 · surface-2 4.69 |
| `rule` | 1px 괘선 | — (무채색) | #d9d9d9 | surface 1.41 |
| `rule-strong` | 입력 테두리·표 머리 아래 | — (무채색) | #bebebe | surface 1.86 |
| `accent` | 선택·주 버튼·포커스·링크 (자두 보라) | 52% 0.22 310 | #8f2fc4 | surface 6.23 · accent-tint 5.43 |
| `accent-strong` | 누름·호버 | 45% 0.198 310 | #7620a4 | surface 8.36 |
| `accent-tint` | 선택된 행 배경 | 95.5% 0.025 310 | #f5ecfd | ink 14.69 |
| `ok` | "통과" 상태어 | 51.9% 0.099 162 | #247a57 | surface 5.25 |
| `warn` | "확인 필요" 상태어 | 52% 0.118 64 | #975700 | surface 5.71 · warn-tint 5.13 |
| `warn-tint` | 주의 블록 배경 | 96.5% 0.030 75 | #fff1de | — |
| `danger` | "적자·미달·실패" 상태어 | 50% 0.182 30 | #b42316 | surface 6.58 · danger-tint 5.82 |
| `danger-tint` | 차단 블록 배경 | 96.2% 0.022 25 | #ffedeb | — |

대비 값은 WCAG 상대 휘도 공식으로 이 문서 작성 중 계산했다(현 토큰: ink/canvas 15.80, secondary/surface 6.00, warning/surface 4.70). 쓰는 규칙: 마진 숫자 자체는 `ink`, **미달·적자일 때만** `danger` + "미달"·"적자" 글자. 차트 색은 dataviz 기준 팔레트(TrendChart.tsx:12-13 가 이미 범주 1·2번 사용)를 구현 때 다시 검증한다.

## B-4 서체

| 안 | 내용 | 비용 | 판단 |
| --- | --- | --- | --- |
| **권장** Pretendard Variable 자가 호스팅 | 한글·라틴·숫자 한 가족, 가변 굵기. `unicode-range` 분할 파일을 Rust 서버가 정적 서빙, `font-display: swap` | **용량 미확인**(node_modules 에 없음) — 구현 첫 단계에서 첫 화면 폰트 전송량 실측 | 예산 150KB(첫 화면) 안이면 채택, 넘으면 아래 안으로 |
| 대안 시스템 서체 유지 | 현 스택 globals.css:27-29 (Segoe UI · Apple SD Gothic Neo · 맑은 고딕 · Noto Sans KR) | 0B | 기기마다 모양이 다르고, 맑은 고딕의 tabular 숫자 지원 **미확인** |

- 스택: `"Pretendard Variable", Pretendard, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif`. 식별자·오류 원문만 `"Cascadia Mono", Consolas, monospace`(현 :30 유지).
- 숫자는 전부 `tabular-nums`, 오른쪽 정렬, 단위를 값 옆에. 한글 자간 0, `word-break: keep-all` 유지(globals.css:48).

| 단계 | 크기/굵기/행간 | 쓰는 곳 |
| --- | --- | --- |
| 화면 제목 | 22px / 700 / 1.3 | 화면당 1곳 (700 예산 1) |
| 구역 제목 | 18px / 600 / 1.4 | 구역 머리 |
| 본문·설명 | 15px / 400 / 1.6, 최대 70ch | 판정 사유·복구 안내·빈 상태 |
| 표 | 14px / 400 값 · 500 행 제목 / 1.5 | 모든 표 |
| 보조 | 12px / 500 / 1.4 | 열 머리·배지·기준 시각 (**최소 크기**, 설명 문장엔 금지) |
| 핵심 수치 | 18~22px / 700 / tabular | 화면당 1곳(예: SKU 개당 마진) — 700 예산 2 |

## B-5 밀도·간격·테두리·굵기

- **간격 사다리 8 / 16 / 24** (4 는 아이콘-글자 사이만, 32 는 데스크톱 구역 사이만). 라벨→내용 8, 묶음↔묶음 16, 구역↔구역 24.
- **테두리 1px 한 가지.** 경계를 세게 하려면 두께가 아니라 면을 한 단계 올린다(`surface` → `surface-2`).
- **radius 12 / 8 / 4**: 12 = 이름 게이트 카드·시트 같은 독립 표면, 8 = 입력 묶음·타일, 4 = 버튼·입력·배지. 9~11 금지, 큰 상자라고 키우지 않음. pill 은 켜고 끄는 필터 칩·계량기만.
- **굵기 예산**: 700 화면당 2곳 · 600 객체 이름·구역 제목 · 500 표 행 제목 · 400 나머지. 800·900 없음(지금 워드마크 `font-extrabold` Sidebar.tsx:85 · BrandMark.tsx:37 은 로고 SVG 로 대체).
- **행 높이**: 데스크톱 40px(14px 글자 + 위아래 8px), 터치 48px. 표 머리 sticky.
- **그림자**: 겹치는 층(메뉴·시트·토스트)만 1단. 콘텐츠에는 없음.

## B-6 표 중심 레이아웃 원칙

자료 관계를 먼저 정하고 그릇을 고른다(product.md Layout 표):

| 화면 | 자료 관계 | 구조 | 상자? |
| --- | --- | --- | --- |
| S1 | 같은 속성(건수·경과·이동)의 반복 8행 | 한 패널 안 목록 | 패널 1개(테두리 없이 괘선) |
| S2·S4·S7·S9 | 같은 비교 속성의 레코드 | 정렬 가능한 표 | 없음 |
| S3·S5 | 하나를 자세히 + 목록 유지 | 목록 + 선택 상세(분할 칸) | 없음(칸 경계는 괘선) |
| S8 | 미리보기 + 체크 + 행동 | 좌 미리보기 / 우 검수 열 | 미리보기 틀 1개(쿠팡 화면 재현) |
| S12 | 한 지표의 시간 변화 + 묶음 비교 | 공유 축 막대 + 표 | 없음 |
| S13 | 대화 흐름 | 타이포 섹션 | 없음 |

**상자 조건표** (layout.md G1~G4 — 넷 다 통과해야 상자):

| 후보 | G1 독립 객체 | G2 자기 조작 | G3 이웃과 다른 종류 | G4 지우면 모호 | 판정 |
| --- | --- | --- | --- | --- | --- |
| 이름 게이트 카드 | O | O | O | O | 상자 |
| 법무 차단·경고 블록 | O(판정 1건) | O(확인 체크) | O | O | 틴트 블록(테두리 없음) |
| S8 미리보기 틀 | O | X | O | O | 괘선 틀(쿠팡 화면 모사용) |
| SKU 후보 행 | X(목록 3개 이상) | O | X | X | 행 |
| 오늘 8행 | X | O | X | X | 행 |
| 지표 타일 4개 | X | X | X | X | 없앰 → 결론 줄 |
| 드로어 안 MetricCard | X | X | X | X | 없앰 → 근거 표 |

선택 표시는 `accent-tint` 배경 한 단계(측면 띠 금지 — SKILL.md 절대 금지가 layout.md 의 "2pt 왼쪽 막대"보다 우선). 키보드 포커스는 선택과 별도로 2px `accent` 외곽선.

## B-7 모션

- **2026-09-24 개정(대표님: "모서리는 괜찮은데 모션이 조금 아쉽다")** — Svelte 내장 모션(`svelte/transition`·`svelte/animate`·`svelte/motion`)과 View Transitions 로 넓힌다. 외부 모션 라이브러리는 쓰지 않는다.
- 120~250ms, ease-out-quart(`--ease-out-quart`). transform·opacity 위주.

| 자리 | 효과 | 도구 |
| --- | --- | --- |
| 메뉴·탭 화면 전환 | 본문만 150~200ms 크로스페이드 + 4~8px 위로(내비·상단 바 고정) | SvelteKit `onNavigate` + `document.startViewTransition` |
| 표 정렬·필터 | 행이 새 자리로 미끄러짐 200ms (가상화 표는 보이는 행만) | `animate:flip` |
| 행 추가·삭제, 팝업·시트·분할 칸 | 페이드·접힘·떠오름 | `transition:fade/slide/fly` |
| 핵심 수치·진행 막대 | 값이 **바뀔 때만** 보간(첫 렌더는 최종값) | `Tween` |
| 버튼·칩 | 누름 `scale(0.98)` 100ms, 호버 120~150ms | CSS |
| 로딩 → 내용 | 같은 치수 스켈레톤 한 번 쓸기 → 크로스페이드. 가운데 스피너 금지 | `transition:fade` |

- 금지: 페이지 첫 진입 연출, 카운트업, 흔들·튀는 점, 무한 반복 맥박.
- `prefers-reduced-motion`: 전부 즉시 전환(Svelte 전환은 `prefersReducedMotion` 으로 duration 0). 화면 밖·숨은 탭에서는 애니메이션과 렌더 정지.
- 공용값: `src/lib/ui/motion.ts`(`DUR_FAST` 150 · `DUR` 200 · `easeOut` · `ms()` — 움직임 줄이기면 0), 숫자 보간 `src/lib/ui/TweenedNumber.svelte`, 접힘 `<details class="disclosure">`(app.css). CSS 토큰 `--dur-press` 100ms · `--dur-hover` 120ms.

### B-7a 모션 2차 인계 (2026-09-24 — 소싱 탐색 작업 세션이 이어받는다)

1차(셸·공용 부품·오늘·주문·설정·파트너·성과·기준 화면)는 적용 완료. 아래 파일은 다른 세션이 작업 중이라 1차에서 **손대지 않았다**. 그 세션이 자기 작업을 커밋할 때 함께 반영한다. `motion.ts` 의 `ms()`·`easeOut` 을 쓴다.

| 파일 | 자리 | 넣을 것 |
| --- | --- | --- |
| `routes/sourcing/(explore)/+layout.svelte` | detail 스니펫 | `{#key keyword}<div in:fade={{ duration: ms(DUR_FAST), easing: easeOut }}>…</div>{/key}` — 상세가 열린 채 키워드만 바뀔 때 내용 크로스페이드(out 없음) |
| 〃 | 190행 `<details class="scope-fold">` | `disclosure` 클래스 추가 |
| `lib/ui/SplitView.svelte` | `{#if open}` section | 넓은 화면(그리드 칸)일 때만 `out:fly={{ x: 16, duration: ms(DUR_FAST) }}` — 지금 `.detail` CSS `animation: slide` 는 키워드 변경 때 다시 돌지 않음 |
| `lib/sourcing/ExploreList.svelte` | 51·135행 `<details class="fold">` · 103행 스켈레톤→목록 | `disclosure` 추가 · 목록 컨테이너 `in:fade` 150ms |
| `lib/sourcing/ScopeList.svelte` | 89행 `<ul class="mids">` · 157행 hover | `transition:slide={{ duration: ms(DUR), easing: easeOut }}` · `--dur-fast` → `--dur-hover` |
| `lib/sourcing/SkuPanel.svelte` | 179행 진행 막대 · 175행 진행 줄 · 225행 details | `style:width` → `transform: scaleX(r)` + `transform-origin: left` + `transition: transform var(--dur)`(오늘 화면과 같은 방식) · `div.progress` 에 `transition:slide` 200ms · `disclosure` 추가 |
| `lib/sourcing/KeywordSearchPopup.svelte` | 185행 모달 | `NavSheet.svelte` 와 같은 `::backdrop` opacity 페이드 + `@starting-style` + 움직임 줄이기 규칙. 본체 `translateY(8px)`+opacity 200ms 는 유지 |
| `lib/sourcing/KeywordTable.svelte` | — | `DataTable` 을 쓰므로 정렬 이동·행 페이드 자동 적용, 할 일 없음 |

확인 방법: `npm run check`(경고 0) · `npm test` · 움직임 줄이기 에뮬레이션에서 전환 0 확인.

## B-8 레퍼런스 (역할 하나씩만 차용)

**실시간 확인 기록**: `catalog.mjs latest` → 카탈로그 2026-08-25(29일 지남, STALE). `LIVE-20260923-DESIGNSPELLS`(최신 8건 확인 — 전부 모션 쇼케이스, 날짜 미표기, 적합 참조 없음) · `LIVE-20260923-60FPS`(첫 8건 — 로딩 1건 외 무관) · uxsnaps **`latest check unavailable`**(HTTP 429, 마지막 날짜 근거 2026-08-18 원장) · 표준 근거 W3C WAI-ARIA APG Grid 패턴(갱신일 미표기).

| ID | 차용 역할 | 구체 요소·상태 | 적용 화면 | 복제하지 않는 면 |
| --- | --- | --- | --- | --- |
| uxsnaps:645b421b-3a71-4acc-9ab8-7f3705e267e3 (Fey · Stock Market Dashboard, 원장 lesson) | topology | 반복 항목은 한 패널 안 행 + 행 안 약한 막대, 좌 데이터 / 우 흐름 분할 | S1 8행 · S12 묶음 표의 순매출 막대 | 다크 테마, 초록/빨강 심리 색, 뉴스 스트림 |
| `SP-DATA-RADAR-LOCK` (miaai-lab 089, 검증 V1) | state | 표 행 선택(Enter/Space) ↔ 상세 판독 동기, Esc 해제, 선택 유지 | S2↔S3, S4↔S5, S7↔S8 | 인광 녹색 CRT, 스윕 장식, 원형 스코프 |
| `SP-STATUS-ANNUNCIATOR` (miaai-lab 076, 검증 V1) | status 재질 | 헤더 아래 흐름 안 상태 띠: 평상(숨김)·진행·실패 3상태, 패널을 덮지 않음, 확인 뒤 고정 | S0 상태 띠(수집·매일 소싱·적재·429) | 주황 관제 장식, 모서리 브래킷, 깜빡임 |
| uxsnaps:7ef7fc09-b43a-4179-878a-e94f26107caa (Midday, anti-ai.md W2·W5 사례) | 데이터 표기 | 값마다 분모 한 줄, 0 과 결측을 `0` / `—`+사유로 구분 | 전 화면 숫자 셀·합계 줄 | 인사말 헤드라인, 채팅 입력이 대시보드 위를 차지하는 구성 |

## B-9 렉 줄이기 원칙

현재 원인(코드로 확인): 모든 화면이 요청마다 서버 렌더(layout.tsx:28-33 쿠키 → 동적) · 홈이 쿠팡 호출을 250ms 간격 순차(TodayCards.tsx:39-50, 첫 로드 16.6초 실측) · 주문 화면 순차 5회(orders/page.tsx:29-35) · 폴링 3개(15초·2.5/30초·5초) · 드로어 2단 · 최대 400행(category/[cat]/page.tsx:74)·초안 200/500건(drafts/page.tsx:53, products/new/page.tsx:15)을 한 번에 DOM 으로 · `<img>` 대부분 지연 로딩 없음(DraftRow.tsx:128 · ProductAnalysisWorkspace.tsx:379 · CriteriaWorkbench.tsx:559).

| 원칙 | 기준(목표값 — 구현 뒤 측정으로 확인) |
| --- | --- |
| 번들 예산 | 셸+첫 화면 JS ≤ 80KB gzip · 라우트별 지연 청크 ≤ 40KB gzip · CSS ≤ 20KB gzip · 차트·아이콘은 인라인 SVG(라이브러리 0). 지금 `/sourcing/keywords` 207,917B gzip |
| 첫 화면 데이터 | 화면당 집계 GET **1회**(A-7 #7·#10·#17·#37·#42…), 응답에 `asOf`. 외부 API 는 서버 캐시 + 백그라운드 갱신, 화면은 기다리지 않음 |
| 폴링 금지 | SSE 1개(#5). 숨은 탭에서는 받기만 하고 렌더 정지 |
| 목록 가상화 | 200행 초과 시 가상 스크롤(고정 행 40px). 그 이하는 일반 DOM. 서버 페이지 기본 100행 |
| 이미지 | `loading="lazy"` · `decoding="async"` · 크기 고정(레이아웃 흔들림 0) · 목록은 썸네일 크기 요청(#36 `w=96`) · 캐시 헤더 |
| 긴 작업 | 전체 소스(1~3분)·상세 확인(건당 약 50초)·매일 소싱은 `jobId` 즉시 반환, 화면 잠그지 않음 |
| 이동 | 드로어 중첩 없음, 라우트 전환 시 직전 목록 데이터 재사용(메모리 캐시), 링크 hover 시 데이터 미리 받기는 넓은 화면에서만 |
| 측정 게이트 | 캐시 hit 화면 전환 입력→첫 페인트 100ms 이내, 1,000행 표 스크롤 중 긴 작업(50ms 초과) 0 — Performance 패널로 증명 |

## B-10 공통 품질 바닥

- WCAG 2.2 AA 대비(B-3 표), 상태는 색 + 상태어 + 모양(채움/외곽선) 3중.
- 표: APG Grid — 표 안 Tab 정지 1개, ↑↓ 행 이동, Home/End, Enter 열기, Esc 목록 복귀, `/` 검색 포커스, S8 에서 J/K 이전·다음 초안.
- 320px 폭·200% 확대에서 주 과업 유지, 가로 스크롤은 표 내부만. 터치 대상 44px.
- 빈 상태는 원인별(첫 사용 / 필터 0건 / 조회 실패 / 연결 안 됨 / 설정 필요) — 한 문구 재사용 금지(W18).
- 키 값·로컬 비밀은 어떤 응답에도 없음. 쿠팡 쓰기는 전부 인라인 확인 + approvals.log 처리자.

## B-11 구현 브리프 (brief-grammar 12칸, 제품 공통)

```text
[만들어] "DDOL X 윙스 — 소싱·검수 작업대", 두 사람이 매일 저녁 쓰는 셀러 운영 도구. 계보: 종이 검수 대장(행 단위 판정과 처리자 도장).
팔레트: 바탕 #f7f7f7, 면 #ffffff, 2단 면 #f2f2f2, 잉크 #1d1d1d, 보조 잉크 #585858, 괘선 #d9d9d9,
        포인트 자두 보라 #8f2fc4(선택·주 버튼·포커스·링크에만), 통과 #247a57, 주의 #975700, 위험 #b42316.
서체: 본문·표 Pretendard Variable 15/14px(폴백 시스템 스택), 숫자 tabular-nums 오른쪽 정렬, 식별자·오류 원문 Cascadia Mono.
배치: 좌 내비 208px(접으면 56px); 상단 바 = 화면 이름·기준 시각·상태 띠·OO 님; 본문 = 좌 범위 목록 240px + 가운데 표 + (≥1440px) 오른쪽 상세 칸.
원리: 화면은 /api/v2 정본의 읽기 전용 투영. 없는 값은 "—"+사유. 마진은 SKU 행에서만, 광고 입찰가는 증거 열로만.
부품: 표 행 — 선택 시 틴트, Enter 로 상세; 상태 띠 — 평상 숨김·진행 1줄·실패 주의색+확인; 판정 배지 — 상태어+모양.
상호작용: 포인터 클릭=선택·열기; 키 ↑↓ 행, Enter 열기, Esc 닫기, / 검색, J/K 다음 초안; 터치 행 탭=열기.
시그니처: 없음(운영 부품은 조용해야 한다 — C-15).
모바일: 표 → 핵심 3열 + 행 펼침, 상세 칸 → 화면 전환, 내비 → 시트.
정직 라벨: "추정치"(12개월 추이), "조건부 계산"(해외 배송 미표기), 판매가 근거 수준, 모든 화면 as-of.
성능: 화면당 GET 1회, 200행 초과 가상화, SSE 1개, 이미지 지연·썸네일.
참조: uxsnaps:645b421b → 한 패널 행 목록 / SP-DATA-RADAR-LOCK → 표↔상세 선택 동기 / SP-STATUS-ANNUNCIATOR → 상태 띠 3상태 / uxsnaps:7ef7fc09 → 값마다 분모·결측 표기.
복제하지 않는 것: 원본들의 다크 테마·초록/빨강 등락색·관제 장식·CRT 연출·채팅 우선 배치.
```

---

# C. 대표님 결정 항목

**결정(2026-09-24): 아래 권장안 전부 채택.** C-14 답 = 알바도 폰으로 쓴다 → 모든 화면이 390×844 에서 주 과업을
끝낼 수 있어야 하고(B-10), 특히 S7·S8 검수와 S11 주문·문의는 폰 흐름을 먼저 설계한다(표 → 핵심 3열 + 행 펼침,
분할 칸 → 화면 전환, 하단 고정 행동 버튼, 터치 44px). 스크린샷 검수는 1440×900 과 390×844 둘 다.

각 항목에 권장안 1개와 이유를 붙였다.

| # | 결정할 것 | 권장안 | 이유 |
| --- | --- | --- | --- |
| C-1 | Rust API 구현 방식: `lib/*.ts` 82파일 26,480줄을 Rust 로 바로 옮기나, 과도기에 기존 Node 로직을 뒤에 두나 | **화면(Svelte)은 v2 계약(A-7)에 맞춰 먼저 만들고, v2 서버는 처음엔 Rust 가 정적 서빙 + 기존 Node 로직을 뒤에서 부르는 형태로 시작해 화면 단위로 Rust 이식** | 판정·마진 로직을 한꺼번에 옮기면 화면 개편과 계산 변경이 섞여 검증이 불가능. 스크립트·orca/control 의 구 경로 호환도 이 단계에서 유지 |
| C-2 | "자동 S급"의 뜻 | **자동 등록이 아니라 "검수 큐 맨 위 + S급 배지"** — 현행(사람 승인만 등록, drafts/page.tsx:121-123 · HANDOFF 승인 사항) 유지. S4 레인 대응(A-5 S4 아래 가정)도 함께 확정 | 등록은 되돌리기 어려운 쿠팡 쓰기 |
| C-3 | 자동 추출(조건 화면, 결과 저장 안 됨)과 매일 소싱(초안 저장) — 두 자동 경로 | **키워드 단위 "상세 확인"(S3)만 남기고 결과를 매일 소싱과 같은 파이프라인·같은 저장소로** | 같은 "S급"이 두 곳에서 다르게 나오는 이원화 제거(lib/dailySourcing.ts:14 "이원화 금지") |
| C-4 | 키워드 상세 진입 시 시세·공급 자동 조회(지금 MarketRefresh.tsx:53 · SupplyAutoQuick.tsx:34 자동 POST) | **버튼으로 전환**(진입 = 읽기만, "오늘치 없음 · [조회]" 표시) | 렉·외부 호출 비용, 둘이 같은 키워드를 열면 중복 조회 |
| C-5 | 초안 편집 저장 API 신설(A-7 #32) | **신설** | 알바가 고친 문구가 등록 전 새로고침에 사라지면 검수 의미가 없음 |
| C-6 | 상세페이지 미리보기 생성 위치 | **서버 1곳(#34)** | "미리보기 = 실전송" 보장을 한 함수로 |
| C-7 | 등록 상품의 상품명·상세페이지 쿠팡 쪽 수정 기능(지금은 가격·재고·판매 상태만) | **이번 개편 범위 밖, 별도 승인 과제** | 새 쿠팡 쓰기 API — 실호출 검증부터 필요 |
| C-8 | 광고비 개념 삭제: AdSimulator · "광고 집행 시 마진"(app/api/item/route.ts:129-142) · 전환율 설정 adCvr | **삭제** | "광고 입찰가는 좋은 후보라는 증거" 원칙과 충돌 |
| C-9 | 설정 화면의 로컬 경로(설정 파일·데이터 폴더, settings/page.tsx:138·259) 노출 | 유지하되 접힘 | 장애 때 필요. **E-4 로 설정은 주인 전용이 되었다** |
| C-10 | 서체 | Pretendard 자가 호스팅 — 첫 화면 150KB 넘으면 시스템 서체 | B-4 |
| C-11 | 다크 모드 | v1 은 라이트 한 벌, 죽은 `dark:` 623줄 정리 | B-2 |
| C-12 | 네이버 데이터랩 분야 탐색·스냅샷 전체 목록 모드 삭제 | **삭제** | 카테고리 체계를 쿠팡 큐레이션 하나로(화면통일) |
| C-13 | 구 URL 리다이렉트 유지 기간 | 2주 | 북마크·스크립트 전환 기간 |
| C-14 | 알바 사용 기기(폰 여부) | **폰도 쓴다(대표님 답 2026-09-24)** | 390px 폭을 1급으로 — 위 결정 문단 |
| C-15 | "와" 하는 연출 1개 | 넣지 않음 | 운영 도구, 렉 우선. 원하시면 첫 진입 때 실제 연결 점검 줄(SP-STATUS-BOOT-SEQUENCE) 1개 |

---

# D. 승인 뒤 순서

1. 이 문서 승인(수정 지시 반영) → 명세 정본 확정.
2. 토큰·셸(S0)·공용 부품(표·상태 띠·판정 배지·인라인 확인·빈 상태 5종) 먼저 → 1440×900·390×844 스크린샷 검수.
3. 화면 순서: S2·S3(화면통일 핵심) → S7·S8(알바 주 업무) → S1 → S9·S10 → S4·S5 → S11 → S12 → S6·S13·S14.
4. 화면마다 완료 조건(A-5)과 B-9 측정 게이트로 증명, 구 URL 리다이렉트 확인.

---

# E. 2026-09-24 목업 확정 — 강조 역할 · 동업자 접근

목업(캔버스, 대표님 계정 비공개): https://claude.ai/artifact/Egj6n1RFkz7EzqJGHHzgLH — 명세·디자인 기준·모션 명세 보드와
S0·S1·S2/S3·S5·S8·S11·S14·동업자 막힘·390px 화면. 대표님: "확정 이대로 가자".

## E-1 바탕과 강조 역할 8가지

- **흰 바탕**: `canvas` #FFFFFF, 사이드바 `side` #F7F7F7, 표 머리 `head` #FAFAFA + 아래 1px `ink` 선. 가만히 있는 면에 회색을 칠하지 않는다.
- 강조는 **성격마다 모양이 다르다**. 한 요소에는 역할 하나.

| 역할 | 뜻 | 모양 (토큰) | 쓰는 곳 |
| --- | --- | --- | --- |
| 행동 | 누르면 일이 일어남 | `accent` 채움, 호버 `accent-strong` + 700 | 주 버튼 · 링크 |
| 위치 | 지금 여기 | `accent-tint` 면 + `accent-strong` 700, 탭은 `accent` 3px 밑줄 | 현재 메뉴 · 켜진 범위 · 탭 |
| 진행 | 돌아가는 중 | `accent-tint` 띠 + `accent` 막대(바탕 `accent-line`) | 상태 띠 · 버튼 진행선 |
| 선택 | 내가 고른 것 | 흰 면 + `select-line` 2px 테두리 + 700 | 선택한 표 행 · 고른 항목 · ★ 확정됨 |
| 가리킴 | 마우스가 올라감 | `hover` #ECECEC 면 + 700 | 모든 메뉴 · 행 · 보조/조용한 버튼 · 탭 · 칩 |
| 판정 | 좋고 나쁨 | 상태색 글씨 + 옅은 상태색 면(`ok-tint`·`warn-tint`·`danger-tint`) + 모양 | 판정 배지 · 게이트 · 경고 블록 |
| 켜진 조건 | 필터가 걸림 | `ink` 채움 칩 + 체크, 호버 `ink-hover` | 필터 칩 · 세그먼트 |
| 핵심 숫자 | 결정에 쓰는 돈 | `ink` 22px 700, 화면당 1곳 | 개당 마진 · 최근 30일 매출 |

- 보라는 행동·위치·진행에만(면적 10% 이하). B-6 의 "선택 = accent-tint 배경"은 **선택 = 검정 2px 테두리**로 바뀐다(포커스 외곽선은 `accent`).
- 반영: `src/app.css` 토큰, `Button`·`FilterChip`·`DataTable`·`VerdictBadge`·`NavList`·`SideNav`·`StatusBand`.

## E-2 동업자 접근 (A안: 공개 https + 가입 요청 → 승인)

흐름: ① 친구가 공개 주소(Tailscale Funnel)에서 **가입 요청**(이름 2~12자 · 비밀번호 8자+ · 한마디 40자) → 승인 대기 화면
② 대표님 화면 상단 "가입 요청 N건" → 설정 › 사람에서 이름·한마디·접속 IP·위치(추정)·기기·실패 횟수를 보고 **승인/거절**(인라인 2단 확인)
③ 친구는 **이름 + 비밀번호**로 로그인. 대표님은 Tailscale 기기로 들어오면 로그인 없이 주인.

| 기능 | 주인 | 동업자 |
| --- | --- | --- |
| 키워드 검색·추천 · 소싱 조회 · 검수·수정·쿠팡 등록 · 내 상품 · 주문·문의·반품 · 성과·정산 · AI 상담 | O | O |
| 설정(API 키·연결·기준값·목표) · 작업 기록 · 가입 승인·로그아웃시키기·차단 · 공개 주소 켜기/끄기 | O | X (메뉴 없음 + 서버 403) |

반드시 같이 들어가는 것(공개 주소이므로):
- 비밀번호는 argon2id 해시로만 저장. 원문은 로그·응답 어디에도 없다.
- 로그인·가입 요청은 같은 IP 10분 5회 제한(넘으면 10분 잠김). 거절된 IP 는 24시간 재요청 불가. 대기 중 요청 상한을 둔다.
- 세션: HttpOnly · Secure · SameSite=Lax 쿠키(카톡 등 바깥 링크로 들어와도 로그인 유지), 30일, 서버 저장(토큰 해시). 차단·로그아웃시키기 = 그 사람 세션 전부 삭제. 쓰기 요청은 Origin 이 Host 와 다르면 거부.
- **권한 검사는 Rust 게이트웨이에서** — `/api/v2/*` 와 뒤의 Next 프록시 모두. 주인 전용 경로는 역할이 owner 가 아니면 403.
- **주인 판정은 포트로 한다(구현됨)**: Funnel·serve 모두 127.0.0.1 로 들어와 주소로는 못 가른다. 주인 포트(`PORT`, serve·로컬)와 공개 포트(`KAIBRA_PUBLIC_PORT`, Funnel 전용)를 나눠, 공개 포트에서는 누구도 주인이 될 수 없다(Tailscale-User-* 헤더도 지운다). 주인 포트는 `Tailscale-Funnel-Request` 헤더가 붙은 요청을 거부한다(Funnel 오설정 방어 — 실제 헤더 이름은 배포 때 실측). 운영 절차는 rust/README.md "동업자 접근".
- 모든 쓰기(특히 쿠팡 쓰기)는 사람·시각·IP 와 함께 추가 전용 기록. 기록은 주인만 본다. 기존 이름 쿠키(S0 이름 게이트)는 로그인한 계정 이름으로 대체된다.

추가 API(A-7 이어서, 번호는 구현 때 확정): `POST /api/v2/auth/login` · `POST /api/v2/auth/logout` · `POST /api/v2/auth/requests`(가입 요청) ·
`GET /api/v2/auth/requests/mine`(대기 화면 상태) · 주인 전용 `GET /api/v2/people` · `POST /api/v2/people/requests/:id/{approve,reject}` ·
`POST /api/v2/people/:id/{logout-all,block,unblock}` · `GET /api/v2/activity?who=&kind=`(+CSV) · `GET/PUT /api/v2/security`(Funnel·가입 요청 받기).

## E-3 화면 변경

- **S0**: 이름 게이트 → 로그인 / 가입 요청 탭 + 승인 대기(대기·승인·거절 3상태, 반복 애니메이션 없음) + 잠김 안내. 주인은 이 화면을 보지 않는다.
- **S1**: 주인에게만 상단 "가입 요청 N건" 알림.
- **S14**: 주인 전용. 탭 = 사람 · 작업 기록 · 연결·키 · 공개 주소·보안. 동업자가 `/settings` 로 오면 "설정은 대표님만" 화면.
- 셸: 동업자 사이드바에는 설정 없음, 하단 "OO 님 · 동업자 · 로그아웃". 주인은 "대표 님 · 주인 · Tailscale 기기".

## E-4 순서 (D 를 대체)

1. 토큰·공용 부품 강조 규칙(E-1) — 반영됨(2026-09-24).
2. Rust 인증·권한(E-2): 계정·세션·요청 저장, 로그인/요청/승인 API, 게이트웨이 권한 검사, 주인 판정 실측.
3. S0 로그인·가입 요청 화면 → S14 사람·작업 기록 → 셸 역할 분기.
4. 이후 D-3 화면 순서(S2·S3 → S7·S8 → …). 공개 주소(Funnel)는 2~3 이 끝나고 검증된 뒤에만 켠다.


진행 기록(구현된 것 — `/v2` 새 화면):
- 2·3 — Rust 인증·권한, S0 로그인·가입 요청·승인 대기, S14 사람·작업 기록·보안, 셸 역할 분기(2026-09-24).
- S2·S3 — `/v2/sourcing`(범위 목록 · 공용 8열 표 · 판정·숫자 필터 칩 · 확인 대기/분류 대기/제외 접힘 · 검색 #11 · 최신 수집 #8)과
  `/v2/sourcing/k/:keyword`(판정 근거 · 12개월 추이 · 법무 · SKU 후보 · 조회 깊이 3단 · 상품단위 대조 · ★ 확정/숨기기).
  ≥1440px 는 목록 옆 상세(상세만 따로 스크롤), 좁으면 상세가 목록 자리를 대신한다. 진입은 GET 만(C-4).
  아직 옛 화면: 후보 SKU(S4) · SKU 상세(S5 — S3 표의 행이 옛 상세로 간다) · 기준(S6). 가짜 응답 `dev/mock-sourcing.ts`.
- S7·S8(검수) — `/v2/review`(상태 탭 5개·건수 · 검색 · 초안 표 한 벌 · 처리자·시각 · 마지막 자동 실행)와
  `/v2/review/:draftId`(미리보기 = renderDraft · AI 재검증 상태어 · 근거 · 승인/반려(인라인 사유)/다시 열기 · 다시 읽기 ·
  편집 저장 #32 = 요약·강조 문구(highlight 조각)·사양·사진 고르기 — 승인된 초안을 고치면 승인이 풀린다 · J/K · 판정 뒤 다음 초안).
  Node 어댑터 #28~#32·#34 = `app/api/v2/drafts/**`·`app/api/v2/register/preview`(`app/api/v2/_lib/drafts.ts`, 편집은 `lib/draftEdit.ts`).
  등록(#33·#35) — 승인된 초안에서 [등록 정보 불러오기](외부 조회) → 카테고리·필수옵션·고시·인증·원산지·판매가 → 등록 게이트 9항목 →
  [쿠팡에 등록] 인라인 2단 확인(임시저장 / 승인요청까지). 서버는 옛 `app/api/products/{prepare,create}` 라우트를 **그대로** 불러
  게이트·장부(approvals.log·감시·원가)를 한 벌로 유지하고, 성공하면 초안을 등록됨(listed)으로 바꾼다(옛 경로는 이것을 안 했다).
  거절은 ok:true + created:false(사유 원문·막힌 칸·보낸 본문).
- S1 — `/v2/`(오늘): 처리할 일 한 패널 8행(건수 · 가장 오래된 건 경과 · 이동 · 실패 사유, 0 은 흐리게) + 이번 달 목표(최근 30일 매출 = 핵심 숫자) +
  소싱 1줄 + [새로고침](#6 캐시 비우기 → #7). Node 어댑터 `app/api/v2/today`(쿠팡 캐시 경유 · 순차 호출)·`app/api/v2/cache/invalidate`.
  업체코드가 없으면 쿠팡 행 대신 "업체코드 미설정" 1줄(주인에게만 설정 링크). 로그인 전에는 화면 load 가 데이터를 부르지 않는다.
- S9·S10 — `/v2/products`(표 1개: 상품명·상태·노출제한 유형·공급사 경보·손익분기·원가·등록 경로·등록자·등록일, 필터 칩 건수,
  50건 상한 경고, 공급사 재고 지금 확인 #41, 새로고침 #6)와 `/v2/products/:id`(옵션 칸 안 수정 — 확인 줄 · 50% 넘는 가격은 강제 체크 ·
  판매중지/재개 인라인 2단 확인, 원가 #40, 등록 이력(언제·누가·원천·판매가·원가·카테고리·승인요청·초안 → S8), 공급사 감시, 쓰기 기록).
  쿠팡 쓰기 #39 는 옛 `app/api/products/item` 을 그대로 불러 approvals.log 를 한 벌로. window.prompt/confirm 0.
- S4·S5 — `/v2/sourcing/skus`(레인 탭: 최소마진 이상·미달·판매가 미확인 + 건수, 정렬 개당 순이익·마진율, 요약·제외 줄, SKU 표 1개 —
  판매 방식별 최소마진 대비·초안 → S8 링크)와 `/v2/sourcing/sku/:origin/:no`(국내 도매: 결론 줄 = 개당 마진·근거 수준·손익분기·최소마진,
  매입(MOQ·계단가) · 판매 근거(저장 대조) · [시장가 대조] #19 · 등록 가능 점검 · [등록 준비] → 옛 등록 화면). S3 SKU 행도 국내는 새 S5 로.
  아직: 해외 SKU 상세·해외 교차 확인(#20)·위탁/사입/해외 비교 표는 옛 화면.
- S11 — `/v2/orders?tab=approve·invoice·inquiry·return`: 4개 큐 한 화면(#42 한 번 — 문의·반품 #45 를 합쳤다, 탭 라벨 건수),
  결제완료 승인(내 상품 상태·예상 수익, 원가 없으면 "계산 불가 → 상품 상세") · 송장(택배사·번호 검사) · 문의(AI 초안 #46 → 편집 →
  "사실 확인 필요"면 확인 체크 → 전송 #47) · 반품(입고 확인 → 승인(환불) #48). 모든 쓰기 = 인라인 2단 확인(브라우저 대화상자 0),
  쓰기는 옛 라우트를 그대로 불러 approvals.log 처리자를 한 벌로. 오늘(S1) 행도 새 주문·문의·내 상품 필터로 간다.
- S12 — `/v2/results?tab=sales·settlement·tax&period=&group=&sort=&at=`: 지금 탭 하나만 부른다. 판매 기록(#49, 원장 읽기 — 외부 호출 0):
  합계 6칸(순매출 22px 1곳 · 값마다 분모) · 최근 12주/월 순매출·실마진 막대(누르면 `at=` 로 표가 좁혀지고 선택 = 검은 테두리) ·
  묶음 칩(켜짐 = 검은 채움) · 묶음 표(행 안 순매출 막대 + 마진율·반품률·취소율 "비율(분자/분모)", 연결 안 됨은 맨 뒤·사유) ·
  빈칸 집계 · [지금 적재](#50) · 빈 상태 3갈래(적재 이력 없음 / 성공 없음 / 판매 0). 정산(#51): 30일 매출·수수료·실효 수수료율(분모) ·
  지급 예정 3개월(일부 월 실패 따로). 부가세(#52): 30일 상한 표기 · 매출 부가세 · 매입세액 · 신고 주의. 상품별 실마진 30일 표는 없다
  (판매 기록 "상품" 묶음과 같은 산식).
- S6 — `/v2/sourcing/setup#markets·criteria·automation·history·special`: 한 화면 5구역(지금 구역 = 보라 밑줄, 눌러 이동).
  수집 시장(#23): 16개 켜기(켜짐 = 검은 채움 칩, 숫자 = 하위 수) · 저장된 범위가 곧 "다음 수집 범위" 한 줄(만지는 중이면 "저장하면 →" 따로) ·
  켜진 시장 0 경고 · 트리 실패 시 라벨로 켜고 끄기 유지 · 제외·보정 사유(접힘) · 사용자 시드(20개)·분류 한도. 조건(#21): 자동/검색 두 벌(선택 =
  검은 테두리) · 저장·기본값·되돌리기 · 저장 안 한 변경 표시. 조건 시험(#22 — CriteriaWorkbench 계산을 서버로, 후보 10분 보관): 통과 N/전체 ·
  칸마다 "N건 차단 · 풀면 +N" · 가장 많이 막는 조건 한 단계 풀기 · 상품별 탈락 사유. 자동 실행(#25·#26): 자동 조건을 저장하기 전에는
  [매일 소싱 지금 실행]을 막는다 · 실행 중 5초마다 진행 값 · 마지막 결과 상품별 한 줄 · 승인대기 폴더와 맞추기 · 시장가 엑셀(#27).
  수집 이력(#24): 단계·날짜·성공/전체·실패·적재 · 수집 규모 · 선별 제외 사유. 특수상품 안내(정적, 접힘). 폴더·설정 경로는 싣지 않는다(S14).
- S13 — `/v2/partner`: 상담 입구 한 곳. 왼쪽 상담(#53 스트리밍 — 옛 partner 라우트의 같은 시스템 프롬프트·<데이터> 맥락을 그대로, 실패는 JSON 사유 ·
  끊기면 받은 데까지 남김 · 엔진 표기 로컬/Claude 폴백 · 제안 질문 3개 · 대화 저장 없음). #54 엔진 상태는 주소·설치 모델 목록을 싣지 않는다(연결 = S14).
  LLM 연결 안 됨 → 사유 + 설정 링크(주인) / "대표님께"(동업자), 로드맵·메모는 그대로. 오른쪽 성장 로드맵(#55 — 지금 단계만 펼침, 다음 할 일 = 보라,
  관련 화면은 새 주소로 · 동업자에게 설정 링크 없음) · 메모(#56 — 추가·고치기·지우기 2단 확인) · 참고사항(#57 플레이북, 접힘).
- **D-3·E-4 화면 순서 완료**(S0·S14 → S2·S3 → S7·S8 → S1 → S9·S10 → S4·S5 → S11 → S12 → S6·S13). 남은 옛 화면 의존: 해외 SKU 상세·#20 해외 교차 확인 ·
  매입 방식 비교표 · SKU 에서 초안 없이 등록 준비(/products/new) · 설정 연결·키 탭 일부.
- S5 보강 — 해외 SKU 상세(#18b `/v2/sourcing/sku/{1688|temu|aliexpress}/{id}?keyword=`): 진입은 읽기만(저장된 스냅샷 + 저장된 국내 시세),
  [국내 시세 조회](네이버·쿠팡, 6시간 캐시) 뒤 결론 줄(판정 — 해외 판매가 근거가 없어 늘 판단 보류 · 수입원가(배송 미표기면 하한) · 해외 최소마진가) ·
  국내 시장 분포 · 수입원가 내역(현지가·환산·관세·수입부가세 선납) · 가격 격차 경고. 국내 SKU 에 매입 방식 비교표(#18c — 같은 상품번호를
  위탁·사입 두 시장에서, 같은 판매가 기준 · 지금 보는 행 = 검은 테두리)와 해외 교차 확인(#20 — 상품명 기준 · 유료 검색 버튼 · 수입원가로 해외 최소마진 판정).
  SKU 후보 표의 해외 행도 새 화면으로 연다.
- S8 보강 — `/v2/review/new?origin=&no=&keyword=`: SKU [등록 준비]가 옛 /products/new 직행 대신 초안을 만든다(#28b POST /api/v2/drafts/from-sku —
  lib/sourcingRun.ts draftOne: 러너와 같은 머리·꼬리(상세·가격 근거 → 사진 → 사양 판독 → 조각 → AI 검수), 1~3분). 끝나면 그 초안의 검수 화면으로.
  같은 상품의 살아 있는 초안이 있으면 그것을 연다 · 공급사 최소 재판매가 위반이면 만들지 않는다(마진 하한으로는 막지 않는다 — 사람이 고른 것). 진입은 부르지 않는다.
- S14 연결·키 탭 — 옛 /settings 대신 `/v2/settings?tab=keys`(주인 전용 — 게이트웨이가 /api/v2/settings 를 읽기까지 403):
  연결 진단(#60 — 쿠팡 브랜드 목록·네이버 검색광고 키워드 1개·AI 상태를 실제로 불러 봄, 시장가 체인은 설정만) · 선행 조건 부족(없는 키 → 막힌 화면) ·
  키 5묶음(쿠팡·네이버·공급/해외·시장가·AI — "설정됨 · N자"만, 새 값은 password 칸, 빈칸 = 그대로, 지우기 체크, 모르는 키 거절) · 로컬 AI 상태 ·
  Bright Data 월 한도 · 이번 달 목표 매출 · 마진 기준값 표 · 데이터 폴더·설정 파일 경로. 🔴 키 값은 응답·화면·작업 기록 어디에도 없다(기록은 키 이름만).
- S14 작업 기록 합치기 — 계정·로그인(Rust auth_log)에 초안 판정·작업(access_log)과 쿠팡 쓰기(approvals.log — 쿠팡 쓰기의 원장)를 시각순으로 합쳤다
  (`GET /api/v2/activity/work` — 게이트웨이 /api/v2/activity 아래라 주인 전용). 종류 칩: 전체·로그인·계정·초안 판정·쿠팡 쓰기·작업. 쿠팡 쓰기는 시도→결과를
  한 줄로(실패는 사유와 빨강, 결과가 끝내 없으면 "결과 없음" 주황 — 쿠팡에서 확인 필요). access_log 의 register·이름 게이트 줄은 같은 사건이라 싣지 않는다.
  한쪽 기록만 실패하면 나머지는 보여 주고 사유를 위에 적는다.
- **옛 화면 의존 정리(2026-09-24)**: 해외 SKU 상세·해외 교차 확인·매입 방식 비교표·SKU 등록 준비·설정 연결·키·작업 기록 쿠팡 쓰기까지 새 화면으로 옮겼다.
  남은 비상구(일부러 둠): 검수 화면 [이전 등록 화면] · 오류 화면 [이전 화면에서 열기].
