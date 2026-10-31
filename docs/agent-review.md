# 외부 에이전트 검수

주인 화면의 첫 화면은 **브리핑**(`/`)다. 승인할 상품은 **AI 소싱**(`/sourcing/ai`)의 상위 N건(기본 25, 설정 › 승인 기준)뿐이다. 나머지는 탈락/보류로 접혀 있고 행은 지우지 않는다. 화면 글에 '수정 필요'·'수정 요청'은 쓰지 않는다. [승인하고 등록]은 기존 `POST …/decision` 승인만 기록하고, 쿠팡 등록은 기존 등록 화면에서 이어 한다. 가격 근거 배지는 `동일상품 실판매가` · `중앙값(대체)` · `최소마진가(대체)` 다. 아직 다시 매기지 않았으면 초안에 저장된 기존 근거만 말한다.

작업 목록은 이 문서 아래 `GET /api/v2/agent/tasks` 다. 가격을 매기는 순서와 컷 기준은 `docs/phase2.md` 다.



로컬 게이트웨이 `http://127.0.0.1:3000` 이 Next(`:3001`)로 넘긴다. 아래 호출은 그 주소 기준이다.

외부 에이전트는 **조언만** 남긴다. `POST /api/v2/drafts/{id}/agent-review` 는 초안을 승인하거나 등록하지 않고, 판매가를 바꾸지 않으며, `legalAck` · `claimAck` · `trademarkAck` · `imageRightsAck` 를 세팅하지 않는다. 이미 승인된 초안에 검수를 남겨도 승인은 그대로다. 제안 가격은 `draft_agent_review.suggested_price` 에만 있고 `product_draft` 의 가격 칸에 쓰지 않는다.

검수 화면(`/v2/review/{id}`)의 **외부 에이전트 검수** 칸이 이 기록을 내부 AI 재검증 옆에 보여 준다. 처리 기록(`access_log`)의 이름은 본문 `reviewer`(예: `grokbot`)이고 action 은 `draft-agent-review` 다. 쿠키 작업자 이름을 쓰지 않는다.

## 요청 · 응답

`POST /api/v2/drafts/{id}/agent-review`

| 칸 | 필수 | 내용 |
| --- | --- | --- |
| `reviewer` | 예 | 1~20자. 처리 기록에 남는 이름 |
| `verdict` | 예 | `recommend_approve` · `recommend_reject` · `needs_fix` |
| `notes` | 예 | 한국어 자유 서술. 4000자까지 |
| `suggestedPrice` | 아니오 | 제안 판매가(원, 정수). 내면 `priceRationale` 이 필요. 초안 가격은 그대로 |
| `priceRationale` | 가격을 낼 때 | 왜 그 가격인지. 1000자까지 |
| `evidence` | 아니오 | `{ url, price?, note? }` 최대 20개. `url` 은 http(s). `price` 는 그 주소에서 본 원 가격 |
| `blockers` | 아니오 | 막힘 사유 문자열. 최대 30개 |
| `margin` | 아니오 | `{ summary, supplyCost?, salePrice?, marginRate? }`. `marginRate` 는 0 이상 1 미만(15% = `0.15`) |

성공하면 `{ ok, asOf, id, status, review, logReason }`. `status` 는 저장 전과 같다. `decision` · `legalAck` 같은 다른 칸은 무시한다.

`GET /api/v2/drafts/{id}/agent-review?limit=` 는 새것 먼저. `limit` 기본 20, 최대 50. 초안 상세(`GET /api/v2/drafts/{id}`)의 `agentReviews` 는 그중 최근 10건이다.

휴지통 초안은 409. 없는 초안은 404.

## 상세 내용을 에이전트로 고칠 때

`PATCH /api/v2/drafts/{id}` 에 `editor: "agent"` 와 `editorName`(또는 헤더 `X-Draft-Editor: agent`, `X-Draft-Editor-Name`)을 보낸다. 고친 조각의 `from` 은 `agent` 이고, 내용 블록 `data.source` 는 `에이전트 수정 · {이름}` 이다. 안 보내면 지금까지와 같이 `from: "human"` 이다. 헤더와 본문이 다르면 400.

사람 수정과 같이, **승인된 초안의 상세 조각을 고치면 승인이 풀리고** `ai_reviewed` 로 돌아간다. 검색어만 바꾸거나 등록 입력만 저장하는 것은 승인을 풀지 않는다. 처리 기록 action 은 조각 편집일 때 `draft-agent-edit` 이다. 다시 만들기(내용 채우기)는 `from: agent` 블록을 덮지 않는다.

미리보기(`POST /api/v2/register/preview`)는 저장하지 않으므로 작성자를 남기지 않는다.

## curl

`DRAFT_ID` 는 목록의 `rows[].id` 다.

```bash
# 사람이 볼 차례(ai_reviewed) 목록
curl -sS 'http://127.0.0.1:3000/api/v2/drafts?status=ai_reviewed'

# 초안 한 건 — 가격·근거·기존 AI 재검증·agentReviews
curl -sS 'http://127.0.0.1:3000/api/v2/drafts/DRAFT_ID'

# 마진 재계산만(쓰기 없음). marginRate·minMarginRate 는 0~1
curl -sS -X POST 'http://127.0.0.1:3000/api/v2/register/margin' \
  -H 'content-type: application/json' \
  -d '{"qty":1,"shippingFee":3000,"shippingBearer":"P","minMarginRate":0.1,"categoryFeeRate":0.109,"lines":[{"unitCost":8000,"sellPrice":12900}]}'

# 상세 주의사항을 에이전트 수정으로 저장. 승인된 초안이면 승인이 풀린다
curl -sS -X PATCH 'http://127.0.0.1:3000/api/v2/drafts/DRAFT_ID' \
  -H 'content-type: application/json' \
  -H 'X-Draft-Editor: agent' \
  -H 'X-Draft-Editor-Name: grokbot' \
  -d '{"editor":"agent","editorName":"grokbot","detail":{"caution":["직사광선을 피해 보관하십시오"]}}'

# 저장 없이 미리보기
curl -sS -X POST 'http://127.0.0.1:3000/api/v2/register/preview' \
  -H 'content-type: application/json' \
  -d '{"draftId":"DRAFT_ID","detail":{"caution":["직사광선을 피해 보관하십시오"]}}'

# 외부 검수. status·판매가는 바꾸지 않는다
curl -sS -X POST 'http://127.0.0.1:3000/api/v2/drafts/DRAFT_ID/agent-review' \
  -H 'content-type: application/json' \
  -d '{"reviewer":"grokbot","verdict":"needs_fix","notes":"시세가 초안 판매가보다 낮습니다. 승인 전에 다시 보십시오.","suggestedPrice":12900,"priceRationale":"같은 구성의 관측 최저가에 맞춘 제안입니다.","evidence":[{"url":"https://search.shopping.naver.com/catalog/1","price":11900,"note":"동일 상품"}],"blockers":["사양에 모델명이 없습니다"],"margin":{"summary":"매입 8,000원 · 제안 12,900원","supplyCost":8000,"salePrice":12900,"marginRate":0.18}}'

# 그 초안의 외부 검수
curl -sS 'http://127.0.0.1:3000/api/v2/drafts/DRAFT_ID/agent-review'

# 동일상품 실판매가·문구 판독이 필요한 숏리스트. 승인·등록 필드는 없다
curl -sS 'http://127.0.0.1:3000/api/v2/agent/tasks'

# 판매처 저장. 판매가·승인은 바꾸지 않는다
curl -sS -X PUT 'http://127.0.0.1:3000/api/v2/drafts/DRAFT_ID/exact-offers' \
  -H 'content-type: application/json' \
  -d '{"offers":[{"url":"https://prod.danawa.com/info/?pcode=1","seller":"판매자 A","price":12900,"shipping":0,"source":"다나와","confidence":"confirmed","matched":{"model":"TG-3","quantity":"3개입"},"checkedAt":"2026-10-31T10:00:00.000Z"}]}'

# 규칙 가격식. 최소마진 미달이면 autoDrop 과 사유만 돌아오고 그 가격으로 내리지 않는다
curl -sS -X POST 'http://127.0.0.1:3000/api/v2/drafts/DRAFT_ID/reprice'

# 쿠팡에 보내지 않는 등록 검사. markReady 가 통과해도 상태는 ready 까지이고 approved 가 아니다
curl -sS -X POST 'http://127.0.0.1:3000/api/v2/register/check' \
  -H 'content-type: application/json' \
  -d '{"draftId":"DRAFT_ID","markReady":true}'
```
