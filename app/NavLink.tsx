"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { ICONS } from "./Icons";

/**
 * 사이드바 링크 — **클릭 즉시** 반응한다.
 *
 * 🔴 문제: 소싱 탐색기는 서버 렌더가 무거워서 눌러도 한참 아무 일도 안 일어난 것처럼
 *    보였다(대표님 실측 "26초 무반응"). 사용자는 앱이 죽은 줄 안다.
 * 해결 2단: ①현재 위치를 굵게(active) ②이동 중이면 스피너(useLinkStatus.pending).
 *    route 단 `loading.tsx` 와 함께 "눌렀다 → 바로 뭔가 바뀐다"를 보장한다.
 */
function Pending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-label="이동 중"
      className="ml-auto size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-neutral-300 border-t-neutral-600 dark:border-neutral-600 dark:border-t-neutral-200"
    />
  );
}

export default function NavLink({
  href,
  label,
  dim,
}: {
  href: string;
  label: string;
  dim?: boolean;
}) {
  const pathname = usePathname();
  const Icon = ICONS[href];
  // 하위 경로(/sourcing/키워드)도 그 섹션이 활성으로 보여야 한다
  const active = href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <Link
      href={href}
      className={`flex items-center gap-2 rounded-md px-2 py-1.5 transition ${
        active
          ? "bg-neutral-100 font-medium text-neutral-900 dark:bg-neutral-800 dark:text-white"
          : dim
            ? "text-neutral-400 hover:bg-neutral-100 dark:text-neutral-500 dark:hover:bg-neutral-800"
            : "text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800"
      }`}
    >
      {Icon ? (
        <Icon className={`size-[18px] shrink-0 ${dim && !active ? "opacity-60" : ""}`} />
      ) : (
        <span aria-hidden className="size-[18px] shrink-0" />
      )}
      {label}
      <Pending />
    </Link>
  );
}
