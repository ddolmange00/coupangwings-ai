import type { DatabaseSync } from "node:sqlite";
import { buildSections, type CopyDeps, type CopyFacts } from "./draftCopy.ts";
import { classifyDetailImages, sharedImages } from "./detailPage.ts";
import { renderDraft } from "./draftRender.ts";
import { draftFrom, saveDraft, saveSections, type ProductDraft } from "./productDraft.ts";
import type { ProductDetail, ProductDetailDeps } from "./productResolve.ts";
import { resolveProductDetail, resolveProducts } from "./productResolve.ts";

/**
 * **키워드 하나 → 등록 직전 초안까지** 한 번에 흐르는 실행부.
 *
 * 🔴 지금까지 조각은 다 있었는데 **이어져 있지 않았다.** 목록·상세·초안·조각·검수가 각자
 *    다른 스크립트로만 돌아서, 사람이 손으로 이어 붙여야 "상세페이지 하나"가 나왔다.
 *    대표님 목표(2026-09-03)는 그 손을 없애는 것이다 —
 *    "키워드 발굴 + 상품 발굴 → 상세페이지 등록까지 매끄럽게".
 *
 * 🔴 **등록은 하지 않는다.** 여기까지가 자동이고, 실제 전송은 사람이 승인한 뒤다
 *    (되돌릴 수 없는 바깥 행위라 자동화의 경계가 여기다).
 */

export interface RunStep {
  /** 어느 상품에서 무슨 일이 있었나 */
  title: string;
  no: string;
  ok: boolean;
  /** 사람이 읽는 한 줄. 실패면 왜 멈췄는지가 들어간다. */
  note: string;
  draft: ProductDraft | null;
  /** 등록에 필요한데 없는 것 */
  missing: string[];
}

export interface RunResult {
  keyword: string;
  /** 목록에서 본 상품 수 */
  scanned: number;
  /** 상세까지 연 수 */
  opened: number;
  /** 초안이 만들어진 수 */
  drafted: number;
  /** 등록에 필요한 것이 다 갖춰진 수 */
  ready: number;
  steps: RunStep[];
  /** 도중에 못 한 것들 — 조용히 넘기지 않는다 */
  failures: string[];
}

export interface RunDeps extends ProductDetailDeps, CopyDeps {
  /** 공급사 상세설명의 이미지. 없으면 사진 없는 초안이 된다. */
  detailImages: (no: string, market: "supply" | "dome") => Promise<string[]>;
}

export interface RunInput {
  keyword: string;
  /** 상세까지 열 개수. 상세 한 건이 비싸므로 기본을 작게 둔다. */
  take?: number;
  minMarginRate?: number;
  /** 이미 본 상품의 이미지들 — 공급사 공통 배너를 가리는 데 쓴다(호출부가 누적해 넘긴다). */
  seenImages?: { no: string; urls: string[] }[];
}

function factsFrom(
  detail: ProductDetail,
  images: { main: string | null; detail: string[] },
): CopyFacts {
  return {
    optionCount: detail.listing?.optionCount ?? 1,
    country: detail.listing?.country ?? "",
    manufacturer: detail.listing?.manufacturer ?? "",
    model: detail.listing?.model ?? null,
    categoryPath: detail.listing?.categoryPath ?? [],
    shipFee: detail.supply?.shipFee ?? null,
    shipBearer: detail.supply?.shipBearer ?? null,
    returnShippingFee: detail.operations?.returnShippingFee ?? null,
    marketTitles: (detail.band?.samples ?? []).map((s) => s.title),
    mainImage: images.main,
    detailImages: images.detail,
  };
}

export async function runSourcing(
  db: DatabaseSync,
  input: RunInput,
  deps: RunDeps,
): Promise<RunResult> {
  const keyword = input.keyword;
  const take = input.take ?? 3;
  const seen = [...(input.seenImages ?? [])];
  const steps: RunStep[] = [];
  const failures: string[] = [];

  const list = await resolveProducts(
    db,
    { keyword, limit: 60, minMarginRate: input.minMarginRate ?? 0 },
    deps,
  );
  if (!list.ok) {
    return { keyword, scanned: 0, opened: 0, drafted: 0, ready: 0, steps, failures: [list.reason] };
  }

  let opened = 0;
  for (const row of list.data.slice(0, take)) {
    const [origin, no] = row.id.split(":");
    const market = origin === "supply" ? "supply" : "dome";
    const step: RunStep = { title: row.title, no, ok: false, note: "", draft: null, missing: [] };
    steps.push(step);

    const detail = await resolveProductDetail(
      db,
      { keyword, origin: origin as "supply" | "dome", no, minMarginRate: input.minMarginRate ?? 0.15 },
      deps,
    );
    if (!detail.ok) {
      step.note = `상세 조회 실패 — ${detail.reason}`;
      continue;
    }
    opened += 1;

    const draft = draftFrom(detail.data, keyword);
    if (!draft) {
      step.note = "초안 불가 — 살 곳이나 팔 값이 없습니다";
      continue;
    }

    /**
     * 🔴 사용권이 없으면 사진을 아예 안 싣는다. 공급사가 허락하지 않은 이미지를 쓰면
     *    저작권 문제이고, listing.blockers 가 이미 그 사유로 등록을 막는다.
     */
    let main: string | null = null;
    let pictures: string[] = [];
    let imageNote = "이미지 사용권 없음";
    if (detail.data.listing?.imageReusable) {
      main = detail.data.listing.image ?? null;
      try {
        const urls = await deps.detailImages(no, market);
        seen.push({ no, urls });
        const picked = classifyDetailImages(urls, sharedImages(seen));
        pictures = picked.product;
        imageNote = `사진 ${picked.product.length}장(원본 ${urls.length}장)`;
      } catch (error) {
        imageNote = `사진 조회 실패 — ${error instanceof Error ? error.message : String(error)}`;
        failures.push(`${row.title.slice(0, 20)} — ${imageNote}`);
      }
    }

    const saved = saveDraft(db, draft);
    if (!saved.saved) {
      step.note = `저장 안 됨 — ${saved.reason}`;
      continue;
    }

    // 🔴 카피가 실패해도 초안은 산다. 사실 조각만으로도 사람이 검토하고 손으로 쓸 수 있다.
    const built = await buildSections(draft, factsFrom(detail.data, { main, detail: pictures }), deps);
    if (built.sections.length) saveSections(db, draft.id, built.sections);
    if (built.reason) failures.push(`${row.title.slice(0, 20)} — ${built.reason}`);

    const withSections: ProductDraft = { ...draft, sections: built.sections };
    const rendered = renderDraft(withSections);
    step.draft = withSections;
    step.missing = rendered.missing;
    step.ok = rendered.missing.length === 0;
    step.note = `${imageNote} · 조각 ${built.sections.length}개 · 근거 ${draft.priceBasis} · ${step.ok ? "등록 준비 완료" : `부족 ${rendered.missing.length}건`}`;
  }

  return {
    keyword,
    scanned: list.data.length,
    opened,
    drafted: steps.filter((s) => s.draft).length,
    ready: steps.filter((s) => s.ok).length,
    steps,
    failures,
  };
}
