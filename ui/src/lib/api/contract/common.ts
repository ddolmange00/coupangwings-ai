/**
 * `/api/v2` 계약 — 화면(Svelte)·Rust 서버·Node 어댑터가 **같은 모양**을 본다. 정본은 이 폴더다.
 *
 * 파일별 소유(같은 파일 동시 수정 금지):
 *   common.ts · session.ts · status.ts  — lead
 *   keywords.ts                          — Rust 네이티브 API 작업자 (#9 트리 · #10 키워드 표 · #13 ★/숨김)
 *   keywordDetail.ts                     — Node 어댑터 작업자 (#8 수집 · #11 검색 · #12 상세 · #14 SKU · #15 조회 · #16 대조)
 * 번호(#N)는 ui/README.md A-7 Rust API 목록의 번호다.
 *
 * 공통 규칙(ui/README.md A-7 원칙):
 *   ① GET 은 부작용 0 ② 화면 첫 진입은 집계 엔드포인트 1회 ③ 응답마다 asOf·실패 reason
 *   ④ 1분 넘는 작업은 jobId 즉시 반환 + #5 SSE 진행 ⑤ 키 값은 어떤 응답에도 없음.
 *   JSON 키는 camelCase. 없는 값은 null(0·"" 로 채우지 않는다) — 화면이 "—" + 사유로 보여준다.
 */

/** 실패 응답 — 사람이 읽을 사유 문장을 반드시 싣는다. 빈 성공으로 숨기지 않는다. */
export interface Fail {
  ok: false;
  reason: string;
}

/** 성공 응답의 공통 머리. asOf = 이 값이 확인된 시각(ISO). 저장분이면 저장 시각, 방금 조회면 지금. */
export interface OkHead {
  ok: true;
  asOf: string;
}

export type Res<T> = (OkHead & T) | Fail;
