import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { HOME, SECTIONS, TAIL, resolveStatus, type PageSpec } from "@/lib/nav";
import { has } from "@/lib/env";
import { WORKER_COOKIE, recentWorkers, workerNameFromCookie } from "@/lib/worker";
import { AutoRefresh } from "./RefreshControls";
import Sidebar from "./Sidebar";
import { NameGate, WorkerBadge } from "./WorkerName";
import "./globals.css";

export const metadata: Metadata = {
  title: "DDOL X 윙스",
  description: "쿠팡 셀러 운영 자동화",
};

/** 이름 입력 화면의 "최근 들어온 사람" — 이름이 없을 때만 읽는다(이미 들어온 화면에서는 부르지 않는다). */
function gateProps() {
  const { rows, reason } = recentWorkers(5);
  return { recent: rows, recentReason: reason };
}

/** env 판정을 서버에서 끝내고 직렬화 가능한 모양으로 넘긴다 — 클라이언트 사이드바용 */
function toPage(p: PageSpec) {
  return { href: p.href, label: p.label, dim: resolveStatus(p, has) !== "live" };
}

/**
 * 🔴 cookies() 를 읽으므로 모든 화면이 요청마다 그려진다(Next 16: cookies 는 async 요청 API).
 *    이 앱은 개인 데이터만 다루고 화면 대부분이 이미 force-dynamic 이라 잃는 것이 없다.
 * 🔴 이름이 없으면 children 을 아예 트리에 넣지 않는다 — 화면 대신 이름 입력만 나오고,
 *    페이지 서버 컴포넌트(DB 조회)도 돌지 않는다.
 */
export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);

  return (
    <html
      lang="ko"
      className="h-full antialiased"
      data-platform={process.env.KAIBRA_PLATFORM ?? process.platform}
    >
      <body className="min-h-full bg-[var(--background)] text-[var(--foreground)] dark:bg-neutral-950 dark:text-neutral-100">
        {worker === null ? (
          <NameGate {...gateProps()} />
        ) : (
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
              {/* 지금 누가 쓰고 있나 — 모든 화면 위에 붙는다 */}
              <div className="flex justify-end border-b border-neutral-200 bg-white px-4 py-2 dark:border-neutral-800 dark:bg-neutral-900">
                <WorkerBadge name={worker} />
              </div>
              {/* 명시적으로 시작한 소싱 수집의 진행 상태만 전역에서 이어서 보여준다. */}
              <AutoRefresh />
              <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
            </div>
          </div>
        )}
      </body>
    </html>
  );
}
