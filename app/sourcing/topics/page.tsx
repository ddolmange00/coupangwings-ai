import { redirect } from "next/navigation";

/**
 * 주제 탐색은 키워드 검색 탭의 "카테고리 탐색"으로 통합됐다(대표님 2026-08-26).
 * 북마크·구 링크가 죽지 않게 리다이렉트만 남긴다.
 */
export default function SourcingTopics() {
  redirect("/sourcing/keywords");
}
