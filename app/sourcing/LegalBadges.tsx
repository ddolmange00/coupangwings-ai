import {
  LEVEL_ICON,
  LEVEL_NAME,
  LEVEL_STYLE,
  type GateVerdict,
} from "@/lib/legalGateView";

/**
 * 합법성 배지 — **판정 순서 1번**(SOURCING-REPORT §7 P1-4).
 *
 * 🔴 마진이 아무리 좋아도 못 파는 물건이면 소싱이 무의미하다. 그래서 수요·경쟁·마진보다
 *    위에 온다. 근거 조문과 형량을 함께 띄우는 이유는, 경고만 있고 근거가 없으면
 *    셀러가 스스로 판단할 수 없기 때문이다.
 */
export default function LegalBadges({
  verdict,
  compact = false,
}: {
  verdict: GateVerdict;
  /** 카드용 — 배지만 한 줄로 */
  compact?: boolean;
}) {
  if (verdict.reason) {
    return (
      <p className="text-[11px] text-amber-700 dark:text-amber-400">{verdict.reason}</p>
    );
  }
  if (verdict.hits.length === 0) {
    if (compact) return null;
    return (
      <p className="text-[11px] text-neutral-500">
        규칙표에 걸린 항목이 없습니다 — <strong>안전하다는 뜻은 아닙니다</strong>(블랙리스트
        방식이라 목록에 없는 규제는 잡지 못합니다).
      </p>
    );
  }

  if (compact) {
    return (
      <div className="flex flex-wrap gap-1">
        {verdict.hits.map((h) => (
          <span
            key={h.id}
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${LEVEL_STYLE[h.level]}`}
            title={`${h.detail}\n\n→ ${h.action}\n(걸린 근거: ${h.matchedOn})`}
          >
            {LEVEL_ICON[h.level]} {LEVEL_NAME[h.level]}
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {verdict.hits.map((h) => (
        <div
          key={h.id}
          className={`rounded-lg px-3 py-2 ${LEVEL_STYLE[h.level]}`}
        >
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-sm font-semibold">
              {LEVEL_ICON[h.level]} {h.label}
            </span>
            <span className="text-[11px] opacity-70">걸린 근거: {h.matchedOn}</span>
          </div>
          {/* 조문·형량을 그대로 — 셀러가 스스로 판단할 수 있어야 한다 */}
          <p className="mt-1 text-[11px] leading-relaxed">{h.detail}</p>
          <p className="mt-1 text-[11px] font-medium">→ {h.action}</p>
        </div>
      ))}
    </div>
  );
}
