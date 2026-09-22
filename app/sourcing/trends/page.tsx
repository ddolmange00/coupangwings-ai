import { redirect } from "next/navigation";

/**
 * 인기·추세는 오늘 추천의 키워드 근거로 통합됐다.
 * 예전 북마크/딥링크만 살리고 별도 화면은 더 이상 유지하지 않는다.
 */
export default function SourcingTrends() {
  redirect("/sourcing");
}
