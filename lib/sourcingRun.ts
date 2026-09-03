import type { DatabaseSync } from "node:sqlite";
import { buildSections, type CopyDeps, type CopyFacts } from "./draftCopy.ts";
import { classifyDetailImages, sharedImages } from "./detailPage.ts";
import { renderDraft } from "./draftRender.ts";
import { draftFrom, recordReview, saveDraft, saveSections, type ProductDraft } from "./productDraft.ts";
import { reviewDraft, reviewNote, type DraftReview, type ReviewDeps } from "./draftReview.ts";
import { keywordShape } from "./grade.ts";
import type { ProductDetail, ProductDetailDeps } from "./productResolve.ts";
import { classifyMarket, resolveProductDetail, resolveProducts } from "./productResolve.ts";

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
  /**
   * 검수 결과. 🔴 **재료가 갖춰진 것과 팔 만한 것은 다르다.**
   *    실측(2026-09-03): 러너가 "등록 준비 완료" 2건을 냈는데 마진이 각각
   *    **-13.3%(역마진)** 과 **+72%(리뷰 0건 짝이라 아무도 안 사는 값)** 이었다.
   *    재료만 보고 준비됐다고 하면 사람이 그대로 올린다.
   */
  review: DraftReview | null;
}

export interface RunResult {
  keyword: string;
  /** 목록에서 본 상품 수 */
  scanned: number;
  /** 상세까지 연 수 */
  opened: number;
  /** 초안이 만들어진 수 */
  drafted: number;
  /** 등록에 필요한 것이 다 갖춰지고 **검수도 통과한** 수 */
  ready: number;
  /** 검수가 접으라고 한 수 */
  dropped: number;
  steps: RunStep[];
  /** 도중에 못 한 것들 — 조용히 넘기지 않는다 */
  failures: string[];
}

export interface RunDeps extends ProductDetailDeps, CopyDeps {
  /** 공급사 상세설명의 이미지. 없으면 사진 없는 초안이 된다. */
  detailImages: (no: string, market: "supply" | "dome") => Promise<string[]>;
  /**
   * 밴드에 형태가 다른 것이 섞였는지 LLM 에게 묻는다(선택).
   * 없으면 그 검사만 건너뛴다 — 검수 전체가 죽지 않는다.
   */
  doubtBand?: ReviewDeps["doubtBand"];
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

  /**
   * 🔴 **LLM 이 한 번 죽으면 그 실행에서는 다시 부르지 않는다.**
   *    실측(2026-09-03): Ollama 가 `/api/chat` 에 무응답이라 카피 180초 + 밴드검사 180초씩
   *    타임아웃을 기다렸다 — 상품 한 건에 6분이 그냥 날아간다. 죽은 줄 아는데 계속 부르는 것은
   *    "매끄럽게"의 반대다. 한 번 실패하면 그 사실을 한 줄로 남기고 건너뛴다.
   */
  let llmDead: string | null = null;
  const guardedWrite: CopyDeps["write"] = async (system, user) => {
    if (llmDead) throw new Error(`LLM 을 건너뜁니다 — ${llmDead}`);
    try {
      return await deps.write(system, user);
    } catch (error) {
      llmDead = error instanceof Error ? error.message : String(error);
      throw error;
    }
  };
  const guardedDoubt: RunDeps["doubtBand"] = deps.doubtBand
    ? async (title, samples) => {
        if (llmDead) return { suspect: [], failures: [`LLM 을 건너뜁니다 — ${llmDead}`] };
        const r = await deps.doubtBand!(title, samples);
        // doubtBand 는 던지지 않고 failures 로 알린다 — 전부 실패면 LLM 이 죽은 것이다.
        if (r.suspect.length === 0 && r.failures.length > 0) llmDead = r.failures[0];
        return r;
      }
    : undefined;

  const list = await resolveProducts(
    db,
    { keyword, limit: 60, minMarginRate: input.minMarginRate ?? 0 },
    deps,
  );
  if (!list.ok) {
    return { keyword, scanned: 0, opened: 0, drafted: 0, ready: 0, dropped: 0, steps, failures: [list.reason] };
  }

  let opened = 0;
  for (const row of list.data.slice(0, take)) {
    const [origin, no] = row.id.split(":");
    const market = origin === "supply" ? "supply" : "dome";
    const step: RunStep = { title: row.title, no, ok: false, note: "", draft: null, missing: [], review: null };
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
    const built = await buildSections(draft, factsFrom(detail.data, { main, detail: pictures }), {
      write: guardedWrite,
    });
    if (built.sections.length) saveSections(db, draft.id, built.sections);
    if (built.reason) failures.push(`${row.title.slice(0, 20)} — ${built.reason}`);

    const withSections: ProductDraft = { ...draft, sections: built.sections };
    const rendered = renderDraft(withSections);
    step.draft = withSections;
    step.missing = rendered.missing;

    /**
     * 🔴 **재료가 갖춰진 것과 팔 만한 것은 다르다.** 여기서 검수까지 돌려야 한 줄이 완성된다.
     *    방금 조회한 값이 캐시에 있으므로 재조회 비용은 크지 않다.
     *    검수를 뺐을 때 실측(2026-09-03): "등록 준비 완료" 2건의 마진이 -13.3%(역마진)와
     *    +72%(리뷰 0건 짝이라 아무도 안 사는 값)였다 — 그대로 올렸으면 둘 다 손해다.
     */
    try {
      const review = await reviewDraft(withSections, {
        fetchSupply: async (supplyNo, source) => {
          const m = source === "도매매" ? "supply" : "dome";
          const r = await deps.supplyDetail(supplyNo, m);
          if (!r.ok) throw new Error(r.reason);
          const p = m === "supply" ? r.data.priceSupply : r.data.priceDome;
          return {
            alive: r.data.inventory > 0,
            price: p > 0 ? p : null,
            shipFee: r.data.shippingFee ?? null,
            shipBearer: r.data.shippingBearer ?? null,
          };
        },
        fetchMarket: async (title, anchor) => {
          const r = await deps.searchMarket(title, anchor);
          if (!r.ok) return null;
          const rows = r.data.items
            .filter((i) => i.price > 0)
            .map((i) => ({
              name: i.title, price: i.price, source: r.data.source, link: i.link,
              rating: i.rating ?? null, reviewCount: i.reviewCount ?? null,
            }));
          const { confirmed, band } = classifyMarket(title, rows, 0, anchor);
          if (confirmed) return { median: confirmed.row.price, sampleN: 1 };
          return band ? { median: band.median, sampleN: band.samples.length } : null;
        },
        doubtBand: guardedDoubt,
        now: deps.now,
      });
      step.review = review;
      // 🔴 검수가 "확인 못 함"으로 남긴 것을 러너 요약으로 올린다. 검수는 조회 실패를
      //    삼키도록 설계돼 있어서(죽지 않게) 여기서 안 올리면 조용히 사라진다.
      for (const f of review.now.failures) failures.push(`${row.title.slice(0, 20)} — 검수: ${f}`);
      // 🔴 검수 결과를 초안에 기록한다. 다음에 열었을 때 왜 그런지 알 수 있어야 한다.
      recordReview(db, draft.id, review.verdict === "drop" ? "dropped" : "ai_reviewed", reviewNote(review));
    } catch (error) {
      failures.push(`${row.title.slice(0, 20)} — 검수 실패: ${error instanceof Error ? error.message : String(error)}`);
    }

    const blocked = step.review?.verdict === "drop";
    step.ok = rendered.missing.length === 0 && !blocked;
    const verdictWord = blocked ? "검수가 접었습니다" : step.review?.verdict === "fix" ? "사람이 볼 것 있음" : "검수 통과";
    step.note = `${imageNote} · 조각 ${built.sections.length}개 · 근거 ${draft.priceBasis} · ${verdictWord}${rendered.missing.length ? ` · 부족 ${rendered.missing.length}건` : ""}`;
  }

  return {
    keyword,
    scanned: list.data.length,
    opened,
    drafted: steps.filter((s) => s.draft).length,
    ready: steps.filter((s) => s.ok).length,
    dropped: steps.filter((s) => s.review?.verdict === "drop").length,
    steps,
    failures,
  };
}


/**
 * **자동으로 키워드를 고른다** — 대표님 목표의 "카테고리 탐색 및 키워드 검색으로 상품 발굴까지".
 *
 * 🔴 저장된 분류(keyword_category)를 **1순위**로 쓴다. 접미사 규칙만으로는 턱없이 모자랐다 —
 *    실측(2026-09-03, 최신 스냅샷 상위 60건): 규칙 게이트가 막은 것은 **3건뿐**이었고
 *    "고양이의날 · 장염증상 · 포메라니안 · 식자재마트 · 닭도리탕"이 그대로 남았다.
 *    is_product·sourcing_fit 을 함께 쓰면 상위 25건 중 비상품이 "속눈썹연장" 정도로 줄었다
 *    (**약 92%**). 규칙은 그 위에 얹어 분류가 놓친 **접미사가 결정적인** 서비스·장소를 더 거른다.
 *
 * 🔴 **규칙이 다 잡지는 못한다.** "속눈썹연장"은 SERVICE_SUFFIX 가 일부러 놓친 것이다 —
 *    "연장"을 넣으면 물호스연장·수도꼭지연장 같은 진짜 부품이 함께 죽는다(grade.ts 주석 참조).
 *    남는 오분류는 사전에 잡으려 하지 않는다. 도매에 그 상품이 없으면 목록이 0건이라
 *    상세를 안 열고 넘어간다 — 비용은 도매 검색 1회다.
 *
 * 🔴 **카테고리 경로(cat_path)는 믿지 않는다.** 같은 실측에서 세탁세제→"김치통",
 *    리모와캐리어→"반려동물 이동용품", 루메나무선선풍기→"바인더" 로 나왔다.
 *    판정(is_product/sourcing_fit)만 쓰고 경로는 쓰지 않는다.
 *
 * 🔴 남은 오분류는 **파이프라인이 자연히 걸러낸다** — 도매에 그 상품이 없으면 목록이 0건이라
 *    상세를 안 연다. 비용은 도매 검색 1회다. 완벽한 사전 판정을 시도하는 것보다 싸다.
 */
export interface PickKeywordsInput {
  limit?: number;
  /** 검색량 하한 — 너무 작으면 팔아도 안 팔린다 */
  minVolume?: number;
  /**
   * 검색량 상한 — 너무 크면 대기업·브랜드가 잡고 있어 신규 셀러가 못 뚫는다.
   * 기본 6만은 실측 표본의 상위 구간을 보고 잡은 값이라 **근거가 약하다**(미검증).
   */
  maxVolume?: number;
  /** 이미 돌린 키워드는 건너뛴다 */
  exclude?: string[];
}

export function pickKeywords(db: DatabaseSync, input: PickKeywordsInput = {}): string[] {
  const limit = input.limit ?? 10;
  const rows = db
    .prepare(
      `SELECT d.keyword AS keyword
         FROM keyword_daily d
         JOIN keyword_category c ON c.keyword = d.keyword
        WHERE d.snapshot_date = (SELECT MAX(snapshot_date) FROM keyword_daily)
          AND d.total_qc BETWEEN ? AND ?
          AND c.is_product = 1
          AND c.sourcing_fit = 1
        ORDER BY d.total_qc DESC
        LIMIT ?`,
    )
    .all(input.minVolume ?? 3_000, input.maxVolume ?? 60_000, limit * 3) as { keyword: string }[];

  const skip = new Set(input.exclude ?? []);
  const out: string[] = [];
  for (const row of rows) {
    if (skip.has(row.keyword)) continue;
    // 분류가 놓친 서비스·장소·정보탐색을 규칙이 한 번 더 거른다.
    if (keywordShape(row.keyword)) continue;
    out.push(row.keyword);
    if (out.length >= limit) break;
  }
  return out;
}
