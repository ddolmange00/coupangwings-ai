"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

interface Spec {
  brand?: string;
  modelNo?: string;
  kcCert?: string;
  material?: string;
  color?: string;
  power?: string;
  size?: string;
  weight?: string;
  madeIn?: string;
  maker?: string;
}

interface Prepared {
  no: string;
  title: string;
  source: {
    priceSupply: number;
    resaleMinimum: number;
    shippingFee: number;
    shippingBearer: string;
    inventory: number;
    apiModel: string;
    imageReusable: boolean;
    heroImage: string;
    categoryPath: string[];
    imageCount: number;
  };
  vision: { spec?: Spec; summary?: string; highlights?: string[]; missing?: string[]; error?: string };
  meta: { mandatoryAttributes: string[]; noticeGroups: string[] } | null;
  margin: { margin: number; marginRate: number; grade: string; breakEvenPrice: number } | null;
  detailHtml: string;
  blockers: string[];
}

const SPEC_FIELDS: [keyof Spec, string, boolean][] = [
  ["modelNo", "모델명/품번", true],
  ["brand", "브랜드", true],
  ["kcCert", "KC 인증번호", false],
  ["madeIn", "제조국(원산지)", true],
  ["maker", "제조사", false],
  ["color", "색상", false],
  ["material", "재질", false],
  ["power", "전원", false],
  ["size", "크기", false],
  ["weight", "무게", false],
];

export default function ProductRegistrar() {
  // 소싱 탐색기의 "이 상품 등록 →" 에서 넘어온 상품번호를 받는다
  const params = useSearchParams();
  const fromSourcing = params.get("no");

  const [no, setNo] = useState(fromSourcing ?? "10194262");
  const [category, setCategory] = useState(params.get("category") ?? "66680");
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [spec, setSpec] = useState<Spec>({});
  const [sellPrice, setSellPrice] = useState(0);
  const [noticeGroup, setNoticeGroup] = useState("");
  const [approve, setApprove] = useState(false);
  const [busy, setBusy] = useState<"prep" | "create" | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [showHtml, setShowHtml] = useState(false);
  const autoRan = useRef(false);

  const prepare = useCallback(async () => {
    setBusy("prep");
    setMsg(null);
    setPrep(null);
    try {
      const r = await fetch(
        `/api/products/prepare?no=${encodeURIComponent(no)}&category=${encodeURIComponent(category)}`,
      );
      const j = await r.json();
      if (!r.ok) {
        setMsg({ kind: "err", text: j.error ?? "실패" });
      } else {
        setPrep(j);
        setSpec(j.vision?.spec ?? {});
        setSellPrice(j.source?.resaleMinimum ?? 0);
        setNoticeGroup(j.meta?.noticeGroups?.[0] ?? "");
      }
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  }, [no, category]);

  // 소싱 탐색기에서 넘어왔으면 손 안 대고 바로 분석한다
  useEffect(() => {
    if (fromSourcing && !autoRan.current) {
      autoRan.current = true;
      void prepare();
    }
  }, [fromSourcing, prepare]);

  async function create() {
    if (!prep) return;
    setBusy("create");
    setMsg(null);
    try {
      const r = await fetch("/api/products/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          no: prep.no,
          categoryCode: Number(category),
          sellPrice,
          spec,
          summary: prep.vision?.summary,
          highlights: prep.vision?.highlights,
          noticeGroup,
          requestApproval: approve,
        }),
      });
      const j = await r.json();
      if (!r.ok) setMsg({ kind: "err", text: j.error ?? "등록 실패" });
      else setMsg({ kind: "ok", text: `등록 완료 · 상품ID ${j.sellerProductId} — ${j.note}` });
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  }

  // 🔴 등록 법무 게이트(SOURCING-REPORT §7 P2-6) — 서버가 최종 검증하지만 여기서 먼저 막는다
  const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;
  const certBad = Boolean(spec.kcCert && PLACEHOLDER.test(spec.kcCert));
  const originMissing = !spec.madeIn?.trim() || PLACEHOLDER.test(spec.madeIn ?? "");
  const canCreate = Boolean(
    spec.modelNo && sellPrice > 0 && noticeGroup && !certBad && !originMissing,
  );

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex-1 min-w-40">
            <span className="mb-1 block text-xs font-medium text-neutral-500">도매꾹 상품번호</span>
            <input
              value={no}
              onChange={(e) => setNo(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
          <label className="w-36">
            <span className="mb-1 block text-xs font-medium text-neutral-500">쿠팡 카테고리</span>
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
          <button
            onClick={prepare}
            disabled={busy !== null}
            className="rounded-lg bg-neutral-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
          >
            {busy === "prep" ? "분석 중…" : "재료 수집"}
          </button>
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          도매꾹 상세 조회 → 상세 이미지에서 사양 추출 → 카테고리 필수항목 확인 → 상세페이지 생성
        </p>
      </section>

      {msg && (
        <p
          className={`rounded-lg px-3 py-2 text-sm ${
            msg.kind === "ok"
              ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400"
              : "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400"
          }`}
        >
          {msg.text}
        </p>
      )}

      {prep && (
        <>
          {prep.blockers.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800/50 dark:bg-amber-950/30">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-300">
                채워야 할 것
              </p>
              <ul className="mt-1 space-y-0.5 text-sm text-amber-800 dark:text-amber-400">
                {prep.blockers.map((b) => (
                  <li key={b}>· {b}</li>
                ))}
              </ul>
            </div>
          )}

          <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-sm font-semibold">원본 · 마진</h2>
            <p className="mt-1 text-sm font-medium">{prep.title}</p>
            <div className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
              <span>매입 <b className="tabular-nums">{prep.source.priceSupply.toLocaleString()}</b>원</span>
              <span>최소판매 <b className="tabular-nums">{prep.source.resaleMinimum.toLocaleString()}</b>원</span>
              <span>
                배송{" "}
                {prep.source.shippingBearer === "P" ? (
                  <b className="text-red-600 dark:text-red-400">선불 {prep.source.shippingFee.toLocaleString()}원</b>
                ) : (
                  <b>착불</b>
                )}
              </span>
              <span>재고 <b className="tabular-nums">{prep.source.inventory.toLocaleString()}</b></span>
              <span>상세이미지 <b>{prep.source.imageCount}</b>장</span>
              <span>이미지 사용 {prep.source.imageReusable ? "✅ 허용" : "⚠️ 미확인"}</span>
              {prep.margin && (
                <span className="sm:col-span-3">
                  개당 마진{" "}
                  <b className={prep.margin.margin > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
                    {prep.margin.margin.toLocaleString()}원 ({(prep.margin.marginRate * 100).toFixed(1)}%)
                  </b>
                  <span className="ml-2 text-neutral-400">
                    손익분기 {prep.margin.breakEvenPrice.toLocaleString()}원
                  </span>
                </span>
              )}
            </div>
            <p className="mt-2 font-mono text-[11px] text-neutral-400">
              도매꾹 model 필드 = {JSON.stringify(prep.source.apiModel)} · 카테고리{" "}
              {prep.source.categoryPath.join(" > ")}
            </p>
          </section>

          <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold">이미지에서 추출한 사양</h2>
              {prep.vision.error ? (
                <span className="text-xs text-red-600 dark:text-red-400">{prep.vision.error}</span>
              ) : (
                <span className="text-xs text-neutral-400">수정 가능</span>
              )}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {SPEC_FIELDS.map(([k, label, required]) => (
                <label key={k}>
                  <span className="mb-1 block text-xs font-medium text-neutral-500">
                    {label}
                    {required && <span className="ml-1 text-red-500">*</span>}
                  </span>
                  <input
                    value={spec[k] ?? ""}
                    onChange={(e) => setSpec({ ...spec, [k]: e.target.value })}
                    placeholder={required ? "필수" : "—"}
                    className={`w-full rounded-lg border px-3 py-1.5 text-sm dark:bg-neutral-900 ${
                      required && !spec[k]
                        ? "border-red-400 dark:border-red-700"
                        : "border-neutral-300 dark:border-neutral-700"
                    }`}
                  />
                </label>
              ))}
            </div>
          </section>

          {/* ── 🔴 등록 법무 (P2-6) ─────────────────────────── */}
          <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-sm font-semibold">등록 법무 — 빠지면 등록할 수 없습니다</h2>

            {/* ① 위탁판매 고지 — 끌 수 없다 */}
            <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-700 dark:bg-neutral-800/50">
              <div className="flex items-start gap-2">
                <input type="checkbox" checked readOnly disabled className="mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-medium">
                    위탁판매 고지문 자동 삽입 <span className="text-neutral-400">(해제 불가)</span>
                  </p>
                  <p
                    className="mt-1 text-[11px] leading-relaxed text-neutral-600 dark:text-neutral-400"
                    title="구매자 배송정보를 공급사에 넘기는 것이 위탁의 동작입니다. 고지 없이 하면 개인정보보호법 위반이며, 합의금 50만원/건 실사례와 이를 노린 조직적 수법이 존재합니다(민변 1차 신고)."
                  >
                    &ldquo;이 상품은 위탁판매 상품으로, 주문 정보(수령인·주소·연락처)가 배송을 위해
                    공급사에 제공됩니다&rdquo; 문구가 상세설명 하단에 자동으로 들어갑니다.
                  </p>
                  <p className="mt-1 text-[10px] text-neutral-400">
                    개인정보보호법 — 고지 없이 제3자 제공 시 형사 리스크(합의금 실사례 있음)
                  </p>
                </div>
              </div>
            </div>

            {/* ② 인증/허가 placeholder 차단 */}
            {certBad && (
              <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                인증/허가 사항에 &ldquo;상세페이지 참조&rdquo;류를 넣을 수 없습니다 —
                상품정보제공고시 Ⅳ.2 위반입니다. 공급사에서 실제 인증번호를 받아 입력하십시오.
              </p>
            )}

            {/* ③ 원산지 필수 */}
            {originMissing && (
              <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                제조국(원산지)을 입력해야 등록할 수 있습니다 — 도매처 표기를 그대로 옮겨도
                책임은 판매자에게 있습니다(대외무역법: 5년 이하 징역 또는 1억원 이하 벌금 ·
                과징금 3억).
              </p>
            )}
            {!certBad && !originMissing && (
              <p className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-400">
                법무 필드 확인 완료 — 고지문 자동 삽입 · 인증 표기 정상 · 원산지 입력됨
              </p>
            )}
          </section>

          <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-sm font-semibold">등록 설정</h2>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="w-40">
                <span className="mb-1 block text-xs font-medium text-neutral-500">판매가</span>
                <input
                  type="number"
                  value={sellPrice}
                  onChange={(e) => setSellPrice(Number(e.target.value))}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                />
              </label>
              <label className="flex-1 min-w-48">
                <span className="mb-1 block text-xs font-medium text-neutral-500">상품정보고시 그룹</span>
                <select
                  value={noticeGroup}
                  onChange={(e) => setNoticeGroup(e.target.value)}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                >
                  {(prep.meta?.noticeGroups ?? []).map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {prep.meta && (
              <p className="mt-2 text-xs text-neutral-500">
                이 카테고리 필수 구매옵션: <b>{prep.meta.mandatoryAttributes.join(", ") || "없음"}</b>
              </p>
            )}

            <label className="mt-4 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm dark:border-red-800/50 dark:bg-red-950/30">
              <input
                type="checkbox"
                checked={approve}
                onChange={(e) => setApprove(e.target.checked)}
                className="mt-0.5"
              />
              <span className="text-red-800 dark:text-red-400">
                <b>승인요청까지 보내기</b> — 체크하면 심사에 올라가고 승인 시{" "}
                <b>실제 판매에 노출</b>됩니다. 체크하지 않으면 임시저장만 됩니다.
              </span>
            </label>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                onClick={create}
                disabled={busy !== null || !canCreate}
                className="rounded-lg bg-neutral-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
              >
                {busy === "create" ? "등록 중…" : approve ? "등록 + 승인요청" : "임시저장으로 등록"}
              </button>
              <button
                onClick={() => setShowHtml((v) => !v)}
                className="rounded-lg border border-neutral-300 px-4 py-2 text-sm dark:border-neutral-700"
              >
                {showHtml ? "상세페이지 닫기" : "상세페이지 미리보기"}
              </button>
            </div>
            {!canCreate && (
              <p className="mt-2 text-xs text-red-600 dark:text-red-400">
                모델명 · 판매가 · 고시그룹이 있어야 등록할 수 있습니다.
              </p>
            )}
          </section>

          {showHtml && (
            <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800">
              <div className="border-b border-neutral-200 px-4 py-2 text-xs font-medium text-neutral-500 dark:border-neutral-800">
                상세페이지 미리보기
              </div>
              <div
                className="max-h-[600px] overflow-y-auto bg-white"
                dangerouslySetInnerHTML={{ __html: prep.detailHtml }}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
}
