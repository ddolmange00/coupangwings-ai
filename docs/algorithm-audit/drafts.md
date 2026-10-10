# 상세페이지 생성·편집·삭제·쿠팡 등록 감사

확인일: 2026-10-09. 범위: 국내 SKU → 초안 생성 → 검수·편집 → 등록 준비 → 쿠팡 상품 생성. 코드·순수 함수·격리된 시험 DB와 공개 공식 문서를 확인했다. 운영 DB 변경, 상품 등록, 운영 프로세스 기동은 수행하지 않았다. 이 문서는 저장소 작업 트리의 구현과 남은 계약을 구분한다.

## 현재 경로와 실제 생성 범위

| 단계 | 코드 | 현재 동작 |
| --- | --- | --- |
| 상품에서 시작 | `ui/src/routes/sourcing/sku/[origin]/[no]/+page.svelte` | 등록 준비 링크 → `/review/new` → `/api/v2/drafts/from-sku` |
| 원문 확보·판독 | `lib/sourcingRun.ts:206`, `lib/draftCopy.ts:120` | 사용권 확인된 공급사 사진, API 사실, 이미지에서 읽은 사양을 조각으로 저장 |
| 문장 생성 | `lib/draftCopy.ts:233` | LLM 생성 대상은 HERO 한 줄과 SEO 검색어. 상세 전체 구성·사용법·비교표·옵션별 설명을 생성하는 구조는 아님 |
| HTML | `lib/draftRender.ts:93`, `lib/detailPage.ts:91` | 제목 → 대표사진 → 강조 문구 → 상세사진 → 사양표 → 고정 배송·교환 안내 → 위탁 고지의 고정 템플릿 |
| 편집 | `lib/draftEdit.ts:62`, `ui/src/routes/review/[draftId]/+page.svelte` | 요약, 강조 8줄, 고정 사양 10종, 확보된 사진 선택·순서·대표이미지 |
| 쿠팡 전송 | `app/api/v2/register/route.ts`, `app/api/products/create/route.ts:711` | 선택 옵션·묶음별 `items`, 공통 상세 HTML·고시, 아이템별 속성·수량·가격 |

현재의 “사진·사양 다시 읽기”는 이미지 판독·문장·검수를 다시 수행하는 작업이다. 새 디자인 지시, 블록 구조 편집, 이미지 신규 업로드, 제품별 판매 논리를 기획하는 기능과는 범위가 다르다. `from: supply` 안에는 API 원문과 비전 판독값이 함께 들어가며 판독 필드는 사양의 `출처` 문자열에 기록된다. 따라서 이를 전부 사람이 대조한 확정 사실로 취급하면 안 된다.

## 이번에 고친 재현 결함

| 결함 | 입력 → 수정 전 실제 동작 | 수정·검증 |
| --- | --- | --- |
| 강조 문구를 지워도 되살아남 | 자동 옵션 문구가 있는 초안에 `highlights: []` → 변경 없음, 또는 사람이 쓴 강조를 지우면 자동 옵션 문구 복귀 | `lib/draftEdit.ts:86`에서 화면에 보인 값을 비교하고 빈 highlight 조각을 명시적 삭제 상태로 보관. 자동·사람 강조 두 경우 시험 |
| 원래 대표이미지 선택권 유실 | 상세 목록에 없는 대표 H를 상세 A로 교체 → 다음 편집 pool에서 H 사라짐, H 복원 거절 | `lib/draftEdit.ts:129`, `:142`에서 대표와 상세 전체 pool을 보관. 대표만 바꾸고 원래 대표를 재선택하는 시험 |
| 등록 입력과 옆 미리보기 불일치 | 승인 후 등록 패널에서 모델명·원산지·제목 변경 → 실제 create는 override를 쓰지만 iframe은 저장 초안 표시 | 등록 입력 전용 preview override를 연결. 빈 spec은 등록과 동일하게 기존 값을 유지하고, 공급사·확인된 이미지 목록도 동일 입력 사용. `app/api/v2/_lib/drafts.ts:292`, `ui/src/lib/review/RegisterPanel.svelte:57` |
| 최종 재조회로 미리보기 이후 HTML 변경 | create가 HTTPS 변환·열리지 않는 사진 제외·공급사 최신 이름을 적용 → 사용자에게 보인 HTML과 다를 수 있음 | prepare에서 사진을 먼저 확인하고 미리보기에 반영. preview SHA-256을 등록 요청에 포함하며 create 최종 HTML과 다르면 409. 저장 안 한 편집이 있거나 최신 preview 응답이 없으면 등록 차단. `lib/draftRender.ts:182`, `app/api/products/create/route.ts:677` |
| 초안 삭제 경로 없음 | 삭제 대신 반려(`dropped`)·다시 열기만 존재 | DELETE `/api/v2/drafts/{id}`는 `trashed`로 이동. POST `.../restore`는 검수 이력에 따라 `draft`/`ai_reviewed`로 복원. 승인 상태는 복원하지 않음. 상세에 삭제·복원 버튼, 목록에 휴지통 탭 |
| 복원 직후 예전 파일의 자동 승인 | 승인 파일이 `승인: 승인함`인 초안 삭제 → 복원 → 폴더 동기화 시 다시 승인됨 | `lib/approvalQueue.ts:242`에서 복원 전에 실제 초안ID가 같은 모든 승인 파일을 대기로 변경. 이름을 바꾼 파일·중복 파일도 검증. 휴지통 상태의 폴더 승인·반려를 무시 |
| 미확인 고시값 자동 생성 | 필수 `사용기한` 등의 근거가 없는데 그룹만 선택 → “상세페이지 참조” 자동 전송 | 모든 그룹의 상세명·required 보존, 개별 고시 입력·서버 최신 메타 대조. 미확인 필수값은 빈 칸으로 차단. 참조 문구는 실제 전송 사진 중 근거 사진을 사람이 선택해야 함 |
| 번호 없는 인증 유형도 거절 | 공식 메타 `dataType: NONE` 유형 선택 + 빈 코드 → 번호를 일률 요구 | 인증 dataType·required 보존. CODE만 번호 필수, NONE은 빈 코드 허용, 메타에 없는/타입 미확인 선택은 거절. `ui/src/lib/api/contract/productNotices.ts`, `create/route.ts:577` |
| 공급사 옵션 수를 판매 옵션 수로 오인 | 공급처 5가지 중 2가지만 선택 → 본문에 자동 “5가지 옵션” | `lib/draftRender.ts:137`에서 공급처 개수로 자동 생성한 문장을 구매자 강조에서 제외. 사용자가 직접 확인한 강조와 주의사항은 보존 |
| 무료배송 승인과 공급사 C의 혼동 | 공급처 배송비 C이면 `CHARGE_RECEIVED`, 사입은 공급처 입고비를 고객배송비처럼 한 번만 사용 | 중앙 CP-30 승인 FREE 정책에 따라 FREE/0으로 통일. 공급처 C도 판매자 원가로 처리하고 발주 시 선불 선택/정산 조건을 화면에 표시. 아래 배송 계산 계약 참조 |

휴지통은 `product_draft.status`의 새 값만 사용하며 새 칼럼·행 삭제가 없다. 조각·근거·검수 기록을 보존한다. 기본 목록·자동 저장에서 휴지통 초안을 되살리지 않으며, 휴지통 초안은 편집·승인·재생성 전에 복원해야 한다. `listed`는 이동하지 않는다. 같은 Node 프로세스의 진행 중 등록도 이동·편집·판정에서 보호한다. 이 잠금은 여러 서버 프로세스 사이의 분산 잠금은 아니다. `lib/productDraft.ts:588`의 상태 변경은 현재 상태를 조건으로 갱신하여 충돌을 거절한다. 과거 수동 등록이 초안에 `listed`를 기록하지 않았던 경우까지 외부 등록 이력을 역추적하는 것은 이번 보호 범위 밖이다.

현재 데스크톱은 Rust gateway가 옛 `/products/new` 링크를 새 검수 화면으로 전환한다. `app/products/page.tsx`·`DraftRow.tsx` 등에 옛 주소가 남았다는 이유만으로 현재 사용자에게 구형 폼이 보인다고 판단하면 안 된다. `rust/server/src/legacy.rs:28`에서 draftId는 `/v2/review/{id}`, 상품번호·market·keyword는 `/v2/review/new?origin=...&no=...&keyword=...`로 옮기며, `rust/server/src/lib.rs:281`에서 GET/HEAD에 실제 302 응답을 낸다. Svelte base는 `ui/svelte.config.js`의 `/v2`다. 기존 `legacy_pages_go_to_new_screens` fixture도 이 두 입력을 포함한다.

2026-10-09 현재 실행 중인 `127.0.0.1:3000`에 HEAD만 보내 다음 응답을 직접 확인했다. 운영 프로세스 시작·재기동이나 API 쓰기는 하지 않았다.

| 입력 경로 | 실제 응답 |
| --- | --- |
| `/products/new?draftId=supply%3A1%402026` | 302, Location `/v2/review/supply%3A1%402026` |
| `/products/new?no=5&market=supply&keyword=k` | 302, Location `/v2/review/new?origin=supply&no=5&keyword=k` |
| `/v2/review/new?origin=supply&no=5&keyword=k` | 200, `text/html; charset=utf-8` |

이는 라우팅과 SPA 문서 제공의 확인이며 해당 가상 초안ID·상품번호로 조회·생성·등록을 실행한 증거는 아니다. legacy 전환은 지정한 입력만 보존한다. 옛 price·category·target* 쿼리 전체를 복사하는 구조는 아니며 새 검수 경로는 저장 초안과 최신 공급 자료에서 등록 재료를 받는다.

Rust gateway를 거치지 않고 Next 서버에 직접 접속하는 개발용 경로에는 구형 `ProductRegistrar.tsx`가 남아 있다. 그 폼은 개별 고시 입력과 previewDigest를 보내지 않는다. 따라서 현재 데스크톱 동작과 분리된 미전환 경계이며 이 폼을 운영 등록기로 사용하면 안 된다. 현재 사용자 경로는 새 필수정보·미리보기 계약을 가진 `/v2/review`를 사용하므로 구형 폼 전체를 중복 구현하지 않았다.

## 공식 쿠팡 문서 대조

2026-10-09에 공개 개발자 포털을 직접 읽었다. [현재 개발자 포털](https://developers.coupangcorp.com/ko)에는 2026-10-06 v1 운영 종료 공지가 있으며, 이번 조회에서 기존 `/hc/ko/...` 검색 주소는 404였다. 아래 URL은 현재 경로다.

| 항목 | 공식 문서에서 확인한 규격 | 코드 판단 |
| --- | --- | --- |
| 상세 콘텐츠 | `items[].contents[]`의 `contentsType`에 HTML이 허용되고 세부 타입 TEXT가 존재. [상품 생성](https://developers.coupangcorp.com/ko/api/products/product-creation) | 현재 HTML/TEXT envelope는 이 범위에서 일치. 공식 예제의 TEXT/TEXT와 다르다는 이유로 잘못됐다고 단정할 수 없음 |
| 옵션 개수 | 한 상품의 items 최대 200. [상품 생성](https://developers.coupangcorp.com/ko/api/products/product-creation) | 서버 parser·`buildOptionItems`·UI 상한은 200 |
| 구성 수량 | `unitCount`는 상품 구성의 개별 단위 개수. [상품 생성](https://developers.coupangcorp.com/ko/api/products/product-creation) | 단일 수량은 perSale, 묶음은 아이템별 units를 전달. “상품당 주문 가능 건수”와 혼동하지 않도록 UI에서 구성 개수 표시 필요 |
| 고시 | 카테고리마다 고시 그룹·상세명·MANDATORY/OPTIONAL이 제공됨. [카테고리 메타정보](https://developers.coupangcorp.com/ko/api/categories/category-metadata-query) | 모든 그룹의 상세 필드·필수 여부를 UI로 전달. UI와 create가 공통 검증하며 실제 전송 전 최신 메타를 다시 조회 |
| 인증 | 카테고리 메타에 인증 유형별 `dataType`이 CODE 또는 NONE 등으로 제공됨. [카테고리 메타정보](https://developers.coupangcorp.com/ko/api/categories/category-metadata-query) | CODE의 번호 필수/NONE의 번호 불필요를 구분. 인증 대상 여부 자체를 자동 확정하지 않으며 기존 법무 확인·비대상 사유 게이트 유지 |

고시의 “상세페이지 참조” 자체는 공식 상품 생성 예제에도 등장한다. 따라서 그 문자열을 전송하는 것만으로 API 규격 위반이라고 보고하지 않는다. 문제는 실제 상세에 해당 사실이 있는지 확인하지 않은 자동 대입이다. 실제 카테고리 메타를 대조한 시험 상품 생성·Wing 노출 결과는 이번에 확인하지 않았으므로 “쿠팡 모든 양식에 완전히 일치”는 미입증이다.

조회 재료: Moli 검색 5회(Google 2·Brave 1·DuckDuckGo 2), 공식 URL 조회 6회. Google/Brave는 자동화 확인 화면, DuckDuckGo는 구 링크 또는 필요한 결과 없음이었다. 현재 공식 포털 홈 → API 목록 링크로 필요한 문서를 확인했다. 다운로드 원본 파일은 남기지 않았다.

## 고시·인증·배송의 구현 계약

### 카테고리별 고시와 근거

`app/api/products/prepare/route.ts:188`이 모든 그룹의 필드와 required를 전달하고, `ui/src/lib/review/RegisterPanel.svelte:408`에서 선택 그룹의 모든 필드를 표시한다. `noticeSuggestion`은 모델명·원산지·재질 등 알려진 사양만 제안한다. API 원문·비전 판독·사용자 입력의 신뢰도를 자동으로 같게 만들지는 않는다. 제목·사양을 바꾸면 제안값은 따라 바뀌고, 사람이 고친 칸·명시적으로 비운 칸은 보존한다.

재현 입력: 카테고리 메타의 `사용기한`이 필수인데 초안 spec에 값이 없음. 기대·수정 후: 빈 고시 칸과 등록 차단. 선택 항목은 빈 칸을 허용하며 전송에서 제외한다. 오래된 카테고리의 필드명·중복 필드는 서버가 거절한다. 카테고리를 다시 불러오면 이전 고시 입력을 자동 재사용하지 않는다.

“상세페이지 참조” 입력은 실제 전송 대상인 대표/상세사진 URL을 선택해 확인한 경우 허용한다. 사진을 제거하면 그 근거는 유효하지 않다. 서버는 해당 URL이 실제 전송 사진에 포함되는지 검사한다. 해당 사진 안에 고시 사실이 정말 있는지 OCR로 증명하는 기능은 아니며 사람이 확인해야 한다. 현재 참조 근거 UI는 사진을 대상으로 하고 텍스트 블록 위치는 다루지 않는다.

### 인증의 타입과 확인 범위

`ui/src/lib/api/contract/productNotices.ts`가 UI/서버의 유형 검증을 공유한다. CODE는 코드 필수, NONE은 번호 없이 전송하며, 유형이 카테고리 메타에 없거나 dataType을 알 수 없으면 차단한다. `required`는 원문으로 보존·표시한다. 인증번호를 입력하고 NOT_REQUIRED로 보내는 경로는 계속 차단한다. 인증의 진위·제품과 인증서의 동일성은 검증하지 않았다.

### 무료배송과 매입 방식별 비용

`lib/supplyCompare.ts`의 `shippingCostForSale`을 prepare·create·수량별 margin POST가 공유한다. 위탁은 해당 수량 공급처 배송비, 사입은 max(MOQ, 판매 수량) 매입의 입고비 중 판매 수량 몫 + 설정된 고객 출고비를 계산한다. 예: MOQ 10개, 공급 입고 3,000원, 고객 출고 3,000원 → 1개 구성 3,300원, 3개 구성 3,900원. 배송규칙을 모르면 마진·등록을 차단한다.

원본 배송규칙과 C 표시는 `source.shippingBasis`/`supplySide`에 보존하고, source.shippingFee는 고객 주문의 원가 배송비로 구분한다. 묶음 후보의 배송비는 서버가 계산해 내려주며, 판매가는 `단품가×N − 단품 배송비×N + N개 배송비`를 100원 단위 올림한다. 임의 수량 변경은 `/api/v2/register/margin`이 같은 helper로 계산한다. helper의 공식 차등·비례 구간 `tiers`도 POST 계약에 보존한다.

등록 화면의 원가 산식도 고객 무료배송·판매자 배송원가로 표시한다. C를 구매자 부담으로 설명하거나 묶음 배송비가 항상 한 번이고 이익이 반드시 개수에 비례한다고 표시하던 예전 문구를 제거했다. 사입 마진에 출고비가 아직 미반영이라는 과거 설명도 제거했다.

등록 직전 최신 공급규칙으로 모든 선택 수량을 다시 확인한다. 원가 장부가 상품 단위 단일값만 저장하므로 옵션/묶음별 원가와 배송비가 다르면 각각 최댓값을 기록하고 경고한다. 옵션별 주문 실원가 장부로의 확장은 남아 있다. 고객 무료배송 FREE/0과 공급처 C 선불 선택 조건을 화면에서 표시한다. 반품비는 여전히 공급처 반품비/고객 출고비를 사용하며 실제 판매자별 반품 택배 계약과의 대조는 하지 않았다.

## 판매 구성 연결과 검수 화면 변경

### 선택한 판매 구성을 상세 본문에 반영

`ui/src/lib/api/contract/saleComposition.ts`에 옵션명·구성 수량만 담는 공통 계약을 추가했다. `lib/detailPage.ts:129`는 이를 구매자용 **판매 구성 안내** 표로 렌더한다. 가격이나 공급처 전체 optionCount는 이 블록에 넣지 않으며 옵션명은 HTML 이스케이프한다. 기존 원문의 자동 optionCount 강조도 계속 제외한다.

`ui/src/lib/review/register.ts:188`의 `registrationSelection`이 미리보기와 실제 등록 요청에 같은 선택 키·옵션명·묶음 수량을 제공한다. 가격 산식은 기존 `bundleLines`를 공유한다. 등록 미리보기는 빈 선택·잘못된 수량·중복을 거절하고, 선택 옵션·묶음·공통 수량 변경은 미리보기 요청과 HTML 지문을 바꾼다. 해당 미리보기가 끝나기 전에는 등록 버튼이 활성화되지 않는다.

`app/api/products/create/route.ts`는 클라이언트의 구성 본문을 받지 않는다. 최신 공급처 옵션으로 `buildOptionItems` 검증을 통과한 아이템의 label·units에서 구성 안내를 다시 만들고, 초안의 병합·사진 확인을 마친 입력에 이 안내를 더해 같은 HTML 렌더러를 호출한다. 옵션 없는 단일 상품은 검증된 공통 색상·한 건 수량, 옵션 없는 묶음은 검증된 각 묶음 수량을 사용한다. 최종 지문이 미리보기와 다르면 전송 전에 거절한다.

재현 입력: 공급 원문 5색상 중 블랙·화이트만 선택하고 각각 1개·3개 묶음 등록. 결과: 구성 안내는 4행이며 미선택 3색상과 “5가지 옵션”은 자동 안내에 들어가지 않는다. 선택 해제·수량 변경 시 지문이 달라지고, 서버 검증 아이템으로 만든 최종 HTML과 미리보기 HTML은 일치한다. 공급자가 옵션명을 바꾸면 기존 `buildOptionItems`의 키·이름 대조에서 거절한다.

### 실제 검수 화면 정리

`ui/src/routes/review/[draftId]/+page.svelte`에서 승인 전 내용 편집을 긴 소싱·시장 근거보다 앞에 놓았다. 승인 후 내용 편집은 접힌 상태를 유지하고, 소싱·가격 근거·검색태그·처리 기록은 기본 접힌 네이티브 `details`로 옮겼다. AI 재검증·차단·주의와 가격 요약은 계속 표시한다. `summary`의 키보드 포커스도 표시한다. 이는 실제 검수 화면의 소규모 변경이며 별도 목업이나 전면 디자인 교체가 아니다.

실제 Svelte 검수 화면을 개발용 mock 서버에서 실행해 23항목을 확인했다. 요약 입력→저장 전 미리보기→저장, 삭제 확인의 Escape 취소·포커스 복귀, 휴지통→복원→재승인, 옵션 전체 해제 차단, 두 색상과 1/3개 묶음 구성, 선택 해제 후 본문·지문 변경을 확인했다. 1440/390/320px에서 페이지 가로 넘침이 없다. 이 과정에서 좁은 화면의 이전/다음 배치와 긴 판매가 일괄 적용 버튼을 수정했다.

`ui/dev/mock-drafts.ts`는 예시 입력과 인메모리 상태를 유지하면서 미리보기 HTML만 운영의 순수 `buildDetailHtml` 함수를 공유한다. 예시 사진은 로컬 SVG다. 운영 API를 연결하거나 최종 등록 요청을 보내지 않았으며, 실제 Wing 등록 검증으로 세지 않는다. [재현 스크립트](../../scripts/verify-review-ui.mjs), [브라우저 결과](review-ui/verification.json), [편집 화면](review-ui/editor-desktop.png), [등록 화면](review-ui/registration-desktop.png).

## 남은 계약과 실행 가능한 후속 수정

### 정교한 상세 생성과 편집 범위 확장

원본 사진·사양에 미판매 구성이 남거나 LLM 한 줄 소개·사람이 작성한 강조가 판매 구성과 다를 가능성은 남는다. 현재 구성 안내는 선택 아이템과 일치하지만 사진 속 문구까지 OCR로 증명하지 않는다. 등록 화면에 원본 사진·소개·사양의 미판매 색상·구성을 확인하라는 안내를 표시했다. 옵션별로 다른 사양을 공통 사양과 구분하고, 사진 속 구성 사실을 구조화된 판매 구성과 대조하는 기능은 후속 범위다.

현재 고정 HTML을 단순히 더 긴 LLM 문장으로 채우면 사실 근거가 늘지 않는다. 제품 사실 저장소(API 값·판독 값·출처 이미지·사용자 확인값)를 기반으로 제목, 장점, 구성, 사용법, 규격, 주의사항의 블록을 작성하도록 확장해야 한다. 문장 제안은 사실 ID를 참조하고 근거 없는 항목은 생성하지 않는다. 옵션·구성 안내는 판매 구성에서 계산한다.

다음 UI 확장 제안은 미구현이다: 같은 초안에서 `내용 편집 → 판매 구성 → 쿠팡 필수정보 → 최종 확인`을 단계별로 접고 펼치고, 미리보기 블록 선택과 편집 칸을 연결하는 방식이다. 현재 사진은 클릭 순서가 본문 순서여서 중간 사진을 옮기려면 선택을 해제·재선택해야 한다. 요약·강조·개별 사양 삭제는 지원하지만, 별도 순서 이동 버튼이나 고정 배송 안내·사양표 등 레이아웃 블록 전체 삭제/재배치는 아직 없다. 필수 고지를 선택 삭제 가능한 일반 블록과 혼동하지 않아야 한다.

## 저장된 상품 매칭·예측 근거 재검증 (2026-10-09 추가)

운영 DB `C:/Users/ddolm/AppData/Roaming/카이브라 AI/data/sourcing.db`의 `product_match #1407`을 읽기 전용으로 조회했다. 공급 제목은 `[ABC0339] 공학용계산기 전자계산기 계산기 한국당일발송`, 원가 2,900원이다. 과거 `matched` 대상은 `카시오 공학용계산기 FX-991CW 전자계산기 본사직영 스토어`, 상품가 39,040원이며 저장 마진율은 약 70.8%였다. 예측 통계는 6건인데 `predicted_samples`에는 카시오 계열 표본 3건만 남아 있었다. 이 행의 판매 이익을 검증한 것은 아니다.

### 재현과 변경

| 입력 → 기대 | 기존 실제 동작 | 현재 코드의 결과·근거 |
| --- | --- | --- |
| #1407의 저장 `matched` → 현재 모델번호·기능·수량 기준으로 재검증 | 읽기 어댑터가 과거 `verdict`를 믿어 오래된 고마진을 다시 계산 | `lib/storedProductEvidence.ts:71`이 `matchSignal`을 호출한다. `skuList.ts:83`, `skus.ts:288`, `marketEvidence.ts:109`에 연결. 동일상품 연결 제거, 판매가·마진·EXACT 모두 null, 판단 보류 |
| 저장 예측 N=6, 표본 3개 → 전체 통계 재현 불가 표시 | 저장 중앙값·전체 N을 재사용하고 일부 표본을 전체 근거처럼 표시 | 전체 N이 없거나 저장 표본이 부족하면 예전 예측가를 사용하지 않는다. 충분한 표본만 현 `priceBand`로 수량·모델·중복·이상치를 다시 걸러 중앙값·배송 포함 합계·리뷰 수를 계산 |
| 같은 SKU의 오래된 matched 뒤 최신 no_match → 최신 실패 유지 | `latestMatchedProducts`가 가격 있는 행만 먼저 거른 뒤 최신행을 선택하여 과거 성공 부활 | `lib/db.ts:1375`에서 시장:상품번호별 최신행을 먼저 고른 뒤 가격 조건을 적용. `productByNo:1822`도 같은 날짜는 id 내림차순으로 최신순 보장 |
| 동일 SKU 여러 과거 matched → 한 개의 현재 검증 결과 | 키워드 상세는 모든 과거 matched 행을 COUNT | `keywordDetail.ts:193`의 `storedSameSkuCount`가 시장:상품번호별 최신행만 현 대조 기준으로 센다 |
| 같은 번호의 도매꾹·도매매 초안과 최신 휴지통 초안 → 시장별 정상 초안 연결 | 전체 SKU 라우트가 번호만 키로 쓰고 휴지통을 포함 | `skus.ts:185`의 `readSkuDrafts`를 전체 목록도 공유. `sourcing/skus/route.ts:44`에서 `source:no`로 연결하고 휴지통 제외 |
| 옛 초안 원가 5,000 + 공급 C배송 3,000, 저장 실질원가 5,000 → 무료배송 판매 원가 8,000 | 검수 화면이 옛 `supplyCost`와 저장 마진율을 그대로 표시 | `drafts.ts:159`가 `evidence.cost.unit + shipFee`를 재구성(S만 배송비 0). 검수 목록·상세 판정과 표시 마진을 현재 계산으로 맞춤. 등록 준비는 최신 공급 상세 원가가 우선 |

수정 소스의 `buildSkuList`에 운영 #1407 한 행을 직접 넣은 읽기 전용 확인 결과는 `price=null`, `margin=null`, `route=null`, `judgement=판단 보류`였다. 사유에는 모델·규격 연결 탈락과 `6건 중 3건만 저장`을 모두 담는다. 이는 수정된 함수의 실제 실행 확인이며 현재 데스크톱 운영 프로세스가 새 코드를 적재했다는 뜻은 아니다. 운영 행은 갱신하지 않았다.

SKU 상세·매입 방식 비교·초안 시장표도 같은 helper로 검증한 판매처만 보여준다. 최신 연결이 탈락하면 과거의 성공 연결을 대신 고르지 않는다. 일부 표본으로 전체 범위·표본 수를 표시하지 않으며, 잘린 근거는 다시 대조해야 한다. 예전 `verdict_note`의 확정 짝·추천 문구도 현재 판정에 다시 붙이지 않는다.

새 초안은 공급 원제목을 `evidence.sourceTitle`에 보존한다. 옛 초안에는 원제목이 없을 수 있어 저장된 편집 제목으로 검증한다. 원가 분해가 없는 옛 초안은 누락 배송비를 복구할 근거가 없다. 잘린 표본의 원래 전체 결과, 사진 동일성, 실제 거래가격도 저장 통계만으로 복구하거나 입증할 수 없다. 현재 판매가 계산의 금액 조건·리뷰 조건은 유지했으며 현 가격의 실제 거래 완료를 의미하지 않는다.

## 검증과 재료 정리

- `node --test --experimental-strip-types tests/draftEdit.test.ts tests/draftRender.test.ts tests/productDraft.test.ts tests/v2Register.test.ts`: 60 통과, 0 실패. 새 결함 재현·휴지통 복원·등록 이력 보호·HTML 입력 일치와 지문 차이·고시·인증을 포함한다.
- `node --test --experimental-strip-types tests/registerMarginRoute.test.ts`: 2 통과, 0 실패. 실제 계산 POST 경로의 MOQ 입고비 배분·출고비와 수량별 배송 미확인 차단을 확인했다.
- `cd ui; node --test tests/review.test.ts`: 18 통과, 0 실패.
- `cd ui; npm run check`: Svelte 검사 오류 0, 경고 0.
- 저장 근거 수정 후 `node --test --experimental-strip-types tests/storedProductEvidence.test.ts tests/draftEdit.test.ts tests/v2Register.test.ts tests/marketEvidence.test.ts tests/v2Skus.test.ts tests/v2Adapters.test.ts`: 65 통과, 0 실패. #1407 재현, 전체 표본 재검증, 잘린 표본 보류, 최신 실패 우선, 시장별 초안·휴지통, 옛 C배송 원가를 확인했다. 신규 저장 근거 SQL 시험은 메모리 DB, 기존 어댑터 통합 시험은 각 시험 전용 임시 DB만 사용했다.
- 판매 구성 연결 후 `node --test --experimental-strip-types tests/draftEdit.test.ts tests/draftRender.test.ts tests/createGate.test.ts ui/tests/review.test.ts`: 71 통과, 0 실패. 원문 5옵션 중 2선택·1/3개 묶음, 선택 해제·수량 변경의 지문 차이, 검증 아이템과 미리보기 HTML 일치, 단일 공통 수량, 빈 구성·중복 거절과 HTML 이스케이프를 확인했다. 실제 쿠팡 쓰기 라우트를 호출한 시험은 아니다.
- 판매 조건 분리까지 반영한 통합 검증: Node 전체 792/792, UI 전체 80/80, `tsc --noEmit --incremental false` 종료 0. 공유 렌더러의 엄격한 인덱스 타입 수정 뒤 이미지/렌더링 관련 25개 재검증 통과. 최종 Svelte 오류 0·경고 0. Vite 설정 로더의 별도 향후 호환성 안내와 상세 실행 범위는 `validation.md`에 기록했다.
- 운영 데이터 복사·외부 상품 쓰기·실등록·커밋·배포는 실행하지 않았다. 시험이 만든 임시 DB 폴더는 기존 test.after 정리 경로에서 삭제됐다. 별도 다운로드·복제 빌드 폴더는 만들지 않았다. 시험 임시 폴더가 확보한 용량은 별도로 계측하지 않았다.
