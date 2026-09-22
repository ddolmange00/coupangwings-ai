import type { Metadata } from "next";
import Link from "next/link";
import { HOME, SECTIONS, TAIL, resolveStatus, type PageSpec } from "@/lib/nav";
import { has } from "@/lib/env";
import { AutoRefresh } from "./RefreshControls";
import Sidebar from "./Sidebar";
import "./globals.css";

export const metadata: Metadata = {
  title: "DDOL X 윙스",
  description: "쿠팡 셀러 운영 자동화",
};

/** env 판정을 서버에서 끝내고 직렬화 가능한 모양으로 넘긴다 — 클라이언트 사이드바용 */
function toPage(p: PageSpec) {
  return { href: p.href, label: p.label, dim: resolveStatus(p, has) !== "live" };
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="ko"
      className="h-full antialiased"
      data-platform={process.env.KAIBRA_PLATFORM ?? process.platform}
    >
      <body className="min-h-full bg-[var(--background)] text-[var(--foreground)] dark:bg-neutral-950 dark:text-neutral-100">
        <div className="flex min-h-screen">
          <Sidebar
            home={toPage(HOME)}
            sections={SECTIONS.map((s) => ({
              title: s.title,
              cadence: s.cadence,
              pages: s.pages.map(toPage),
            }))}
            tail={TAIL.map(toPage)}
          />

          <div className="min-w-0 flex-1">
            {/* 사이드바가 없는 좁은 폭에서도 신호등 버튼과 겹치지 않게 */}
            <div
              className="desktop-title-spacer h-9 bg-white md:hidden dark:bg-neutral-900"
              style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
            />
            <nav className="flex gap-1 overflow-x-auto border-b border-neutral-200 bg-white px-4 py-2 text-sm md:hidden dark:border-neutral-800 dark:bg-neutral-900">
              {[HOME, ...SECTIONS.flatMap((s) => s.pages), ...TAIL].map((p) => (
                <Link
                  key={p.href}
                  href={p.href}
                  className="shrink-0 rounded-md px-2.5 py-1 text-neutral-600 dark:text-neutral-400"
                >
                  {p.label}
                </Link>
              ))}
            </nav>
            {/* 명시적으로 시작한 소싱 수집의 진행 상태만 전역에서 이어서 보여준다. */}
            <AutoRefresh />
            <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
