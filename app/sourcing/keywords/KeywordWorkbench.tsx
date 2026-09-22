"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DatalabCategoryContext } from "@/lib/datalabCategories";
import type { KeywordCandidate } from "@/lib/keywordResolve";
import type { SourceItem } from "@/lib/multiSource";
import MultiSourceSourcing from "../[keyword]/MultiSourceSourcing";
import ProductAnalysisDrawer from "../ProductAnalysisDrawer";

/**
 * 키워드 결과 작업대 — 직접 검색·분야 드릴다운·스냅샷 목록이 **한 컴포넌트**를 쓴다.
 *
 * 화면 4개가 각자 다른 API 를 부르던 것을 /api/keywords/resolve 하나로 모았다.
 * 화면은 데이터가 어디서 왔는지 알 필요가 없다 — 세 경로가 같은 KeywordCandidate 를 낸다.
 *
 * 승인된 목업(2026-09-02 v3)을 그대로 옮긴 것이다:
 *  - 좌 목록(키워드·등급·12개월 추이·유행배율) / 우 상세(성분 전량·원지표·차트)
 *  - 행에 성분 막대를 두지 않는다. 설명 없는 막대는 어느 수치인지 알 수 없다.
 *  - 차단된 검색어는 지우지 않고 접어 둔다. 판정이 틀릴 수 있어서다.
 *  - 광고 클릭단가와 상품 판매가를 카드로 분리한다(가격 오해 방지).
 */

type Mode = "list" | "category" | "search";

interface Payload {
  ok: boolean;
  reason?: string;
  snapshotDate?: string | null;
  rows?: KeywordCandidate[];
}

const won = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("ko-KR"));

const SCOPE: Record<Mode, string> = {
  list: "최신 스냅샷 상위 — 비상품 필터가 적용된 목록입니다",
  category: "네이버가 그 분야로 분류한 검색어 — 소속이 확정돼 있습니다",
  search: "DB 에 없으면 그 자리에서 수집합니다",
};

function Sparkline({ series }: { series: KeywordCandidate["evidence"]["trendSeries"] }) {
  const values = (series ?? []).map((p) => p.estimatedQc).filter((q): q is number => q != null);
  if (values.length < 2) return <svg className="block h-5 w-[6.6rem]" viewBox="0 0 104 20" aria-hidden />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((q, i) => [(i / (values.length - 1)) * 100 + 2, 17 - ((q - min) / span) * 14]);
  const d = points.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
  const last = values.at(-1)!;
  const stroke =
    last > values[0] * 1.15
      ? "var(--status-success)"
      : last < values[0] * 0.85
        ? "var(--status-warning)"
        : "var(--text-secondary)";
  return (
    <svg className="block h-5 w-[6.6rem]" viewBox="0 0 104 20" role="img" aria-label="12개월 추정 검색량 추이">
      <path d={d} fill="none" strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" style={{ stroke }} />
      <circle cx={points.at(-1)![0]} cy={points.at(-1)![1]} r={1.7} style={{ fill: stroke }} />
    </svg>
  );
}

function TrendChart({ series }: { series: KeywordCandidate["evidence"]["trendSeries"] }) {
  const values = (series ?? []).map((p) => p.estimatedQc).filter((q): q is number => q != null);
  if (values.length < 2) {
    return (
      <p className="m-0 text-[11px] text-[var(--text-secondary)]">
        추이 데이터가 없습니다 — 검색량이 적어 데이터랩이 제공하지 않습니다.
      </p>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((q, i) => [(i / (values.length - 1)) * 292 + 4, 52 - ((q - min) / span) * 42]);
  const line = points.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
  return (
    <>
      <svg className="block h-16 w-full" viewBox="0 0 300 64" preserveAspectRatio="none" role="img" aria-label="12개월 추정 검색량">
        <path d={`${line}L${points.at(-1)![0].toFixed(1)},56L4,56Z`} fill="var(--accent-soft)" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={1.6} strokeLinejoin="round" />
        <line x1={0} y1={56} x2={300} y2={56} stroke="var(--border-subtle)" />
      </svg>
      <div className="mt-0.5 flex justify-between text-[10px] tabular-nums text-[var(--text-secondary)]">
        <span>최대 {won(max)}</span>
        <span>지난달 {won(values.at(-1))}</span>
      </div>
    </>
  );
}

const CHIP: Record<string, string> = {
  A: "text-[var(--status-success)] border-[#a9d8c4] bg-[#e8f6ef]",
  B: "text-[var(--accent)] border-[var(--accent-line,#cfe6e1)] bg-[var(--accent-soft)]",
  C: "text-[var(--status-warning)] border-[#f0dcbb] bg-[#fdf3e3]",
  D: "text-[var(--text-secondary)] border-[var(--border-subtle)] bg-[var(--background)]",
};

function GradeChip({ grade, score }: { grade: string | null; score?: number }) {
  return (
    <span
      className={`inline-flex shrink-0 items-baseline gap-0.5 rounded-full border px-1.5 text-[11px] font-bold tabular-nums ${CHIP[grade ?? "D"]}`}
    >
      {grade ?? "—"}
      {grade && score != null && <span className="font-mono text-[10px] opacity-80">{score}</span>}
    </span>
  );
}

function Row({
  row,
  selected,
  onSelect,
}: {
  row: KeywordCandidate;
  selected: boolean;
  onSelect: () => void;
}) {
  const buzz = row.evidence.trendRatio;
  const buzzTone =
    buzz == null
      ? "text-[var(--text-secondary)]"
      : buzz >= 1.2
        ? "font-semibold text-[var(--status-success)]"
        : buzz <= 0.8
          ? "text-[var(--status-warning)]"
          : "text-[var(--text-secondary)]";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected}
      className={`grid w-full grid-cols-[1fr_3.4rem_6.6rem_3.2rem] items-center gap-1.5 border-b border-[var(--border-subtle)] px-2 py-1 text-left last:border-b-0 ${
        selected ? "bg-[var(--accent-soft)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--background)]"
      }`}
    >
      <span className="min-w-0 truncate font-semibold">
        {row.category?.rank != null && (
          <span className="mr-1 font-normal tabular-nums text-[var(--text-secondary)]">{row.category.rank}.</span>
        )}
        {row.keyword}
      </span>
      <GradeChip grade={row.grade} score={row.score} />
      <Sparkline series={row.evidence.trendSeries} />
      <span className={`justify-self-end text-[11px] tabular-nums ${buzzTone}`}>
        {buzz == null ? "—" : `${buzz.toFixed(2)}x`}
      </span>
    </button>
  );
}

function Detail({ row }: { row: KeywordCandidate | null }) {
  if (!row) {
    return <div className="p-10 text-center text-sm text-[var(--text-secondary)]">왼쪽에서 키워드를 고르십시오.</div>;
  }
  const e = row.evidence;
  const originLabel =
    row.origin === "live" ? "실시간 수집" : row.origin === "category" ? "분야 랭킹" : "스냅샷";
  const coverage = Math.round(row.scored.evidence.coverage * 100);

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <b className="text-[17px] tracking-tight">{row.keyword}</b>
        {row.category?.path && <span className="text-[11px] text-[var(--text-secondary)]">{row.category.path}</span>}
        <span className="ml-auto text-[11px] text-[var(--text-secondary)]">
          {originLabel} · {new Date(row.collectedAt).toLocaleDateString("ko-KR")}
        </span>
      </div>

      <div className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--border-strong,#c2cecb)] text-[11px] text-[var(--text-secondary)]">
              <th className="p-1 text-left font-semibold">성분 · 근거 · 산출식</th>
              <th className="p-1 text-right font-semibold">점수</th>
              <th />
              <th className="p-1 text-right font-semibold">가중</th>
            </tr>
          </thead>
          <tbody>
            {row.scored.components.map((c) => (
              <tr
                key={c.key}
                className={`border-b border-[var(--border-subtle)] align-top last:border-b-0 ${
                  c.value == null ? "text-[var(--text-secondary)]" : ""
                }`}
              >
                <td className="p-1 text-left">
                  <span className="font-semibold">{c.label}</span>
                  <span className="mt-0.5 block text-[11px] font-normal text-[var(--text-secondary)]">{c.raw}</span>
                  <span className="mt-0.5 block font-mono text-[10px] text-[var(--text-secondary)]">{c.formula}</span>
                  <span className="mt-0.5 block font-mono text-[10px] text-[var(--text-secondary)]">출처 · {c.source}</span>
                </td>
                <td className="p-1 text-right tabular-nums">{c.value == null ? "—" : Math.round(c.value * 100)}</td>
                <td className="p-1 text-right">
                  <span className="inline-block h-1 w-10 overflow-hidden rounded-full bg-[var(--border-subtle)] align-middle">
                    <span
                      className="block h-full bg-[var(--accent)]"
                      style={{ width: `${c.value == null ? 0 : Math.round(c.value * 100)}%` }}
                    />
                  </span>
                </td>
                <td className="p-1 text-right tabular-nums">{c.weight}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex flex-col gap-2">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--background)] p-2">
            <h3 className="m-0 mb-1 text-[11px] font-semibold text-[var(--text-secondary)]">등급</h3>
            <div className="flex items-baseline gap-1.5">
              <GradeChip grade={row.grade} />
              <span className="text-2xl font-bold tabular-nums leading-none tracking-tight">{row.score}</span>
              <span className="text-xs text-[var(--text-secondary)]">{row.action ?? ""}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <span>
                근거 {row.scored.evidence.observed}/{row.scored.evidence.total}
              </span>
              <span className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--border-subtle)]">
                <span className="block h-full bg-[var(--accent)]" style={{ width: `${coverage}%` }} />
              </span>
              <span className="tabular-nums">{coverage}%</span>
            </div>
          </div>

          <MetricCard title="수요">
            <Metric label="월 검색량" value={e.monthlyQc == null ? null : `${won(e.monthlyQc)}회`} />
            <Metric label="월 광고클릭" value={e.monthlyClicks == null ? null : `${won(e.monthlyClicks)}회`} />
            <Metric label="뉴스 비중" value={e.newsShare == null ? null : `${(e.newsShare * 100).toFixed(2)}%`} />
          </MetricCard>

          <MetricCard title="광고 시장" note="상품 가격 아님"
            foot="광고주가 클릭 1회를 데려오는 데 내는 돈입니다. 판매가와 무관합니다.">
            <Metric label="클릭단가 3위" value={e.bid3 == null ? null : `${won(e.bid3)}원/클릭`} />
            <Metric label="클릭단가 1위" value={e.bid1 == null ? null : `${won(e.bid1)}원/클릭`} />
            <Metric label="광고 깊이" value={e.adDepth == null ? null : String(e.adDepth)} />
          </MetricCard>

          <MetricCard title="공급" note="가격은 상품 단계에서"
            foot="키워드에는 가격이 없습니다. 매입가·판매가·마진은 상품을 고른 뒤에 나옵니다.">
            <Metric label="도매 매물" value={e.supplyCount == null ? null : `${won(e.supplyCount)}건`} fallback="미조회" />
            <Metric label="등록 상품수" value={null} fallback="확보 불가" />
            <Metric label="상품 판매가" value={null} fallback="이 단계에 없음" />
          </MetricCard>

          <MetricCard title="12개월 검색 추이" note="추정치"
            foot="데이터랩 상대 지수를 현재 검색량으로 되돌린 값입니다.">
            <TrendChart series={e.trendSeries} />
          </MetricCard>
        </div>

        {row.scored.blocked && (
          <div className="col-span-full flex gap-1.5 rounded-lg border border-[#f3c9c5] bg-[#fdeceb] p-2 text-[11px] text-[#8a1d14]">
            <span aria-hidden>⛔</span>
            <div>
              <b>차단</b> — {row.scored.blocked}
            </div>
          </div>
        )}

        {row.missing.length > 0 && (
          <div className="col-span-full text-[11px] text-[var(--text-secondary)]">
            미확인: {row.missing.map((m) => `${m.field}(${m.reason})`).join(" · ")}
          </div>
        )}
      </div>
    </>
  );
}

function MetricCard({
  title,
  note,
  foot,
  children,
}: {
  title: string;
  note?: string;
  foot?: string;
  children: React.ReactNode;
}) {
  const isList = title !== "12개월 검색 추이";
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--background)] p-2">
      <h3 className="m-0 mb-1 flex flex-wrap items-baseline gap-1 text-[11px] font-semibold text-[var(--text-secondary)]">
        {title}
        {note && (
          <span className="whitespace-nowrap rounded-full border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 text-[10px] font-medium leading-5 text-[var(--status-warning)]">
            {note}
          </span>
        )}
      </h3>
      {isList ? <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs tabular-nums">{children}</dl> : children}
      {foot && (
        <p className="mt-1.5 border-t border-dashed border-[var(--border-subtle)] pt-1 text-[10px] leading-relaxed text-[var(--text-secondary)]">
          {foot}
        </p>
      )}
    </div>
  );
}

function Metric({ label, value, fallback = "—" }: { label: string; value: string | null; fallback?: string }) {
  return (
    <>
      <dt className="text-[11px] text-[var(--text-secondary)]">{label}</dt>
      <dd className={`m-0 text-right ${value == null ? "text-[var(--text-secondary)]" : "font-semibold"}`}>
        {value ?? fallback}
      </dd>
    </>
  );
}

export function KeywordAnalysisDrawer({
  row,
  onClose,
}: {
  row: KeywordCandidate;
  onClose: () => void;
}) {
  const [product, setProduct] = useState<SourceItem | null>(null);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !product) onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, product]);

  return (
    <>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${row.keyword} 키워드 분석`}
        className="fixed inset-y-0 right-0 z-[60] w-full overscroll-contain overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--background)] shadow-[-18px_0_50px_rgba(15,35,30,0.12)] md:max-w-[64rem]"
      >
        <div className="sticky top-0 z-20 flex min-h-14 items-center justify-between border-b border-[var(--border-subtle)] bg-white/95 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur dark:bg-neutral-950/95">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--accent)]">
              KEYWORD ANALYSIS
            </p>
            <p className="truncate text-xs text-[var(--text-secondary)]">
              {[row.category?.path, row.keyword].filter(Boolean).join(" › ")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid size-11 shrink-0 place-items-center border-l border-[var(--border-subtle)] text-xl text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--foreground)]"
            aria-label="키워드 분석 닫기"
          >
            ×
          </button>
        </div>

        <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6">
          <div className="overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--surface)]">
            <Detail row={row} />
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">상품 모니터</h2>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  국내 상품 후보와 해외 신규상품 후보를 같은 키워드 문맥에서 봅니다.
                </p>
              </div>
              <span className="text-[10px] text-[var(--text-secondary)]">
                해외 신규상품은 국내 동일 SKU일 필요 없음
              </span>
            </div>
            <MultiSourceSourcing keyword={row.keyword} onAnalyze={setProduct} />
          </div>
        </div>
      </aside>

      {product && (
        <ProductAnalysisDrawer
          keyword={row.keyword}
          item={product}
          onClose={() => setProduct(null)}
        />
      )}
    </>
  );
}

/**
 * 분야 계보 네비게이터 — 뿌리부터 말단까지 타고 내려간다.
 *
 * 말단 분야에서는 형제 분야를 대신 보여준다(더 내려갈 곳이 없으므로).
 * 인기검색어를 주지 않는 분야는 흐리게 두되 지우지 않는다 — 계보를 타고 지나가야 하기 때문이다.
 */
function CategoryNavigator({ cid, onPick }: { cid: string; onPick: (cid: string) => void }) {
  const [tree, setTree] = useState<DatalabCategoryContext | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const id = ++requestId.current;
    setReason(null);
    fetch(`/api/datalab-categories?cid=${encodeURIComponent(cid || "0")}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((json: { ok: boolean; reason?: string } & DatalabCategoryContext) => {
        if (id !== requestId.current) return;
        if (!json.ok) {
          setTree(null);
          setReason(json.reason ?? "분야를 가져오지 못했습니다");
          return;
        }
        setTree({ node: json.node, branches: json.branches, branchKind: json.branchKind });
      })
      .catch((error: unknown) => {
        if (id !== requestId.current) return;
        setReason(error instanceof Error ? error.message : String(error));
      });
  }, [cid]);

  if (reason) return <p className="px-2 py-1.5 text-[11px] text-[var(--status-error)]">{reason}</p>;
  if (!tree) return <p className="px-2 py-1.5 text-[11px] text-[var(--text-secondary)]">분야를 불러오는 중…</p>;

  return (
    <div className="border-b border-[var(--border-subtle)] bg-[var(--background)] px-2 py-1.5">
      <nav aria-label="분야 계보" className="flex flex-wrap items-center gap-x-1 text-[11px]">
        {[{ cid: "0", name: "전체" }, ...tree.node.parents].map((p) => (
          <span key={p.cid} className="contents">
            <button
              type="button"
              onClick={() => onPick(p.cid)}
              className="rounded px-1 text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--accent)] hover:underline"
            >
              {p.name}
            </button>
            <span aria-hidden className="text-[var(--text-secondary)]">
              ›
            </span>
          </span>
        ))}
        <b className="px-1">{tree.node.name}</b>
      </nav>
      <div className="mt-1 flex flex-wrap gap-1">
        {tree.branchKind === "siblings" && (
          <span className="self-center text-[10px] text-[var(--text-secondary)]">같은 계열 —</span>
        )}
        {tree.branches.map((b) => (
          <button
            key={b.cid}
            type="button"
            onClick={() => onPick(b.cid)}
            title={b.rankAvailable ? b.fullPath : `${b.fullPath} — 인기검색어 미제공`}
            className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
              b.cid === tree.node.cid
                ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                : b.rankAvailable
                  ? "border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  : "border-dashed border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--foreground)]"
            }`}
          >
            {b.name}
          </button>
        ))}
        {tree.branches.length === 0 && (
          <span className="text-[11px] text-[var(--text-secondary)]">하위 분야가 없습니다 — 말단입니다.</span>
        )}
      </div>
    </div>
  );
}

export default function KeywordWorkbench({
  initialQuery = "",
  initialCid = "",
}: {
  initialQuery?: string;
  initialCid?: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialQuery ? "search" : initialCid ? "category" : "list");
  const [query, setQuery] = useState(initialQuery);
  const [cid, setCid] = useState(initialCid);
  const [rows, setRows] = useState<KeywordCandidate[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [showBlocked, setShowBlocked] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [reason, setReason] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async (next: Mode, q: string, nextCid: string) => {
    const id = ++requestId.current;
    setStatus("loading");
    setReason(null);
    const params = new URLSearchParams({ mode: next });
    if (next === "search") params.set("q", q);
    if (next === "category") params.set("cid", nextCid || "0");
    if (next === "list") params.set("limit", "80");
    try {
      const response = await fetch(`/api/keywords/resolve?${params}`, { cache: "no-store" });
      const json = (await response.json()) as Payload;
      if (id !== requestId.current) return;
      setSnapshot(json.snapshotDate ?? null);
      if (!json.ok) {
        setRows([]);
        setReason(json.reason ?? "결과를 가져오지 못했습니다");
        setStatus("error");
        return;
      }
      setRows(json.rows ?? []);
      setSelected(null);
      setStatus("idle");
    } catch (error) {
      if (id !== requestId.current) return;
      setRows([]);
      setReason(error instanceof Error ? error.message : String(error));
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void load(mode, query, cid);
    // 진입 시 한 번. 이후에는 탭·검색·분야 선택이 명시적으로 부른다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { live, blocked } = useMemo(
    () => ({
      live: rows.filter((r) => !r.scored.blocked),
      blocked: rows.filter((r) => r.scored.blocked),
    }),
    [rows],
  );
  const current = rows.find((r) => r.keyword === selected) ?? null;

  const switchMode = (next: Mode) => {
    setMode(next);
    void load(next, query, cid);
  };

  const pickCategory = (next: string) => {
    setCid(next);
    setMode("category");
    void load("category", query, next);
    router.replace(`/sourcing/keywords?cid=${encodeURIComponent(next)}`, { scroll: false });
  };

  return (
    <div className="space-y-3">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const q = query.trim();
          if (!q) return;
          setMode("search");
          void load("search", q, initialCid);
          router.replace(`/sourcing/keywords?q=${encodeURIComponent(q)}`, { scroll: false });
        }}
        className="flex max-w-2xl items-center gap-2"
      >
        <label htmlFor="kw-search" className="sr-only">
          키워드 검색
        </label>
        <input
          id="kw-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="아무 키워드나 — 수집돼 있지 않아도 즉시 조회합니다"
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-base outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)]"
        />
        <button
          type="submit"
          className="min-h-11 shrink-0 rounded-lg bg-[var(--accent)] px-4 text-base font-semibold text-white transition hover:bg-[var(--accent-hover)] active:translate-y-px"
        >
          분석
        </button>
      </form>

      <div>
        <div className="overflow-hidden border-y border-[var(--border-subtle)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--background)] px-2 py-1.5">
            <div className="flex gap-0.5 rounded-md bg-[var(--border-subtle)] p-0.5" role="group" aria-label="진입 경로">
              {(["list", "category", "search"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => switchMode(m)}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                    mode === m ? "bg-[var(--surface)] text-[var(--accent)] shadow-sm" : "text-[var(--text-secondary)]"
                  }`}
                >
                  {m === "list" ? "목록" : m === "category" ? "분야" : "검색"}
                </button>
              ))}
            </div>
            <span className="ml-auto text-[11px] tabular-nums text-[var(--text-secondary)]">
              {status === "loading" ? "조회 중…" : `${rows.length}건${snapshot ? ` · ${snapshot}` : ""}`}
            </span>
          </div>
          <p className="border-b border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
            {SCOPE[mode]}
          </p>
          {mode === "category" && <CategoryNavigator cid={cid} onPick={pickCategory} />}

          {status === "error" && <p className="p-6 text-center text-sm text-[var(--status-error)]">{reason}</p>}
          {status === "loading" && rows.length === 0 && (
            <p className="p-6 text-center text-sm text-[var(--text-secondary)]">조회하고 있습니다…</p>
          )}
          {status !== "error" && rows.length === 0 && status !== "loading" && (
            <p className="p-6 text-center text-sm text-[var(--text-secondary)]">결과가 없습니다.</p>
          )}

          <div className="max-h-[32rem] overflow-y-auto">
            {live.map((row) => (
              <Row key={row.keyword} row={row} selected={selected === row.keyword} onSelect={() => setSelected(row.keyword)} />
            ))}
          </div>

          {blocked.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowBlocked((v) => !v)}
                className="w-full border-t border-[var(--border-subtle)] bg-[var(--background)] px-2 py-1.5 text-left text-[11px] text-[var(--text-secondary)] hover:text-[var(--foreground)]"
              >
                {showBlocked ? "▾" : "▸"} 차단된 검색어 {blocked.length}건 — 성인·서비스·비상품 판정
              </button>
              {showBlocked &&
                blocked.map((row) => (
                  <Row key={row.keyword} row={row} selected={selected === row.keyword} onSelect={() => setSelected(row.keyword)} />
                ))}
            </>
          )}
        </div>
      </div>

      {current && (
        <KeywordAnalysisDrawer row={current} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}
