---
type: handoff
from: orca/control 설계 세션 (2026-09-02)
to: 쿠팡윙스 작업 세션
status: 대표님 승인됨 (워크플로 변경)
---

# 쿠팡 상세페이지 검수 워크플로 도입 — 전달

> **상태 갱신 (2026-09-03)** — 아래 "왜 지금 이게 안 되는가" 전제는 **낡았다.**
> 초안 저장 테이블(`product_draft`)과 status 게이트는 완료됐고(`lib/productDraft.ts`),
> 등록 API 도 초안을 읽는다. 남은 것은 **승인 게이트 fail-closed**(승인 안 한 초안이 아직 통과한다)와
> 검수 표면이다. 현행 인수인계 = [HANDOFF-sourcing-automation.md](HANDOFF-sourcing-automation.md).

## 대표님 결정 (승인됨)

상품 등록 흐름을 바꾼다:

```
[현재]  AI가 상세페이지 생성 → 즉시 쿠팡 등록
[변경]  AI가 상세페이지 생성 → 초안 저장 → 대표님 검수 → 승인분만 쿠팡 등록
```

대표님 역할 = 상세페이지 **검수**(승인/반려/코멘트) + 주문 **승인**. 자동 등록 없음.

## 왜 지금 이게 안 되는가 (실측, 2026-09-02)

`buildDetailHtml()` 호출부 3곳이 **전부 저장 없이 즉석 생성**이다:
- `app/api/products/create/route.ts:338`
- `app/api/products/prepare/route.ts:126`
- `app/products/new/ProductRegistrar.tsx:282`

`sourcing.db` 17개 테이블 전수 확인 결과, 생성된 상세페이지 초안이나 검수 상태를 담는
테이블이 **없다**. 즉 검수할 대상 자체가 어디에도 저장되지 않는다. → 저장소 신설이 선행.

## 필요한 작업 (쿠팡 세션이 구현)

1. **초안 저장 테이블 신설** (sourcing.db 또는 별도 파일)
   - 최소 컬럼: `draft_id, product_key, title, detail_html, spec_json, created_at,
     status(pending|approved|rejected), reviewed_at, reviewer_note`
   - `buildDetailHtml()` 결과를 즉시 등록하지 말고 이 테이블에 `status=pending`으로 저장

2. **검수 상태 테이블** (또는 위 테이블의 status 컬럼으로 통합)
   - 판정 = approved / rejected / (코멘트)
   - **재검수 가능**하게: 반려된 초안을 AI가 고쳐 다시 pending으로

3. **등록 게이트 변경**
   - 쿠팡 실제 등록은 `status=approved`인 초안만 통과
   - 승인 안 된 초안은 등록 경로에서 fail-closed

4. **중앙 관제 연동 지점** (orca/control 쪽에서 읽음 — 지금 만들 필요 없음, 계약만 맞춰둘 것)
   - 검수 대기 목록을 GET으로 노출할 수 있게 (읽기 전용)
   - 승인 판정 결과를 append-only로 남길 것 (누가 언제 무엇을 승인/반려했는지)

## 경계 (건드리지 말 것)

- 기존 상품 생성 로직 자체는 유지 — **저장 단계 삽입 + 등록 게이트만** 추가
- 주문 승인 UI는 이미 있음(`app/orders/ApprovalRow.tsx`) — 이건 나중에 중앙 큐로 연결
- 인증 없음(middleware 부재) 상태이므로, 이 앱을 외부(funnel)에 노출하지 말 것

## 참고

전체 중앙 관제 설계 = `orca/control/DESIGN.md` §6(승인·kill switch).
상세페이지 초안 저장소는 그 설계의 "승인 큐 선행 작업"으로 명시돼 있음.
