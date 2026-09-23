/**
 * DDOL X 윙스 브랜드 마크 — 날개(깃 세 가닥)를 딥 틸 사각에 담았다.
 * 🔴 app/icon.svg(파비콘·바탕화면 아이콘의 원본)와 **같은 도형**이다. 한쪽을 고치면 다른 쪽도 고친다.
 */
export default function BrandMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 512 512"
      width={size}
      height={size}
      className={`shrink-0 ${className}`}
      role="img"
      aria-label="DDOL X 윙스"
    >
      <defs>
        <linearGradient id="ddolx-mark-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#138A80" />
          <stop offset="1" stopColor="#0B5F58" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill="url(#ddolx-mark-bg)" />
      <g fill="none" strokeLinecap="round">
        <path d="M178 366 L303 154" stroke="#FFFFFF" strokeWidth="50" />
        <path d="M178 366 L352 232" stroke="#D5F7F1" strokeWidth="50" />
        <path d="M178 366 L350 312" stroke="#8FE3D5" strokeWidth="50" />
      </g>
    </svg>
  );
}

/** 마크 + 워드마크. 사이드바·첫 화면이 같은 모양을 쓴다. */
export function BrandLockup({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <BrandMark size={size} />
      <span className="whitespace-nowrap font-semibold tracking-tight text-[var(--foreground)]">
        <span className="font-extrabold tracking-[0.06em]">DDOL X</span>{" "}
        <span className="text-[var(--accent)]">윙스</span>
      </span>
    </span>
  );
}
