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
function Pending({ collapsed }: { collapsed?: boolean }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-label="이동 중"
      className={`size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-neutral-300 border-t-neutral-600 dark:border-neutral-600 dark:border-t-neutral-200 ${
        collapsed ? "absolute right-0.5 top-0.5" : "ml-auto"
      }`}
    />
  );
}

/**
 * 활성 판정 — 최장 접두 일치.
 * 🔴 `pathname.startsWith(href)` 만 쓰면 /products/new 에서 "내 상품"(/products)과
 *    "상품 등록기"(/products/new)가 **동시에** 켜졌다(대표님 실측 스크린샷).
 *    형제 href 목록을 받아, 일치하는 것 중 **가장 긴 경로 하나만** 활성으로 켠다.
 */
function isActive(pathname: string, href: string, siblings: string[]): boolean {
  const matches = (h: string) =>
    h === "/" ? pathname === "/" : pathname === h || pathname.startsWith(`${h}/`);
  if (!matches(href)) return false;
  return !siblings.some((s) => s !== href && s.length > href.length && matches(s));
}

export default function NavLink({
  href,
  label,
  dim,
  collapsed,
  siblings = [],
}: {
  href: string;
  label: string;
  dim?: boolean;
  /** 접힌 사이드바 — 아이콘만 보이고 라벨은 툴팁으로 */
  collapsed?: boolean;
  /** 사이드바 전체 href 목록 — 최장 접두 일치 판정용 */
  siblings?: string[];
}) {
  const pathname = usePathname();
  const Icon = ICONS[href];
  const active = isActive(pathname, href, siblings);

  return (
    <Link
      href={href}
      title={collapsed ? label : undefined}
      aria-current={active ? "page" : undefined}
      className={`relative flex items-center gap-2 rounded-md px-2 py-1.5 transition ${
        collapsed ? "justify-center" : ""
      } ${
        active
          ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-hover)] dark:bg-teal-950/50 dark:text-teal-300"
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
      {!collapsed && label}
      <Pending collapsed={collapsed} />
    </Link>
  );
}
