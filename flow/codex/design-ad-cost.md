# 광고단가 실측 기반 마진 설계문서 (RFC)

> 상태: 구현 대기. 상위 문서: `design-sourcing-ux.md`(Q1 후속 — "마진의 광고비를 통설 10% → 실입찰가 기반으로").
> 실측 근거는 모두 2026-08-25 라이브 호출로 확인했다(아래 표).

## Overview

지금 심사 화면의 "광고 포함 마진"은 매출의 **10% [통설]** 을 깎는다(`DEFAULT_AD_RATE`). 그런데 네이버
검색광고 Open API Estimate 가 키워드 문자열만으로 입찰가별 예상 노출·클릭·비용을 준다는 것을 실측으로
확인했다. 이 데이터를 쓰면 광고비를 "매출의 10%"라는 감이 아니라 **이 키워드의 실효 CPC ÷ 전환율**이라는
실측 기반 값으로 계산할 수 있다.

본 문서는 ①Estimate 성과 추정을 수집하고, ②CVR(전환율) 가정을 명시적으로 분리해, ③입찰가별 시나리오
표("이 입찰가면 주당 광고비 얼마, 남는 돈 얼마")를 심사 화면에 보여주는 것을 설계한다.

## Background & Motivation

### 실측으로 확인한 API 사양 (2026-08-25)

| 엔드포인트 | 요청 | 응답 | 용도 |
|---|---|---|---|
| `POST /estimate/performance/keyword` | `{device:"pc"\|"mobile", keywordplus:false, key, bids:[정수원]}` | `{device:"PC"\|"MOBILE", keyword, estimate:[{bid, clicks, impressions, cost}]}` | 단일 키워드 시뮬레이션 |
| `POST /estimate/performance-bulk` | `{items:[{keyword, bid, keywordplus, device}]}` | `{items:[{keyword, bid, device, clicks, impressions, cost}]}` | 여러 키워드 한 번에 |
| `POST /estimate/average-position-bid/keyword` (구현됨) | `{device, items:[{key, position}]}` | `{estimate:[{keyword, bid, position}]}` | 순위별 평균 입찰가 — 시나리오 입찰값 산출 |

실측 예시(텀블러): PC bid 1000 → 클릭 40 · 노출 4,974 · 비용 32,395원 / MOBILE bid 1000 → 클릭 966 ·
노출 43,586 · 비용 784,655원. bid 500(PC)은 클릭 0 — **입찰가가 시세보다 낮으면 0이 온다**(실패 아님).
"스테인리스 텀블러" 같은 롱테일도 동일 형식으로 조회된다.

### 왜 통설 10%으론 부족한가

광고비율은 판매가와 CPC의 함수라 카테고리마다 수 배씩 다르다. 저가 소모품은 CPC 200원이면 매출의 4%지만,
같은 200원이 5천원 소품엔 20%다. Estimate API가 주는 **입찰가별 예상 비용·클릭**을 쓰면 이 값을
키워드별로 계산할 수 있다. 반대로 말하면, CVR(클릭→구매율)까지 알아야 주당 광고비가 나오는데
이것은 API가 안 주므로 **명시적 가정**으로 분리해야 한다.

## Goals / Non-Goals

**Goals**

1. `performanceEstimate()` — 입찰가 사다리 × PC/모바일 성과 추정 수집(bulk 1회 호출)
2. `lib/adCost.ts` — 실효 CPC·주당 광고비·광고포함 순익 계산(순수 함수, 테스트 가능)
3. 심사 화면 "광고 단가 시뮬레이션" 패널: 입찰가별 {예상 월 클릭, 실효 CPC, 주당 광고비, 광고포함 순익} 표
4. CVR 입력(기본 2%) — settings.json `adCvr` 저장, 화면에서 변경 가능, [가정] 라벨 필수
5. Estimate 미제공 키워드(추정치 0)는 기존 통설 10% 경로로 폴백 + 사유 표시

**Non-Goals**

- Pipeline 카드 전면 적용 — v1은 심사 화면만(bulk로 확장은 후속)
- 실제 광고 집행 연동(/stats 실측 반영) — 내 계정 데이터는 별도 과제
- 자동 입찰 최적화 — 판단 재료 제공까지만
- 쇼핑검색광고(CPS) 모델링 — Estimate는 파워링크류 검색광고 기준 추정치임을 화면에 명시

## Key Decisions

| # | 결정 | 근거 |
|---|---|---|
| **A1** | 시나리오 입찰값 = 1위 평균입찰가 P 의 {P×0.5, P, P×2}, 10원 절반올림. P 미제공이면 {1000, 3000, 8000} 고정 사다리 | 절대값 사다리는 키워드 시세를 무시한다(저가·고가 키워드 격차). 이미 구현된 averagePositionBid 재사용 |
| **A2** | PC+MOBILE 성과를 **같은 bid에서 합산**해 하나의 시나리오 행으로 | 셀러는 디바이스를 나눠 입찰하지 않는다(쇼핑검색광고는 상품단위 입찰). 합계가 판단 단위 |
| **A3** | 실효 CPC = Σcost ÷ Σclicks. 클릭 0이면 그 행은 "입찰가 미달"로 표시하고 계산하지 않는다 | 0클릭을 0원으로 나누면 무한대·0 같은 거짓값이 생긴다(빈값 치환 금지 원칙) |
| **A4** | 주당 광고비 = 실효CPC ÷ CVR. CVR 기본 **2% [통설]** — 에이달 네이버 쇼핑광고 가이드(2025) "업종 평균 목표 2~5%"의 하한 | 하한을 쓰면 보수적으로 과대 광고비 → 마진 과소평가 방향으로 안전. 사용자 입력으로 덮을 수 있게(settings.adCvr) |
| **A5** | 광고포함 순익 = calcMargin().margin − 주당 광고비. 산식은 margin.ts 위에서 조립, margin.ts 자체는 수정 없음 | 이원화 금지 규약. calcAdvanced(DEFAULT_AD_RATE) 경로는 Estimate 실패 폴백으로만 남긴다 |
| **A6** | CVR은 settings.json `adCvr`(0~1, 기본 0.02)에 저장. 화면 입력은 [가정] 배지 필수 | margin.ts 규약("미확인은 추정하지 않되, 가정임을 함께 말한다")과 동일 |
| **A7** | Estimate 호출은 `cachedCall` 프로세스 캐시(키 `sourcing:adperf:{keyword}`). 실패(ok:false)는 캐시 안 함 | 입찰 시세는 일 단위로 느리게 움직인다. 세션당 1회 외부호출이면 충분 |
| **A8** | bulk 엔드포인트는 이번 v1에서 미사용 — 단일 `performance` 호출 2회(pc/mobile). bulk는 Pipeline 확장 때 도입 | 호출 수 차이 미미(2 vs 1), 코드 단순성 우선. 인터페이스는 bulk 호환형으로 설계 |

## Proposed Design

### 데이터 흐름

```
심사 화면 진입
  ↓ cachedCall(sourcing:adpos:{keyword})   ← 기구현: averagePositionBid([k],[1])
P = 1위 평균입찰가 (미제공 시 null)
  ↓ bids = P ? [round10(P×0.5), round10(P), round10(P×2)] : [1000, 3000, 8000]   (A1)
  ↓ cachedCall(sourcing:adperf:{keyword})
     performanceEstimate(keyword, bids)    ← pc+mobile 2회 POST
rows = bid별 { clicks합, cost합 }
  ↓ lib/adCost.adScenarios(rows, sellPrice, baseMargin, cvr)
[ {bid, monthlyClicks, cpc|null, adPerOrder|null, netProfit|null, note} ]
```

### lib/adCost.ts (신설 — 순수 계산)

```ts
export interface PerfRow { bid: number; clicks: number; cost: number }   // pc+mobile 합산된 행
export interface AdScenario {
  bid: number;
  monthlyClicks: number;
  /** cost/clicks — 클릭 0이면 null */
  effectiveCpc: number | null;
  /** cpc/cvr — cvr>0 아니면 null */
  adCostPerOrder: number | null;
  /** baseMargin − adCostPerOrder */
  netProfit: number | null;
  /** 매출 대비 광고비율 = cpc/(sellPrice×cvr) — DEFAULT_AD_RATE 대체재 */
  adRateOfRevenue: number | null;
  note: string;   // "입찰가 미달 — 예상 클릭 0"
}
export function combineDevices(rows: {device:"pc"|"mobile"; bid:number; clicks:number; cost:number}[]): PerfRow[]
export function adScenarios(perf: PerfRow[], opts: {
  sellPrice: number; baseMargin: number|null; cvr: number;
}): AdScenario[]
```

- `adScenarios`: 클릭 0 행 → note "입찰가 미달", 나머지 null(A3). cvr ≤ 0이면 전부 null + note "전환율 가정 필요".
- `adRateOfRevenue`는 sellPrice > 0일 때만 산출 — 이 값이 실측 있을 때의 `DEFAULT_AD_RATE` 대체재다.

### naver.ts 추가

```ts
export interface PerformanceRow { device: "pc"|"mobile"; bid: number; clicks: number; impressions: number; cost: number }
export async function performanceEstimate(
  keyword: string, bids: number[],
): Promise<Result<PerformanceRow[]>>
// POST /estimate/performance/keyword 를 device=pc,mobile 두 번 호출해 rows로 병합.
// signedPost 재사용. estiamte/estimate 철자 차이는 정규화해서 읽는다.
```

### UI — 심사 화면 "광고 단가 시뮬레이션" 패널

서버 컴포넌트가 scenarios를 계산해 props로 넘기고, CVR 입력만 클라 컴포넌트:

```
[광고 단가 시뮬레이션 — 네이버 검색광고 Estimate 실측]
전환율 가정 [ 2 ]% [통설 하한 — 내 스토어 실측으로 덮어쓸 것]   ← client input, settings.adCvr 저장
┌─────────┬──────────┬──────────┬───────────┬────────────┬──────────┐
│ 입찰가   │ 월 예상클릭 │ 실효 CPC │ 주당 광고비 │ 광고포함 순익 │ 매출대비 광고비율 │
│ 6,400원 │ 1,006회   │ 807원    │ 40,350원  │ -38,000원  │ 8.1%     │
│ 12,900원│ …         │ …       │ …        │ …          │ …        │
│ 25,700원│ …         │ …       │ …        │ …          │ …        │
└─────────┴──────────┴──────────┴───────────┴────────────┴──────────┘
※ 파워링크류 검색광고 기준 추정치 — 실제 쇼핑검색광고 성과와 다를 수 있습니다.
```

- CVR 변경 시 표 즉석 재계산(클라 state) — 서버 재요청 없음(scenarios 원본을 props로).
- 광고포함 순익 < 0 행은 rose 톤. 기존 emerald/amber/rose 문법 유지.
- Estimate 전체 실패 시: "입찰가 추정치를 가져오지 못했습니다 — {reason}. 기존 통설 10% 가정으로 표시합니다." + 기존 calcAdvanced 블록 유지.

### settings.json

```json
{ "adCvr": 0.02 }   // 선택 필드, 부재/무효값 = 0.02
```

## Alternatives Considered

| 대안 | 좋은 점 | 기각 사유 |
|---|---|---|
| 광고비율을 카테고리 평균표(업종별 상수)로 | API 호출 0 | 출처 불명 표를 코드에 박는 건 지어넣기. Estimate 실측이 있는데 굳이 (→본 설계) |
| ROAS 역산만 표시(minRoas) | 이미 구현돼 간단 | "ROAS 400% 달성하려면"만 알 뿐 이 키워드에서 몇 원이면 되는지 못함. CPC 실측이 그 빈칸을 채움 |
| performance-bulk로 Pipeline 전면 | 카드마다 실측 광고비 | 키워드 수 × 호출량 급증. v1은 심사 화면만, bulk는 후속(D-A8) |
| CVR을 업종별로 자동 추정(카테고리 매핑) | 입력 없이 정교 | 근거 없는 정밀함이 위험. 2% [통설] + 사용자 덮어쓰기가 margin.ts 규약과 일치 (→A4/A6) |
| 클릭 0 입찰가 행도 0원으로 표시 | 표가 균일 | "무료로 광고 가능"처럼 읽히는 거짓 표시. 미달로 명시 (→A3) |

## Security & Privacy

- 새 외부 호출은 네이버 검색광고 Open API 읽기 추정 2건/키(프로세스 캐시 1회). 키는 env.ts 경유로만 사용.
- CVR 등 사용자 가정은 data/settings.json 에만 저장, 외부 전송 없음.
