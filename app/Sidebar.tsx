"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import NavLink from "./NavLink";

/** 서버(layout)가 env 로 판정을 끝낸 뒤 넘겨주는 직렬화 가능한 항목 */
export interface SidebarPage {
  href: string;
  label: string;
  dim: boolean;
}

export interface SidebarSection {
  title: string;
  cadence: string;
  pages: SidebarPage[];
}

const STORAGE_KEY = "kaibra:sidebar-collapsed"; // 내부 호환 키는 유지

/**
 * 접을 수 있는 사이드바 — 접으면 아이콘만, 펼치면 라벨까지(대표님 2026-08-26).
 * 상태는 localStorage 에 남겨 앱을 껐다 켜도 유지한다.
 * env 판정(dim)은 서버 컴포넌트(layout)가 끝내서 넘긴다 — 클라이언트는 node:fs 를 모른다.
 */
export default function Sidebar({
  home,
  sections,
  tail,
}: {
  home: SidebarPage;
  sections: SidebarSection[];
  tail: SidebarPage[];
}) {
  const [collapsed, setCollapsed] = useState(false);
  // SSR 마크업과의 불일치를 피하려고 저장값은 마운트 후에 적용한다.
  // layout 은 클라이언트 내비게이션에서 리마운트되지 않으므로 깜빡임은 최초 로드 1회뿐이다.
  useEffect(() => {
    try {
      if (localStorage.getItem(STORAGE_KEY) === "1") setCollapsed(true);
    } catch {
      /* localStorage 접근 불가 환경이면 펼침 유지 */
    }
  }, []);

  function toggle() {
    setCollapsed((v) => {
      try {
        localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
      } catch {
        /* 저장 실패해도 이번 세션 동작은 유지 */
      }
      return !v;
    });
  }

  const allHrefs = [home.href, ...sections.flatMap((s) => s.pages.map((p) => p.href)), ...tail.map((p) => p.href)];

  return (
    <aside
      className={`sticky top-0 hidden h-screen shrink-0 flex-col border-r border-neutral-200 bg-white pb-4 transition-[width] duration-200 ease-out motion-reduce:transition-none md:flex dark:border-neutral-800 dark:bg-neutral-900 ${
        collapsed ? "w-14 px-2" : "w-56 px-3"
      }`}
    >
      {/* macOS 신호등 버튼 자리 확보 + 이 영역을 잡고 창을 옮길 수 있게 한다.
          (Electron titleBarStyle: hiddenInset 이라 콘텐츠가 버튼과 겹친다) */}
      <div
        className="desktop-title-spacer h-9 shrink-0"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />
      <div className={`mb-5 flex items-center ${collapsed ? "flex-col gap-2" : "gap-1"}`}>
      <Link
        href="/"
        title={collapsed ? "DDOL X 윙스" : undefined}
        className={`flex min-w-0 flex-1 items-center gap-2 font-semibold tracking-tight ${
          collapsed ? "justify-center px-0" : "px-2"
        }`}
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
        {!collapsed && (
          <span className="whitespace-nowrap">
            <span className="font-extrabold tracking-[0.08em]">DDOL X</span>{" "}<span className="text-[var(--accent)] dark:text-teal-400">윙스</span>
          </span>
        )}
      </Link>
      {/* 접기 토글 — 하단에 두면 못 찾는다(대표님 2026-08-26 "접는 게 없다"). 로고 옆 상단 고정. */}
      <button
        type="button"
        onClick={toggle}
        title={collapsed ? "사이드바 펼치기" : "사이드바 접기"}
        aria-label={collapsed ? "사이드바 펼치기" : "사이드바 접기"}
        aria-expanded={!collapsed}
        className="grid size-7 shrink-0 place-items-center rounded-md border border-neutral-200 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-600 dark:border-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`size-4 transition-transform motion-reduce:transition-none ${collapsed ? "rotate-180" : ""}`}
          aria-hidden
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
      </button>
      </div>

      <nav className={`flex-1 overflow-y-auto text-sm ${collapsed ? "space-y-3" : "space-y-4"}`}>
        <NavLink
          href={home.href}
          label={home.label}
          collapsed={collapsed}
          siblings={allHrefs}
        />

        {sections.map((sec) => (
          <div key={sec.title}>
            {collapsed ? (
              <div className="mx-1 mb-1.5 border-t border-neutral-200 dark:border-neutral-800" />
            ) : (
              <div className="mb-1 flex items-baseline justify-between px-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                  {sec.title}
                </span>
                <span className="text-[10px] text-neutral-400">{sec.cadence}</span>
              </div>
            )}
            <div className="space-y-0.5">
              {sec.pages.map((p) => (
                <NavLink
                  key={p.href}
                  href={p.href}
                  label={p.label}
                  dim={p.dim}
                  collapsed={collapsed}
                  siblings={allHrefs}
                />
              ))}
            </div>
          </div>
        ))}

        <div className="border-t border-neutral-200 pt-3 dark:border-neutral-800">
          {tail.map((p) => (
            <NavLink
              key={p.href}
              href={p.href}
              label={p.label}
              dim={p.dim}
              collapsed={collapsed}
              siblings={allHrefs}
            />
          ))}
        </div>
      </nav>

      {!collapsed && (
        <span className="mt-3 self-start rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-400">
          프로토타입
        </span>
      )}
    </aside>
  );
}
