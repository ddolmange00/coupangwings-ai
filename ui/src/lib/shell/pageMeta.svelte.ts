/**
 * 상단 바가 그리는 화면 이름·기준 시각(as-of). 화면마다 자기 값을 넣는다(S0 완료 조건 ④ "모든 화면 머리에 기준 시각").
 * asOf = 이 화면 자료가 확인된 시각(응답의 asOf). 자료를 부르지 않는 화면은 null 과 그 사유를 넣는다.
 */
export const pageMeta = $state({
  title: "",
  asOf: null as string | null,
  /** asOf 가 null 인 사유 — 상단 바 툴팁과 화면 읽기 글에 쓴다 */
  asOfNote: "",
});

export function setPage(title: string, asOf: string | null, asOfNote = ""): void {
  pageMeta.title = title;
  pageMeta.asOf = asOf;
  pageMeta.asOfNote = asOfNote;
}
