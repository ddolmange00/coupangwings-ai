import Link from "next/link";
import { coupangGet, PATHS } from "@/lib/coupang";
import { keywordTool } from "@/lib/naver";
import { shopSupply } from "@/lib/marketSearch";
import { dbStatus, marketCoverage } from "@/lib/db";
import { readSettings } from "@/lib/settings";
import { manwon } from "@/lib/goal";
import { cachedCall, cachedSync } from "@/lib/coupangCache";
import CacheStamp from "./CacheStamp";
import { masked, has } from "@/lib/env";
import { llmStatus } from "@/lib/llm";
import GoalPanel from "./GoalPanel";
import TodayCards from "./TodayCards";
import { marketSourceLabel } from "@/lib/marketSources";

export const dynamic = "force-dynamic";

type Health = {
  name: string;
  detail: string;
  ok: boolean;
  reason?: string;
  keyRef?: string;
};

async function checkAll(): Promise<Health[]> {
  // 연결 진단도 캐시 경유(scope='diag') — 대시보드를 열 때마다 3사를 다시 부르지 않는다
  const [brands, ad, shop, ai] = await Promise.all([
    cachedCall("diag:coupang:brands", () => coupangGet<{ data: unknown[] }>(PATHS.brands)).then(
      (r) => r.data,
    ),
    cachedCall("diag:naver:keywordTool", () => keywordTool(["무선청소기"])).then((r) => r.data),
    cachedCall("diag:market:shopSupply", () => shopSupply("무선청소기")).then((r) => r.data),
    llmStatus(),
  ]);

  return [
    {
      name: "쿠팡 Open API",
      detail: brands.ok
        ? `연결됨 · 등록 브랜드 ${(brands.data.data ?? []).length}건`
        : "연결 실패",
      ok: brands.ok,
      reason: brands.ok ? undefined : `${brands.status ?? "-"} ${brands.reason}`,
      keyRef: "COUPANG_ACCESS_KEY",
    },
    {
      name: "네이버 검색광고 (월간검색수)",
      detail: ad.ok ? `연결됨 · 연관키워드 ${ad.data.length}건 반환` : "연결 실패",
      ok: ad.ok,
      reason: ad.ok ? undefined : `${ad.status ?? "-"} ${ad.reason}`,
      keyRef: "NAVER_AD_API_KEY",
    },
    {
      name: "시장가 공급자 체인",
      detail: shop.ok
        ? `연결됨 · ${marketSourceLabel(shop.data.source)} · 예시 가격 ${shop.data.total.toLocaleString()}건`
        : "연결 실패",
      ok: shop.ok,
      reason: shop.ok ? undefined : `${shop.status ?? "-"} ${shop.reason}`,
      keyRef: undefined,
    },
    {
      name: "AI 매출 비서",
      detail: ai.available
        ? `${ai.provider === "ollama" ? "로컬 연결됨" : "Claude 폴백"} · ${ai.model}`
        : "연결 실패",
      ok: ai.available,
      reason: ai.reason ?? undefined,
      keyRef: ai.provider === "ollama" ? "OLLAMA_MODEL" : "ANTHROPIC_API_KEY",
    },
  ];
}

function Card({
  title,
  value,
  sub,
}: {
  title: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">
        {title}
      </div>
      <div className="mt-1.5 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="mt-1 text-xs text-neutral-500">{sub}</div>}
    </div>
  );
}

export default async function Dashboard() {
  const [health, db, market] = await Promise.all([
    checkAll(),
    Promise.resolve(cachedSync("sourcing:dbStatus", () => dbStatus()).data),
    Promise.resolve(cachedSync("sourcing:marketCoverage", () => marketCoverage()).data),
  ]);
  const lastDay = db.exists && db.days.length ? db.days[db.days.length - 1] : null;

  // 실제 설정 상태에서 파생한다. 하드코딩하면 조건이 충족돼도 계속 뜬다(실측 버그 2회).
  const gaps: { what: string; why: string }[] = [];
  if (!has("COUPANG_VENDOR_ID")) {
    gaps.push({
      what: "주문 · 정산 · 문의",
      why: "쿠팡 vendorId(업체코드)가 있어야 호출됩니다. Wing의 API Key 화면에서 확인 가능합니다.",
    });
  }
  const aiHealth = health.find((item) => item.name === "AI 매출 비서");
  if (!aiHealth?.ok) {
    gaps.push({ what: "AI 파트너", why: aiHealth?.reason ?? "Ollama 또는 Claude 연결이 필요합니다." });
  }
  // ⚠️ 하드코딩 금지 규약(위 주석)은 이 항목에도 적용된다. 다나와 시장가와 라이브 조회가
  //    붙은 뒤에도 "못 가져온다"가 계속 떠서 같은 앱 안에서 모순이 났다(적대 검수 B-7).
  //    실제 market_price 적재 상태에서 파생시킨다.
  if (!market.ok) {
    gaps.push({ what: "시장 실판매가", why: `시장가 적재 상태를 읽지 못했습니다 — ${market.reason}` });
  } else if (market.data.keywords === 0) {
    gaps.push({
      what: "시장 실판매가",
      why: "아직 한 건도 수집하지 않았습니다. 소싱 화면의 “최신 수집” 버튼을 누르면 가격비교 사이트에서 받아옵니다. 그 전까지는 손익분기가로 판단합니다.",
    });
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">대시보드</h1>
        <p className="mt-1 text-sm text-neutral-500">
          목표는 <strong>월매출 {manwon(readSettings().monthlyTarget)}원</strong>입니다. 아래 숫자는 전부
          산수이고, 추정은 없습니다.
        </p>
      </div>

      <GoalPanel />

      {/* 오늘 무슨 일이 있나 — 전부 실호출이고, 카드마다 행동 링크가 붙는다 */}
      <TodayCards />

      <section className="grid gap-4 sm:grid-cols-3">
        <Card
          title="추적 키워드"
          value={db.exists ? db.distinctKeywords.toLocaleString() : "—"}
          sub={lastDay ? `최근 스냅샷 ${lastDay.d}` : "아직 적재 없음"}
        />
        <Card
          title="수집 일수"
          value={db.exists ? `${db.days.length}일` : "—"}
          sub="앱을 켤 때 1회 · 최신 버튼으로 갱신"
        />
        <Card
          title="시드 카테고리"
          value={db.exists ? `${db.seeds.length}개` : "—"}
          sub={db.exists ? db.seeds.slice(0, 3).join(" · ") : undefined}
        />
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-neutral-700 dark:text-neutral-300">
            연결 진단
          </h2>
          <CacheStamp scope="diag" />
        </div>
        <div className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 bg-white dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
          {health.map((h) => (
            <div key={h.name} className="flex items-start gap-3 p-4">
              <span
                aria-hidden
                className={`mt-1.5 size-2 shrink-0 rounded-full ${
                  h.ok ? "bg-emerald-500" : "bg-red-500"
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{h.name}</span>
                  <span className="text-sm text-neutral-500">{h.detail}</span>
                </div>
                {h.reason && (
                  <p className="mt-1 break-words rounded-md bg-red-50 px-2 py-1 font-mono text-xs text-red-700 dark:bg-red-950/40 dark:text-red-400">
                    {h.reason}
                  </p>
                )}
                {h.keyRef && (
                  <p className="mt-1 font-mono text-[11px] text-neutral-400">
                    {h.keyRef} = {masked(h.keyRef) ?? "(미설정)"}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-dashed border-neutral-300 p-5 text-sm dark:border-neutral-700">
        <h2 className="font-semibold">아직 비어 있는 것</h2>
        <ul className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
          {/* ⚠️ 하드코딩 금지 — 조건이 충족돼도 계속 뜨는 버그가 두 번 났다.
              반드시 실제 설정 상태(has)에서 파생시킨다. */}
          {gaps.length === 0 ? (
            <li className="text-emerald-600 dark:text-emerald-400">
              · 선행 조건이 전부 충족됐습니다.
            </li>
          ) : (
            gaps.map((g) => (
              <li key={g.what}>
                · <strong>{g.what}</strong> — {g.why}
              </li>
            ))
          )}
        </ul>
        <Link
          href="/sourcing"
          className="mt-3 inline-block rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-neutral-900"
        >
          소싱 탐색기 열기 →
        </Link>
      </section>
    </div>
  );
}
