"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import GlobalSourcing from "@/app/sourcing/[keyword]/GlobalSourcing";
import LegalBadges from "@/app/sourcing/LegalBadges";
import { isBlocked, needsAck, type GateVerdict } from "@/lib/legalGateView";
import { DIFFICULTY_STYLE } from "@/lib/difficulty";
import { marketSourceLabel } from "@/lib/marketSources";
import { wholesaleRegistrationHref } from "@/lib/sourcingLinks";

const won = (n: number) => n.toLocaleString("ko-KR");

interface Saved {
  name: string | null;
  cost: number | null;
  market_source: string | null;
  market_name: string | null;
  market_price: number | null;
  similarity: number | null;
  verdict: string | null;
  verdict_note: string | null;
  margin: number | null;
  margin_rate: number | null;
  matched_date: string | null;
}

/** /api/item — 상품번호만으로 자족하는 단일 소스 */
interface Item {
  ok: boolean;
  reason?: string;
  name: string;
  cost: number;
  tiers?: { qty: number; price: number }[];
  shippingFee: number;
  shippingBearer: string;
  inventory: number;
  domeMoq: number;
  initialCapital: number;
  resaleMinimum: number;
  country: string;
  model: string;
  modelUsable: boolean;
  categoryPath: string[];
  countryRaw?: string;
  optionCount?: number;
  sellerType?: string;
  categoryCode?: string;
  imageReusable?: boolean;
  thumbOriginal?: string;
  certAutoCheck?: boolean;
  certReason?: string;
  legal?: GateVerdict;
  difficulty?: {
    tier: "easy" | "normal" | "hard";
    label: string;
    factors: { label: string; penalty: number; reason: string }[];
    missing: string[];
  };
  /** 광고비를 반영한 마진 v2 — 최소 재판매가가 있을 때만 채워진다 */
  advanced?: {
    withAd: number;
    withAdRate: number;
    adCost: number;
    adRateUsed: number;
    minRoas: number | null;
    tier: { tier: string; label: string; note: string };
    returnProvision: number | null;
  } | null;
  minRoasAtResale?: number | null;
  tierAtResale?: { tier: string; label: string; note: string } | null;
  breakEven: number | null;
  supplyCount: number | null;
  fee: { percent: number; matched: string; asOf: string } | null;
  feeReason: string | null;
}

interface MatchOut {
  ok: boolean;
  verdict?: string;
  market_name?: string | null;
  market_price?: number | null;
  similarity?: number | null;
  margin?: number | null;
  breakeven?: number | null;
  verdict_note?: string | null;
  market_source?: string;
  /** 대조 결과가 DB 에 남았는가 — 다음 방문에도 유지되는지를 화면이 말한다 */
  persisted?: boolean;
  persistWarning?: string;
  reason?: string;
}

/**
 * 🔴 verdict 라벨·색은 **한 곳에서만** 정한다 — 블록마다 다르게 말하면 안 된다.
 *    "대조 완료 (유사도 0%)" 를 초록으로 띄우던 것이 이 함수가 없어서 생긴 결함이다.
 */
function verdictView(verdict: string | null, similarity: number | null) {
  if (!verdict) return null;
  if (verdict === "matched" && (similarity ?? 0) > 0)
    return {
      label: "동일 상품",
      tone: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
      ok: true,
    };
  // 유사도 0%·no_match 는 성공이 아니다 — 못 찾은 것이고, 회색으로 그렇게 말한다
  if (verdict === "no_match" || (similarity ?? 0) === 0)
    return {
      label: "시장가 검색에 동일 상품 없음",
      tone: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300",
      ok: false,
    };
  return {
    label: "판정 보류",
    tone: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400",
    ok: false,
  };
}

function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="text-sm font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-neutral-500">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="text-xs text-neutral-500">{label}</span>
      <span className="text-right text-sm font-medium tabular-nums">
        {value}
        {sub && <span className="ml-1.5 text-xs font-normal text-neutral-400">{sub}</span>}
      </span>
    </div>
  );
}

/**
 * 상품 상세 본문 — **URL 의 (market, no) 만으로 자족한다.**
 *
 * 🔴 예전에는 "이 상품이 어느 키워드에서 나왔는지" 기록이 있어야만 도매꾹을 조회했다.
 *    상품번호를 들고 있으면서도 다른 화면을 먼저 거치라고 요구한 셈이다(대표님 지적).
 *    이제 모든 블록(마진·대조·해외·요율)이 /api/item 한 소스에서 파생된다.
 *    키워드는 있으면 문맥용이고, 없어도 페이지는 완전히 동작한다.
 */
export default function ItemPanel({
  no,
  market,
  keyword,
  saved,
}: {
  no: string;
  market: "supply" | "dome";
  keyword: string | null;
  saved: Saved | null;
}) {
  const [item, setItem] = useState<Item | null>(null);
  const [itemErr, setItemErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [match, setMatch] = useState<MatchOut | null>(null);
  const [matching, setMatching] = useState(false);
  /** GATE/CERT/AGE 는 막지 않고 **확인을 요구**한다(승인 게이트 패턴) */
  const [ack, setAck] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetch(`/api/item?no=${encodeURIComponent(no)}&market=${encodeURIComponent(market)}`)
      .then((r) => r.json() as Promise<Item>)
      .catch((e) => ({ ok: false, reason: String(e) }) as Item)
      .then((j) => {
        if (!alive) return;
        if (j.ok) setItem(j);
        else setItemErr(j.reason ?? "상품 조회 실패");
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [no, market]);

  const runMatch = async () => {
    setMatching(true);
    try {
      const res = await fetch("/api/product-match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 상품명을 직접 넘긴다 — 키워드 기록이 없어도 대조가 된다
        body: JSON.stringify({
          no,
          name: item?.name,
          keyword,
          // 위탁/사입은 매입가가 다르다 — 저장되는 행이 어느 쪽인지 밝힌다
          market,
          cost: item?.cost,
          shippingFee: item?.shippingFee,
          shippingBearer: item?.shippingBearer,
        }),
      });
      setMatch((await res.json()) as MatchOut);
    } catch (e) {
      setMatch({ ok: false, reason: `요청 실패 — ${String(e)}` });
    } finally {
      setMatching(false);
    }
  };

  // 🔴 대조 상태는 **하나의 진실**에서 나온다 — 방금 실행분이 있으면 그것, 없으면 저장분.
  //    두 블록이 서로 다른 상태를 보던 것("대조 완료" + "아직 대조하지 않았습니다")을 막는다.
  const live = match?.ok ? match : null;
  const shown = live
    ? {
        market_name: live.market_name ?? null,
        market_price: live.market_price ?? null,
        similarity: live.similarity ?? null,
        verdict: live.verdict ?? null,
        verdict_note: live.verdict_note ?? null,
        margin: live.margin ?? null,
        source: `방금 대조 · ${marketSourceLabel(live.market_source ?? "시장가")}`,
      }
    : saved
      ? {
          market_name: saved.market_name,
          market_price: saved.market_price,
          similarity: saved.similarity,
          verdict: saved.verdict,
          verdict_note: saved.verdict_note,
          margin: saved.margin,
          source: `저장분 ${saved.matched_date ?? ""} · ${marketSourceLabel(saved.market_source ?? "시장가")}`.trim(),
        }
      : null;

  const vv = verdictView(shown?.verdict ?? null, shown?.similarity ?? null);
  const cost = item?.cost ?? saved?.cost ?? null;
  const be = item?.breakEven ?? null;
  // 동일 상품일 때만 시장가 기준 마진을 낸다
  const mp = vv?.ok ? (shown?.market_price ?? null) : null;
  const mg = vv?.ok ? (shown?.margin ?? null) : null;

  const legal = item?.legal;
  const blocked = legal ? isBlocked(legal) : false;
  const mustAck = legal ? needsAck(legal) : false;

  // 등록기로 상품번호만 넘기면 판매가를 손으로 다시 입력해야 한다.
  // 🔴 여기서 넘기는 판매가는 **이 화면이 마진 판정에 실제로 쓴 시장가**뿐이다
  //    (동일 상품 판정일 때만 mp 가 채워진다). 없으면 파라미터를 생략한다 — 추측 금지.
  const sourceUrl = `https://domeggook.com/${encodeURIComponent(no)}`;
  const newProductHref = wholesaleRegistrationHref({
    no,
    // 시장 구분(dome=사입/supply=위탁)을 함께 넘긴다 — 등록기가 같은 시장으로 조회해야
    // 가격·재고가 이 화면에서 본 것과 일치한다
    market,
    sellPrice: mp,
    keyword,
    sourceTitle: item?.name ?? saved?.name,
    sourceUrl,
    sourceImage: item?.thumbOriginal,
  });

  return (
    <div className="space-y-4">
      {/* ── ① 합법성 — 판정 순서 1번(레포트 §7 P1-4) ────────────
             마진이 아무리 좋아도 못 파는 물건이면 소싱이 무의미하다. */}
      {legal && (legal.hits.length > 0 || legal.reason) && (
        <section className="rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
          <h2 className="text-sm font-semibold">① 다뤄도 되나 — 합법성</h2>
          <div className="mt-3">
            <LegalBadges verdict={legal} />
          </div>
          {/* 🔴 인증은 앱이 아는 척하지 않는다 — API 에 데이터가 없다(실측) */}
          {legal.hits.some((h) => h.level === "CERT") && item?.certReason && (
            <p className="mt-2 rounded-lg bg-neutral-100 px-3 py-2 text-[11px] leading-relaxed text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
              {item.certReason}
            </p>
          )}
        </section>
      )}

      {/* ── 결론(④ 마진) ─────────────────────── */}
      <section className="rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
        {mg != null && mp != null ? (
          <>
            <div className="flex flex-wrap items-baseline gap-2">
              <span
                className={`text-3xl font-semibold tabular-nums ${
                  mg > 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {mg > 0 ? "+" : ""}
                {won(Math.round(mg))}원
              </span>
              <span className="text-neutral-500">/개</span>
              {vv && (
                <span className={`rounded-full px-2 py-0.5 text-[11px] ${vv.tone}`}>{vv.label}</span>
              )}
            </div>
            <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
              시장가 <strong>{won(mp)}원</strong>
              {cost != null && <> · 매입 {won(cost)}원</>}
              {be != null && <> · 손익분기 {won(be)}원</>} [계산]
            </p>
          </>
        ) : be != null ? (
          <>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-3xl font-semibold tabular-nums">{won(be)}원</span>
              <span className="text-neutral-500">이상에 팔아야 이익</span>
              {vv && (
                <span className={`rounded-full px-2 py-0.5 text-[11px] ${vv.tone}`}>{vv.label}</span>
              )}
            </div>
            <p className="mt-2 text-sm text-neutral-500">
              {vv && !vv.ok
                ? "시장가 검색에서 같은 상품을 찾지 못해 시장가 기준 마진을 낼 수 없습니다. 손익분기가는 매입가만으로 정확합니다."
                : "아직 시장가 대조를 하지 않았습니다 — 아래 버튼으로 지금 대조할 수 있습니다."}
            </p>
          </>
        ) : (
          <p className="text-sm text-neutral-500">
            {loading ? "상품 정보를 불러오는 중…" : (itemErr ?? "매입가를 확인하지 못했습니다.")}
          </p>
        )}

        {/* 광고를 태울 여력 — /api/item 이 이미 내려주는 값인데 화면에 없던 자리.
            🔴 값이 없으면(최소 재판매가 미제공) 행 자체를 생략한다 — 0원을 지어내지 않는다. */}
        {(item?.advanced || item?.tierAtResale || item?.minRoasAtResale != null) && (
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t border-neutral-100 pt-2 text-[11px] text-neutral-500 dark:border-neutral-800">
            <span className="font-medium text-neutral-600 dark:text-neutral-400">
              광고 집행 시
            </span>
            {item.advanced && (
              <span>
                (광고비 {(item.advanced.adRateUsed * 100).toFixed(0)}% 가정 ·{" "}
                {won(item.advanced.adCost)}원) 마진{" "}
                <strong
                  className={
                    item.advanced.withAd > 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-rose-600 dark:text-rose-400"
                  }
                >
                  {item.advanced.withAd > 0 ? "+" : ""}
                  {won(Math.round(item.advanced.withAd))}원
                </strong>{" "}
                ({(item.advanced.withAdRate * 100).toFixed(1)}%)
              </span>
            )}
            {(item.advanced?.minRoas ?? item.minRoasAtResale) != null && (
              <span>
                · 최소 ROAS{" "}
                {((item.advanced?.minRoas ?? item.minRoasAtResale)! * 100).toFixed(0)}%
              </span>
            )}
            {(item.advanced?.tier ?? item.tierAtResale) && (
              <span>· {(item.advanced?.tier ?? item.tierAtResale)!.label}</span>
            )}
            <span className="text-neutral-400">
              최소 재판매가 기준 [계산] — 쿠팡 실판매가 아님
            </span>
          </p>
        )}

        {item?.fee ? (
          <p className="mt-2 text-[11px] text-neutral-400">
            쿠팡 카테고리 요율 {item.fee.percent}% [{item.fee.asOf.slice(0, 4)} 공식표 — 정산 실측 전
            참고] · 계약 요율 미확인 시 판매수수료 상한 10.9% + 수수료 VAT 적용
          </p>
        ) : item?.feeReason ? (
          <p className="mt-2 text-[11px] text-neutral-400">{item.feeReason}</p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-neutral-100 pt-3 dark:border-neutral-800">
          <button
            type="button"
            onClick={runMatch}
            disabled={matching || loading}
            className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {matching ? "대조 중…" : shown ? "다시 대조" : "시장가 대조 지금 실행"}
          </button>
          {shown && <span className="text-[11px] text-neutral-400">{shown.source}</span>}
          {/* 🔴 저장 여부를 말한다 — 저장이 안 됐으면 새로고침에 사라진다는 뜻이다 */}
          {match?.ok && match.persisted && (
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
              저장됨 — 다음 방문에도 유지
            </span>
          )}
          {match?.ok && match.persistWarning && (
            <span className="text-[11px] text-amber-700 dark:text-amber-400">
              {match.persistWarning}
            </span>
          )}
          {match && !match.ok && (
            <span className="text-[11px] text-amber-700 dark:text-amber-400">{match.reason}</span>
          )}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ── 상품 정보 ─────────────────────── */}
        <Panel title="상품 정보" note="도매꾹에서 상품번호로 직접 조회">
          {loading ? (
            <p className="text-sm text-neutral-500">불러오는 중…</p>
          ) : itemErr ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">{itemErr}</p>
          ) : item ? (
            <>
              <Row
                label="매입가"
                value={`${won(item.cost)}원`}
                sub={market === "dome" ? "사입" : "위탁"}
              />
              {item.tiers && item.tiers.length > 1 && (
                <div className="py-1.5 text-[11px] text-neutral-500">
                  계단가: {item.tiers.map((t) => `${t.qty}개↑ ${won(t.price)}원`).join(" · ")}
                </div>
              )}
              <Row
                label="배송비"
                value={item.shippingBearer === "S" ? "공급처 무료" : `${won(item.shippingFee)}원`}
                sub={item.shippingBearer === "S" ? undefined : "무료배송 판매자 부담"}
              />
              <Row label="재고" value={won(item.inventory)} />
              <Row
                label="최소 주문"
                value={`${item.domeMoq}개`}
                sub={`초기 ${won(item.initialCapital)}원`}
              />
              {item.resaleMinimum > 0 && (
                <Row
                  label="최소 재판매가"
                  value={`${won(item.resaleMinimum)}원`}
                  sub="공급사 하한"
                />
              )}
              <Row label="원산지" value={item.country || "—"} />
              <Row
                label="KC·전파인증"
                value="자동 확인 불가"
                sub="공급사 확인 필요"
              />
              {item.optionCount != null && (
                <Row label="옵션 수" value={`${item.optionCount}개`} />
              )}
              {item.sellerType && <Row label="공급사 과세유형" value={item.sellerType} />}
              <Row
                label="모델번호"
                value={item.modelUsable ? item.model : "❌ GTIN 막힘"}
                sub={item.modelUsable ? undefined : item.model || "모델명 없음"}
              />
              {item.categoryPath.length > 0 && (
                <p className="pt-1 text-[11px] text-neutral-400">
                  도매꾹 분류: {item.categoryPath.join(" > ")}
                  {item.categoryCode ? ` (${item.categoryCode})` : ""}
                </p>
              )}
              {item.imageReusable && (
                <p className="text-[11px] text-neutral-400">
                  이미지 사용 허용(공급사 표시) — 전건 동일 값이라 변별력 미확인, 참고만
                </p>
              )}
              {/* ⑤ 다루기 쉬움 */}
              {item.difficulty && (
                <div className="mt-2 border-t border-neutral-100 pt-2 dark:border-neutral-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-neutral-500">운영 난이도</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${DIFFICULTY_STYLE[item.difficulty.tier]}`}
                      title={[
                        ...item.difficulty.factors.map((f) => `${f.label}: ${f.reason}`),
                        ...item.difficulty.missing,
                      ].join("\n")}
                    >
                      {item.difficulty.label}
                    </span>
                  </div>
                  {item.difficulty.factors.length > 0 && (
                    <p className="mt-1 text-[11px] text-neutral-400">
                      {item.difficulty.factors.map((f) => f.label).join(" · ")}
                    </p>
                  )}
                  <p className="mt-0.5 text-[10px] text-neutral-400">
                    {item.difficulty.missing[0]}
                  </p>
                </div>
              )}
            </>
          ) : null}
        </Panel>

        {/* ── 시장가 대조 ───────────────────── */}
        <Panel title="시장가 대조" note={shown ? shown.source : "아직 대조하지 않았습니다"}>
          {shown ? (
            <>
              <Row label="매칭 상품" value={shown.market_name ?? "—"} />
              <Row
                label="시장가"
                value={shown.market_price != null ? `${won(shown.market_price)}원` : "—"}
              />
              <Row
                label="유사도"
                value={shown.similarity != null ? `${(shown.similarity * 100).toFixed(0)}%` : "—"}
              />
              <Row label="판정" value={vv?.label ?? "—"} />
              {shown.verdict_note && (
                <p className="mt-1 text-[11px] leading-snug text-neutral-500">
                  {shown.verdict_note}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-neutral-500">
              위 &ldquo;시장가 대조 지금 실행&rdquo; 을 누르면 이 상품 하나만 대조합니다.
            </p>
          )}
        </Panel>
      </div>

      {/* ── 해외 대안 — **상품명** 기준(키워드 아님) ── */}
      <Panel
        title="해외 대안 [참고]"
        note="알리익스프레스 · 테무 · 1688 — 이 상품명 기준. 원가로 쓰지 않습니다"
      >
        {loading ? (
          <p className="text-xs text-neutral-500">상품명을 확인하는 중…</p>
        ) : item?.name ? (
          <GlobalSourcing keyword={item.name} name={item.name} />
        ) : (
          <p className="text-xs text-neutral-500">
            상품명을 가져오지 못해 해외 검색을 하지 못했습니다.
          </p>
        )}
      </Panel>

      {/* 등록 게이트 — BLOCK 은 차단, GATE/CERT/AGE 는 확인 후 진행 */}
      {mustAck && !blocked && (
        <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-300">
          <input
            type="checkbox"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            className="mt-0.5 shrink-0"
          />
          <span>
            위 인허가·인증·연령 요건을 확인했고, 필요한 신고·인증번호를 공급사에서 받아
            등록하겠습니다.
          </span>
        </label>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {blocked ? (
          <>
            <span className="cursor-not-allowed rounded-lg bg-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 dark:bg-neutral-700 dark:text-neutral-400">
              ⛔ 등록 불가
            </span>
            <span className="text-xs text-red-700 dark:text-red-400">
              {legal?.hits.find((h) => h.level === "BLOCK")?.label} — 취급이 금지된 품목입니다
            </span>
          </>
        ) : mustAck && !ack ? (
          <span className="cursor-not-allowed rounded-lg bg-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 dark:bg-neutral-700 dark:text-neutral-400">
            이 상품 등록 → (위 확인 필요)
          </span>
        ) : (
          <Link
            href={newProductHref}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
          >
            이 상품 등록 →
          </Link>
        )}
        <a
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg border border-neutral-300 px-4 py-2 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-400"
        >
          도매꾹에서 보기 ↗
        </a>
      </div>
    </div>
  );
}
