"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { buildDetailHtml, type ProductSpec } from "@/lib/detailPage";

type Spec = ProductSpec;
type SpecField = Exclude<keyof Spec, "extra">;

/** 카테고리 필수 구매옵션 — 쿠팡 메타가 준 힌트만 싣는다(없는 키는 지어내지 않는다) */
interface MandatoryAttribute {
  attributeTypeName: string;
  exposureStandard?: string;
  dataType?: string;
  basicUnit?: string;
}

interface Prepared {
  no: string;
  title: string;
  /** 이 응답의 메타가 어느 카테고리 기준인지 */
  categoryCode: string | null;
  predictedCategory: { id: string; name: string } | null;
  categoryPredictionError: string | null;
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
  /** 초안 경로(draftId)일 때만 — 검수한 초안이 재료다 */
  draft: {
    id: string;
    status: string;
    keyword: string;
    price: { low: number; mid: number; high: number };
    priceBasis: string;
    marginRate: number | null;
    reviewNotes: string | null;
  } | null;
  meta: {
    mandatoryAttributes: MandatoryAttribute[];
    noticeGroups: string[];
    /** 인증 유형 원본 — 키 구성이 미확인이라 서버가 손대지 않고 넘긴 객체다 */
    certifications: unknown[];
  } | null;
  margin: { margin: number; marginRate: number; grade: string; breakEvenPrice: number } | null;
  detailImageUrls: string[];
  selectedImages: string[];
  detailHtml: string;
  blockers: string[];
}

const SPEC_FIELDS: [SpecField, string, boolean][] = [
  ["modelNo", "모델명/품번", true],
  // 🔴 브랜드는 필수가 아니다 — 비면 서버가 "노브랜드"로 보낸다(create route). 별표를 붙이면 거짓말이 된다.
  ["brand", "브랜드", false],
  ["kcCert", "KC 인증번호", false],
  ["madeIn", "제조국(원산지)", true],
  ["maker", "제조사", false],
  ["color", "색상", false],
  ["material", "재질", false],
  ["power", "전원", false],
  ["size", "크기", false],
  ["weight", "무게", false],
];

/**
 * 필수 구매옵션 자동 채움 — **라벨이 정확히 일치할 때만** 넣는다.
 * 유사어 매칭은 추측이라 하지 않는다(빈칸으로 두고 사용자가 채운다).
 */
const ATTR_PREFILL: Record<string, SpecField> = {
  "모델명": "modelNo",
  "모델명/품번": "modelNo",
  브랜드: "brand",
  색상: "color",
  재질: "material",
  크기: "size",
  무게: "weight",
};

const NOT_REQUIRED = "NOT_REQUIRED";

/** 서버(create)가 전송 직전에 거는 것과 같은 필터 — 미리보기에만 보이고 전송에서 빠지는 이미지를 없앤다 */
const isHttpUrl = (u: string) => /^https?:\/\//.test(u);

/**
 * 화면 표시용 프록시 경로 — 도매꾹 CDN 이 핫링크를 막아 원본 URL 직접 표시가 깨졌다(실측).
 * 🔴 전송값(selectedImages)은 원본 URL 그대로다 — 프록시는 **보여주기에만** 쓴다.
 */
const proxied = (u: string) => `/api/img?u=${encodeURIComponent(u)}`;

function httpUrl(raw: string | null): string {
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

function marketplaceLabel(platform: string): string {
  if (platform === "naver") return "네이버쇼핑";
  if (platform === "coupang") return "쿠팡";
  return platform || "판매처";
}

function OriginalProductRow({
  label,
  title,
  image,
  url,
  meta,
  empty,
}: {
  label: string;
  title: string;
  image: string;
  url: string;
  meta: string;
  empty?: boolean;
}) {
  return (
    <div className="grid gap-3 py-4 sm:grid-cols-[5rem_minmax(0,1fr)_auto] sm:items-center">
      <div className="flex size-20 items-center justify-center overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-neutral-50 dark:bg-neutral-800">
        {image ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={proxied(image)} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
        ) : (
          <span className="px-2 text-center text-xs leading-4 text-[var(--text-secondary)]">
            {empty ? "상품번호 필요" : "이미지 없음"}
          </span>
        )}
      </div>
      <div className="min-w-0">
        <p className="text-xs font-semibold text-[var(--accent-hover)]">{label}</p>
        <h3 className="mt-1 line-clamp-2 text-sm font-semibold leading-5 text-[var(--foreground)]">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">{meta}</p>
      </div>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-[var(--border-subtle)] px-3 text-sm font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent-hover)]"
        >
          원문 열기 ↗
        </a>
      )}
    </div>
  );
}

/** 메타의 certifications 를 select 선택지로 바꾼다. certificationType 이 없으면 만들지 않는다. */
function certOptions(raw: unknown[]): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const value = typeof o.certificationType === "string" ? o.certificationType.trim() : "";
    if (!value || value === NOT_REQUIRED) continue;
    const name = typeof o.name === "string" ? o.name : "";
    const required = typeof o.required === "string" ? o.required : "";
    out.push({
      value,
      label: `${name || value}${required ? ` · ${required}` : ""}`,
    });
  }
  return out;
}

export default function ProductRegistrar() {
  // 소싱 탐색기의 "이 상품 등록 →" 에서 넘어온 값들을 받는다
  const params = useSearchParams();
  const fromSourcing = params.get("no")?.trim() || null;
  const fromKeyword = params.get("keyword")?.trim() || null;
  // 승인 대기 화면에서 넘어온 초안 — 있으면 사양·사진·문장·권장가를 초안에서 받고 등록도 초안을 읽는다.
  const draftIdParam = params.get("draftId")?.trim() || null;
  // 소싱이 계산한 권장 판매가 — 있으면 최소 재판매가보다 우선한다
  const priceParam = (() => {
    const raw = params.get("price");
    if (!raw) return null;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  })();
  // 도매꾹 시장 구분 — dome(사입)과 supply(위탁)는 가격·조회 결과가 다르다.
  // 소싱 화면이 넘겨준 값을 그대로 쓰고, 없으면 위탁이 기본이다.
  const marketParam = params.get("market") === "dome" ? "dome" : "supply";
  const matchParam = params.get("match") === "exact"
    ? "exact"
    : params.get("match") === "similar"
      ? "similar"
      : null;
  const matchConfidence = Math.max(0, Math.min(100, Number(params.get("confidence")) || 0));
  const targetTitle = params.get("targetTitle")?.trim() ?? "";
  const targetPlatform = params.get("targetPlatform")?.trim() ?? "";
  const targetId = params.get("targetId")?.trim() ?? "";
  const targetSeller = params.get("targetSeller")?.trim() ?? "";
  const targetUrl = httpUrl(params.get("targetUrl"));
  const targetImage = httpUrl(params.get("targetImage"));
  const sourceTitle = params.get("sourceTitle")?.trim() ?? "";
  const sourceUrl = httpUrl(params.get("sourceUrl"));
  const sourceImage = httpUrl(params.get("sourceImage"));
  const requiresMatchConfirmation = matchParam === "similar";

  const [no, setNo] = useState(fromSourcing ?? "");
  const [category, setCategory] = useState(params.get("category") ?? "");
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [spec, setSpec] = useState<Spec>({});
  const [sellPrice, setSellPrice] = useState(0);
  const [noticeGroup, setNoticeGroup] = useState("");
  const [attrs, setAttrs] = useState<Record<string, string>>({});
  const [certType, setCertType] = useState(NOT_REQUIRED);
  const [summary, setSummary] = useState("");
  const [highlightText, setHighlightText] = useState("");
  const [selectedImages, setSelectedImages] = useState<string[]>([]);
  const [approve, setApprove] = useState(false);
  const [busy, setBusy] = useState<"prep" | "create" | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [showHtml, setShowHtml] = useState(false);
  const [matchConfirmed, setMatchConfirmed] = useState(matchParam !== "similar");
  const autoRan = useRef(false);

  const prepare = useCallback(async () => {
    setBusy("prep");
    setMsg(null);
    setPrep(null);
    try {
      const qs = new URLSearchParams({ no, market: marketParam });
      // 비워두면 서버가 상품명으로 쿠팡 카테고리 추천을 받아온다
      if (category.trim()) qs.set("category", category.trim());
      if (draftIdParam) qs.set("draftId", draftIdParam);
      const r = await fetch(`/api/products/prepare?${qs}`);
      const j = (await r.json()) as Prepared & { error?: string };
      if (!r.ok) {
        setMsg({ kind: "err", text: j.error ?? "실패" });
      } else {
        setPrep(j);
        const s = j.vision?.spec ?? {};
        setSpec(s);
        // 판매가 우선순위: 화면이 넘긴 값 → 초안 권장가(시세 근거) → 도매꾹 최소재판매가
        setSellPrice(priceParam ?? j.draft?.price.mid ?? j.source?.resaleMinimum ?? 0);
        setNoticeGroup(j.meta?.noticeGroups?.[0] ?? "");
        setSummary(j.vision?.summary ?? "");
        setHighlightText((j.vision?.highlights ?? []).join("\n"));
        setSelectedImages((j.selectedImages ?? []).filter(isHttpUrl));
        setCertType(NOT_REQUIRED);
        // 라벨이 정확히 일치하는 것만 채운다 — 나머지는 사용자가 직접 넣는다
        const prefill: Record<string, string> = {};
        for (const a of j.meta?.mandatoryAttributes ?? []) {
          const key = ATTR_PREFILL[a.attributeTypeName];
          const v = key ? s[key] : undefined;
          if (typeof v === "string" && v.trim()) prefill[a.attributeTypeName] = v.trim();
        }
        setAttrs(prefill);
        // 🔴 사용자가 직접 넣은 카테고리는 덮지 않는다. 비었을 때만 추천값을 채운다.
        if (!category.trim() && j.categoryCode) setCategory(j.categoryCode);
      }
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  }, [no, category, priceParam, marketParam, draftIdParam]);

  // 소싱 탐색기에서 넘어왔으면 손 안 대고 바로 분석한다
  useEffect(() => {
    if (fromSourcing && !autoRan.current) {
      autoRan.current = true;
      void prepare();
    }
  }, [fromSourcing, prepare]);

  // 편집값 → 전송값. 아래 세 값이 미리보기와 실전송의 **유일한** 입력이다.
  const summaryOut = summary.trim() || undefined;
  const highlightsOut = highlightText
    .split("\n")
    .map((h) => h.trim())
    .filter(Boolean);

  /**
   * 🔴 미리보기 = 실전송 보장.
   * 서버(create)와 **같은 순수함수**(buildDetailHtml)에 **같은 입력**을 넣는다.
   * 화면이 따로 조립하지 않으므로 여기서 본 HTML 이 그대로 올라간다.
   */
  const previewHtml = useMemo(() => {
    if (!prep) return "";
    return buildDetailHtml({
      title: prep.title,
      heroImage: prep.source.heroImage,
      detailImages: selectedImages,
      spec,
      summary: summary.trim() || undefined,
      highlights: highlightText
        .split("\n")
        .map((h) => h.trim())
        .filter(Boolean),
    });
  }, [prep, spec, summary, highlightText, selectedImages]);

  /**
   * 표시용 HTML — 전송본(previewHtml)과 내용은 같고 이미지 src 만 프록시로 바꾼다.
   * 도매꾹 CDN 핫링크 차단 때문에 원본 URL 은 앱 안에서 안 보인다(실측).
   * 🔴 전송은 previewHtml(원본 URL) 그대로다 — 쿠팡 쪽에서는 원본이 정상 로드된다.
   */
  const displayHtml = useMemo(
    () => previewHtml.replace(/src="(https?:\/\/[^"]+)"/g, (_, u: string) => `src="${proxied(u)}"`),
    [previewHtml],
  );

  // 서버 필터와 동일 조건으로 좁힌 사용 가능 이미지 목록 — 목록에 없는 것은 애초에 고를 수 없다
  const usableImages = useMemo(
    () => (prep?.detailImageUrls ?? []).filter(isHttpUrl),
    [prep],
  );
  const mandatory = prep?.meta?.mandatoryAttributes ?? [];
  const missingAttrs = mandatory.filter((a) => !(attrs[a.attributeTypeName] ?? "").trim());
  const certChoices = certOptions(prep?.meta?.certifications ?? []);
  // 🔴 재료수집 후 카테고리를 바꾸면 고시그룹·필수옵션·인증유형이 전부 이전 카테고리 기준이 된다.
  //    그 상태로 등록하면 다른 카테고리의 메타가 실려 나가므로 재수집을 강제한다.
  const categoryChanged = Boolean(
    prep?.categoryCode && category.trim() && category.trim() !== prep.categoryCode,
  );
  // 메타가 인증 항목을 가진 카테고리인데 인증번호가 비어 있다 — 차단은 아니지만(required 의미 미확인)
  // "인증 표기 정상"이라고 초록불을 켜면 거짓말이 되므로 확인을 요구한다.
  const certUnverified = certChoices.length > 0 && !spec.kcCert?.trim();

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
          market: marketParam,
          // 🔴 초안 경로면 서버가 초안의 상세페이지·사양·사진을 진실로 쓴다(검수한 것이 나간다).
          ...(prep.draft ? { draftId: prep.draft.id } : {}),
          categoryCode: Number(category),
          sellPrice,
          spec,
          summary: summaryOut,
          highlights: highlightsOut,
          images: selectedImages,
          attributes: mandatory.map((a) => ({
            attributeTypeName: a.attributeTypeName,
            attributeValueName: attrs[a.attributeTypeName] ?? "",
          })),
          certificationType: certType,
          noticeGroup,
          requestApproval: approve,
        }),
      });
      const j = await r.json();
      if (!r.ok) setMsg({ kind: "err", text: j.error ?? "등록 실패" });
      else {
        // 🔴 장부 기록 실패·고시 폴백은 조용히 넘기지 않는다
        const warn = [j.listingWarning, j.costWarning].filter(Boolean).join(" · ");
        setMsg({
          kind: "ok",
          text: `등록 완료 · 상품ID ${j.sellerProductId ?? "미확인"} — ${j.note}${warn ? ` ⚠️ ${warn}` : ""}`,
        });
      }
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  }

  // 🔴 등록 법무 게이트(SOURCING-REPORT §7 P2-6) — 서버가 최종 검증하지만 여기서 먼저 막는다
  const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;
  const certBad = Boolean(spec.kcCert && PLACEHOLDER.test(spec.kcCert));
  // 인증번호를 넣었으면 유형을 골라야 한다 — 안 고르면 "인증대상 아님"으로 허위 신고된다
  const certTypeMissing = Boolean(spec.kcCert?.trim()) && certType === NOT_REQUIRED;
  const originMissing = !spec.madeIn?.trim() || PLACEHOLDER.test(spec.madeIn ?? "");
  const soldOut = Boolean(prep && prep.source.inventory <= 0);
  const canCreate = Boolean(
    spec.modelNo &&
      sellPrice > 0 &&
      noticeGroup &&
      Number(category) > 0 &&
      !categoryChanged &&
      missingAttrs.length === 0 &&
      !certBad &&
      !certTypeMissing &&
      !originMissing &&
      !soldOut &&
      prep?.source.imageReusable === true &&
      (!requiresMatchConfirmation || matchConfirmed),
  );
  const sourceDisplayTitle = sourceTitle || prep?.title || (fromSourcing ? `도매상품 ${fromSourcing}` : "도매상품을 아직 선택하지 않았습니다");
  const sourceDisplayImage = sourceImage || prep?.source.heroImage || "";
  const sourceDisplayUrl = sourceUrl || (fromSourcing ? `https://domeggook.com/${encodeURIComponent(fromSourcing)}` : "");
  const targetMeta = [
    marketplaceLabel(targetPlatform),
    targetSeller && `판매처 ${targetSeller}`,
    priceParam && `수집 판매가 ${priceParam.toLocaleString("ko-KR")}원`,
    targetId && `상품 식별자 ${targetId}`,
  ].filter(Boolean).join(" · ");
  const sourceMeta = fromSourcing
    ? `${marketParam === "dome" ? "도매꾹 사입" : "도매매 위탁"} · 상품번호 ${fromSourcing}`
    : "아래에서 등록 원천이 될 도매상품번호를 입력하십시오.";

  return (
    <div className="space-y-6">
      {(targetTitle || fromSourcing) && (
        <section aria-labelledby="registration-origin-heading" className="overflow-hidden border-y border-[var(--border-subtle)] bg-[var(--surface)] px-1 sm:px-2">
          <header className="border-b border-[var(--border-subtle)] py-4">
            <h2 id="registration-origin-heading" className="text-base font-semibold">
              {targetTitle ? "등록할 상품 확인" : "등록 원천상품 확인"}
            </h2>
            <p className="mt-1 text-sm leading-6 text-[var(--text-secondary)]">
              {targetTitle
                ? "판매 기준으로 고른 상품과 실제 상세페이지·원가를 가져올 도매상품을 구분해 확인하십시오."
                : "선택한 도매 원문을 확인한 뒤 쿠팡 등록 정보를 작성하십시오."}
            </p>
          </header>
          {targetTitle && (
            <OriginalProductRow
              label="판매 기준상품"
              title={targetTitle}
              image={targetImage}
              url={targetUrl}
              meta={targetMeta || "판매처 상세정보 미표기"}
            />
          )}
          <div className={targetTitle ? "border-t border-[var(--border-subtle)]" : ""}>
            <OriginalProductRow
              label="등록 원천상품"
              title={sourceDisplayTitle}
              image={sourceDisplayImage}
              url={sourceDisplayUrl}
              meta={sourceMeta}
              empty={!fromSourcing}
            />
          </div>
        </section>
      )}

      <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex-1 min-w-40">
            <span className="mb-1 block text-xs font-medium text-neutral-500">등록 원천 도매상품번호</span>
            <input
              value={no}
              onChange={(e) => setNo(e.target.value)}
              placeholder="예: 12345678"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
          <label className="w-44">
            <span className="mb-1 block text-xs font-medium text-neutral-500">쿠팡 카테고리</span>
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="비우면 AI 추천"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>
          <button
            onClick={prepare}
            disabled={busy !== null || !no.trim()}
            className="rounded-lg bg-neutral-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
          >
            {busy === "prep" ? "분석 중…" : "재료 수집"}
          </button>
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          도매꾹 상세 조회 → 상세 이미지에서 사양 추출 → 카테고리 추천·필수항목 확인 → 상세페이지 생성
        </p>
        {fromKeyword && (
          <p className="mt-1 text-xs text-neutral-500">
            소싱 출처: <b>{fromKeyword}</b>
            {priceParam ? ` · 권장 판매가 ${priceParam.toLocaleString()}원` : ""}
          </p>
        )}
      </section>

      {matchParam && (
        <section className={`rounded-xl border p-4 ${matchParam === "exact" ? "border-teal-200 bg-teal-50/70" : "border-amber-300 bg-amber-50"}`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold">상품 일치도 · {matchParam === "exact" ? "동일 가능" : "유사 후보"} {Math.round(matchConfidence)}%</p>
              <p className="mt-1 text-xs leading-5 text-neutral-600">위 두 원문의 동일성 판정입니다. 등록 전 규격·구성·옵션을 최종 확인하십시오.</p>
            </div>
            <span className="rounded-md border border-current/15 bg-white/70 px-2 py-1 text-xs font-medium">
              {marketParam === "dome" ? "도매꾹 사입" : "도매매 위탁"}
            </span>
          </div>
          {requiresMatchConfirmation ? (
            <label className="mt-3 flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-white/80 px-3 py-2.5 text-sm">
              <input type="checkbox" checked={matchConfirmed} onChange={(event) => setMatchConfirmed(event.target.checked)} className="mt-0.5 size-4" />
              <span>두 원문의 규격·구성·옵션을 직접 비교했고, 이 도매 상품을 등록 원천으로 사용합니다.</span>
            </label>
          ) : (
            <p className="mt-2 text-xs leading-5 text-neutral-600">상세페이지와 원가 정보는 네이버 판매상품이 아니라 선택한 도매 상품에서 불러옵니다.</p>
          )}
        </section>
      )}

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
          {prep.draft && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-selected,#E7F4F1)] p-3 text-sm dark:bg-teal-950/30">
              <p className="font-semibold">검수한 초안 기준으로 등록합니다</p>
              <p className="mt-1 text-[var(--text-secondary)]">
                초안 <code className="font-mono text-xs">{prep.draft.id}</code> · 상태 {prep.draft.status} · 키워드 {prep.draft.keyword} ·
                권장가 {prep.draft.price.low.toLocaleString("ko-KR")}~{prep.draft.price.high.toLocaleString("ko-KR")}원
                (근거 {prep.draft.priceBasis}
                {prep.draft.marginRate != null ? ` · 마진 ${(prep.draft.marginRate * 100).toFixed(1)}%` : ""})
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                상세페이지·사양·사진은 초안에 저장된 것이 그대로 전송됩니다. 여기서 고친 사양·사진은 초안 경로에서는 반영되지 않습니다 —
                고치려면 승인 대기 화면에서 반려한 뒤 다시 만드십시오.
              </p>
              {prep.draft.reviewNotes && (
                <pre className="mt-2 whitespace-pre-wrap text-xs text-[var(--text-secondary)]">{prep.draft.reviewNotes}</pre>
              )}
            </div>
          )}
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

          <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-sm font-semibold">원본 · 마진</h2>
            <div className="mt-2 flex items-start gap-4">
              {prep.source.heroImage && isHttpUrl(prep.source.heroImage) && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={proxied(prep.source.heroImage)}
                  alt="대표이미지"
                  className="size-24 shrink-0 rounded-lg border border-neutral-200 object-cover dark:border-neutral-700"
                />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium">{prep.title}</p>
                {prep.source.heroImage && (
                  <p className="mt-1 text-[11px] text-neutral-400">
                    대표이미지 — thumb.original(600px+) · 쿠팡 대표이미지로 그대로 전송됩니다
                  </p>
                )}
              </div>
            </div>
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
              <span>
                재고{" "}
                <b className={`tabular-nums ${soldOut ? "text-red-600 dark:text-red-400" : ""}`}>
                  {prep.source.inventory.toLocaleString()}
                </b>
              </span>
              <span>상세이미지 <b>{prep.source.imageCount}</b>장</span>
              <span>이미지 사용 {prep.source.imageReusable ? "✅ 외부 마켓 사용 허용" : "⛔ 외부 마켓 사용 불가"}</span>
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
            {prep.predictedCategory ? (
              <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
                AI 추천: {prep.predictedCategory.name}{" "}
                <span className="font-mono text-neutral-400">({prep.predictedCategory.id})</span>
              </p>
            ) : prep.categoryPredictionError ? (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                카테고리 자동 추천 실패 — {prep.categoryPredictionError}
              </p>
            ) : null}
          </section>

          <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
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

          {/* ── 🔴 필수 구매옵션 (MOTA_V2 노출제한 방지) ─────────────── */}
          <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold">필수 구매옵션</h2>
              <span className="text-xs text-neutral-400">
                {mandatory.length === 0 ? "이 카테고리는 없음" : `${mandatory.length}개`}
              </span>
            </div>
            {mandatory.length === 0 ? (
              <p className="mt-2 text-xs text-neutral-500">
                {prep.meta
                  ? "쿠팡 메타에 필수 구매옵션이 없습니다."
                  : "카테고리 메타를 받지 못해 필수 구매옵션을 확인할 수 없습니다."}
              </p>
            ) : (
              <>
                <p className="mt-1 text-xs text-neutral-500">
                  비워두면 쿠팡이 <b>MOTA_V2(필수 구매옵션 미입력)</b>로 노출을 제한합니다 — 검색에
                  안 뜨는데 셀러는 모르는 상태가 됩니다.
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {mandatory.map((a) => (
                    <label key={a.attributeTypeName}>
                      <span className="mb-1 block text-xs font-medium text-neutral-500">
                        {a.attributeTypeName}
                        <span className="ml-1 text-red-500">*</span>
                        {a.basicUnit && <span className="ml-1 text-neutral-400">({a.basicUnit})</span>}
                      </span>
                      <input
                        value={attrs[a.attributeTypeName] ?? ""}
                        onChange={(e) =>
                          setAttrs({ ...attrs, [a.attributeTypeName]: e.target.value })
                        }
                        placeholder={a.exposureStandard ?? a.dataType ?? "필수"}
                        className={`w-full rounded-lg border px-3 py-1.5 text-sm dark:bg-neutral-900 ${
                          (attrs[a.attributeTypeName] ?? "").trim()
                            ? "border-neutral-300 dark:border-neutral-700"
                            : "border-red-400 dark:border-red-700"
                        }`}
                      />
                    </label>
                  ))}
                </div>
                {missingAttrs.length > 0 && (
                  <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                    미입력 {missingAttrs.length}개:{" "}
                    {missingAttrs.map((a) => a.attributeTypeName).join(", ")}
                  </p>
                )}
              </>
            )}
          </section>

          {/* ── 🔴 등록 법무 (P2-6) ─────────────────────────── */}
          <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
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

            {/* ② 인증 유형 — 하드코딩하지 않고 카테고리 메타에서 고른다 */}
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-neutral-500">
                인증 유형 (KC 인증번호를 입력했다면 반드시 선택)
              </span>
              <select
                value={certType}
                onChange={(e) => setCertType(e.target.value)}
                className={`w-full rounded-lg border px-3 py-1.5 text-sm dark:bg-neutral-900 ${
                  certTypeMissing
                    ? "border-red-400 dark:border-red-700"
                    : "border-neutral-300 dark:border-neutral-700"
                }`}
              >
                <option value={NOT_REQUIRED}>인증대상 아님</option>
                {certChoices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            {prep.meta && prep.meta.certifications.length > 0 && certChoices.length === 0 && (
              <p className="mt-1 break-all font-mono text-[10px] text-neutral-400">
                메타 certifications 원본(선택지로 변환 실패):{" "}
                {JSON.stringify(prep.meta.certifications).slice(0, 400)}
              </p>
            )}
            {certTypeMissing && (
              <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                인증번호를 입력했는데 유형이 &ldquo;인증대상 아님&rdquo;입니다 — 그대로 보내면 입력한
                번호가 버려지고 허위 신고가 됩니다.
              </p>
            )}

            {/* ③ 인증/허가 placeholder 차단 */}
            {certBad && (
              <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                인증/허가 사항에 &ldquo;상세페이지 참조&rdquo;류를 넣을 수 없습니다 —
                상품정보제공고시 Ⅳ.2 위반입니다. 공급사에서 실제 인증번호를 받아 입력하십시오.
              </p>
            )}

            {/* ④ 원산지 필수 */}
            {originMissing && (
              <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                제조국(원산지)을 입력해야 등록할 수 있습니다 — 도매처 표기를 그대로 옮겨도
                책임은 판매자에게 있습니다(대외무역법: 5년 이하 징역 또는 1억원 이하 벌금 ·
                과징금 3억).
              </p>
            )}
            {certUnverified && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                이 카테고리 메타에 인증 항목({certChoices.map((c) => c.label).join(", ")})이
                있는데 인증번호가 비어 있습니다. 인증 대상 상품이면 공급사에서 번호를 받아
                입력하십시오 — 비운 채 등록하면 &ldquo;인증대상 아님&rdquo;으로 전송됩니다.
              </p>
            )}
            {!certBad && !certTypeMissing && !originMissing && !certUnverified && (
              <p className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-400">
                법무 필드 확인 완료 — 고지문 자동 삽입 · 인증 표기 정상 · 원산지 입력됨
              </p>
            )}
          </section>

          {/* ── 상세페이지 편집 (미리보기 = 실전송) ─────────────── */}
          <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold">상세페이지</h2>
              <span className="text-xs text-neutral-400">
                여기서 본 그대로 전송됩니다 (같은 생성기 · 같은 입력)
              </span>
            </div>
            <div className="mt-3 grid gap-3">
              <label>
                <span className="mb-1 block text-xs font-medium text-neutral-500">한 줄 소개</span>
                <input
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="비우면 표시하지 않습니다"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                />
              </label>
              <label>
                <span className="mb-1 block text-xs font-medium text-neutral-500">
                  핵심 포인트 <span className="text-neutral-400">(한 줄에 하나)</span>
                </span>
                <textarea
                  value={highlightText}
                  onChange={(e) => setHighlightText(e.target.value)}
                  rows={4}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                />
              </label>
            </div>

            <div className="mt-4">
              <p className="text-xs font-medium text-neutral-500">
                상세 이미지 — 선택 {selectedImages.length} / 전체 {usableImages.length}장
              </p>
              <p className="mt-1 text-[11px] text-neutral-400">
                도매꾹 상세에는 공급사 추천상품 배너가 섞여 있습니다. 기본값은 앞 8장이며 남의 상품
                배너는 체크를 해제하십시오.
              </p>
              <div className="mt-2 max-h-96 overflow-y-auto rounded-lg border border-neutral-200 p-2 dark:border-neutral-700">
                <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
                  {usableImages.map((u, i) => {
                    const on = selectedImages.includes(u);
                    return (
                      <label
                        key={u}
                        title={u}
                        className={`group relative block cursor-pointer overflow-hidden rounded-lg border-2 transition ${
                          on
                            ? "border-blue-500 dark:border-blue-400"
                            : "border-transparent opacity-55 hover:opacity-90"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={(e) =>
                            setSelectedImages(
                              e.target.checked
                                ? // 원래 순서를 유지한다 — 상세페이지 이미지 순서가 곧 설명 순서다
                                  usableImages.filter(
                                    (x) => x === u || selectedImages.includes(x),
                                  )
                                : selectedImages.filter((x) => x !== u),
                            )
                          }
                          className="sr-only"
                        />
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={proxied(u)}
                          alt={`상세 이미지 ${i + 1}`}
                          loading="lazy"
                          className="aspect-square w-full bg-neutral-100 object-cover dark:bg-neutral-800"
                        />
                        <span
                          className={`absolute left-1 top-1 grid size-5 place-items-center rounded-full text-[10px] font-bold ${
                            on
                              ? "bg-blue-500 text-white"
                              : "bg-black/40 text-white/80 group-hover:bg-black/60"
                          }`}
                          aria-hidden
                        >
                          {on ? selectedImages.indexOf(u) + 1 : i + 1}
                        </span>
                      </label>
                    );
                  })}
                </div>
                {usableImages.length === 0 && (
                  <p className="p-2 text-xs text-neutral-500">상세 이미지를 찾지 못했습니다.</p>
                )}
              </div>
            </div>
          </section>

          <section className="border-y border-neutral-200 bg-white px-1 py-4 sm:px-2 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-sm font-semibold">등록 설정</h2>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="w-40">
                <span className="mb-1 block text-xs font-medium text-neutral-500">
                  판매가{priceParam ? " (소싱 권장가)" : ""}
                </span>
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
              <ul className="mt-2 space-y-0.5 text-xs text-red-600 dark:text-red-400">
                {!spec.modelNo && <li>· 모델명이 필요합니다</li>}
                {!(sellPrice > 0) && <li>· 판매가가 필요합니다</li>}
                {!(Number(category) > 0) && <li>· 쿠팡 카테고리 코드가 필요합니다</li>}
                {categoryChanged && (
                  <li>
                    · 카테고리가 재료수집 시점({prep.categoryCode})과 다릅니다 — [재료 수집]을
                    다시 눌러 새 카테고리의 고시그룹·필수옵션을 받아오십시오
                  </li>
                )}
                {!noticeGroup && <li>· 상품정보고시 그룹이 필요합니다</li>}
                {missingAttrs.length > 0 && (
                  <li>· 필수 구매옵션 미입력: {missingAttrs.map((a) => a.attributeTypeName).join(", ")}</li>
                )}
                {soldOut && <li>· 품절 상품은 등록할 수 없습니다</li>}
                {!prep.source.imageReusable && <li>· 공급사가 상세이미지 외부 마켓 사용을 허용하지 않았습니다</li>}
                {requiresMatchConfirmation && !matchConfirmed && <li>· 유사 후보의 규격·구성 확인이 필요합니다</li>}
                {(certBad || certTypeMissing || originMissing) && <li>· 등록 법무 항목을 확인하십시오</li>}
              </ul>
            )}
          </section>

          {showHtml && (
            <section className="overflow-hidden border-y border-neutral-200 bg-white dark:border-neutral-800">
              <div className="border-b border-neutral-200 px-4 py-2 text-xs font-medium text-neutral-500 dark:border-neutral-800">
                상세페이지 미리보기 — 이 HTML 이 그대로 전송됩니다
              </div>
              <div
                className="max-h-[600px] overflow-y-auto bg-white"
                dangerouslySetInnerHTML={{ __html: displayHtml }}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
}
