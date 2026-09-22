/**
 * 키워드 소속(상위›중위)의 출처 → 화면 말.
 * 서버(lib/db.ts 카테고리 집계)와 화면(키워드 표 툴팁)이 **같은 말**을 쓰도록 여기 한 곳에 둔다.
 * lib/db.ts 는 sqlite 를 import 하는 서버 전용 모듈이라 화면 컴포넌트가 직접 가져올 수 없다.
 */
export const LINEAGE_SOURCE_LABEL = {
  "coupang-predict": "쿠팡 판정",
  seed: "수집 계보",
  datalab: "데이터랩 분야",
} as const;

export type LineageSource = keyof typeof LINEAGE_SOURCE_LABEL;

export function lineageLabel(source: string | null | undefined): string | null {
  return source && source in LINEAGE_SOURCE_LABEL ? LINEAGE_SOURCE_LABEL[source as LineageSource] : null;
}
