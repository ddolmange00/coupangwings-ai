import type { Metadata } from "next";
import Link from "next/link";
import { HOME, SECTIONS, TAIL, resolveStatus } from "@/lib/nav";
import { has } from "@/lib/env";
import { AutoRefresh } from "./RefreshControls";
import NavLink from "./NavLink";
import "./globals.css";

export const metadata: Metadata = {
  title: "카이브라 AI",
  description: "쿠팡 셀러 운영 자동화",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="min-h-full bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
        <div className="flex min-h-screen">
          <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-neutral-200 bg-white px-3 pb-4 md:flex dark:border-neutral-800 dark:bg-neutral-900">
            {/* macOS 신호등 버튼 자리 확보 + 이 영역을 잡고 창을 옮길 수 있게 한다.
                (Electron titleBarStyle: hiddenInset 이라 콘텐츠가 버튼과 겹친다) */}
            <div
              className="h-9 shrink-0"
              style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
            />
            <Link
              href="/"
              className="mb-5 flex items-center gap-2 px-2 font-semibold tracking-tight"
            >
              <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-md bg-white ring-1 ring-neutral-200 dark:ring-neutral-700">
                {/* 앱 아이콘과 동일한 로켓 심볼 (electron/icon.svg) */}
                <svg viewBox="212 212 600 600" className="size-6" aria-hidden>
                  <g transform="translate(512,512) rotate(45)">
                    <path d="M 0,236 C -46,300 -20,360 0,404 C 20,360 46,300 0,236 Z" fill="#ff8a3d" />
                    <path d="M 0,252 C -26,296 -12,336 0,366 C 12,336 26,296 0,252 Z" fill="#ffc24d" />
                    <path d="M -78,60 C -150,120 -172,208 -160,252 C -118,224 -84,196 -64,150 Z" fill="#2f9fce" />
                    <path d="M 78,60 C 150,120 172,208 160,252 C 118,224 84,196 64,150 Z" fill="#2f9fce" />
                    <path d="M 0,-316 C 76,-232 108,-120 108,-8 C 108,90 84,166 60,206 L -60,206 C -84,166 -108,90 -108,-8 C -108,-120 -76,-232 0,-316 Z" fill="#55c8ef" />
                    <path d="M -52,206 L 52,206 L 40,240 L -40,240 Z" fill="#2f9fce" />
                    <circle cx="0" cy="-44" r="72" fill="#2f9fce" />
                    <circle cx="0" cy="-44" r="50" fill="#ffffff" />
                  </g>
                </svg>
              </span>
              카이브라 <span className="text-blue-600 dark:text-blue-400">AI</span>
            </Link>

            <nav className="flex-1 space-y-4 overflow-y-auto text-sm">
              <NavLink href={HOME.href} label={HOME.label} />

              {SECTIONS.map((sec) => (
                <div key={sec.title}>
                  <div className="mb-1 flex items-baseline justify-between px-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                      {sec.title}
                    </span>
                    <span className="text-[10px] text-neutral-400">{sec.cadence}</span>
                  </div>
                  <div className="space-y-0.5">
                    {sec.pages.map((p) => (
                      <NavLink
                        key={p.href}
                        href={p.href}
                        label={p.label}
                        dim={resolveStatus(p, has) !== "live"}
                      />
                    ))}
                  </div>
                </div>
              ))}

              <div className="border-t border-neutral-200 pt-3 dark:border-neutral-800">
                {TAIL.map((p) => (
                  <NavLink
                    key={p.href}
                    href={p.href}
                    label={p.label}
                    dim={resolveStatus(p, has) !== "live"}
                  />
                ))}
              </div>
            </nav>

            <span className="mt-3 self-start rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-400">
              프로토타입
            </span>
          </aside>

          <div className="min-w-0 flex-1">
            {/* 사이드바가 없는 좁은 폭에서도 신호등 버튼과 겹치지 않게 */}
            <div
              className="h-9 bg-white md:hidden dark:bg-neutral-900"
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
            {/* 앱을 켜면 소싱 수집을 세션당 1회 걸어둔다(스케줄러 불채용 — 온디맨드) */}
            <AutoRefresh />
            <main className="mx-auto w-full max-w-5xl px-6 py-8">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
