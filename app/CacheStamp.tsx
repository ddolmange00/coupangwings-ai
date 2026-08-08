import { fetchedLabel } from "@/lib/coupangCache";
import { RefreshButton } from "./RefreshControls";

/**
 * "언제 적 데이터인가" + 그 화면만 다시 불러오는 버튼.
 *
 * 🔴 캐시된 값을 보여주면서 기준 시각을 숨기면, 셀러는 30분 전 주문 수를 지금 값으로
 *    믿는다(CLAUDE.md §3.4 — 침묵 금지). 그래서 라벨과 버튼을 한 묶음으로 둔다.
 *
 * 서버 컴포넌트다 — 부모가 데이터를 await 한 **뒤에** 렌더되므로 이 시점엔 캐시가 차 있다.
 */
export default function CacheStamp({ scope }: { scope: string }) {
  const label = fetchedLabel(scope);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-neutral-500">{label ?? "방금 조회"}</span>
      <RefreshButton mode="coupang" scope={scope} />
    </div>
  );
}
