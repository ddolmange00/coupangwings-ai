import type { CallFail } from "../api/client";
import type { KeywordDetailRes, SkusRes } from "../api/contract/keywordDetail";
import { fetchKeywordDetail, fetchSkus } from "../api/sourcing";

/**
 * S3 한 키워드의 저장분 — #12 상세와 #14 SKU 후보를 따로 받는다(둘 다 GET, 외부 호출 0 — C-4).
 * 키워드가 바뀌면 비우고 받는다. 같은 키워드를 다시 받을 때(★·조회 끝)는 지금 값을 둔 채 바꾼다(화면이 깜빡이지 않게).
 */
export class KeywordView {
  keyword = $state<string | null>(null);
  detail = $state<KeywordDetailRes | CallFail | null>(null);
  skus = $state<SkusRes | CallFail | null>(null);
  skusLoading = $state(false);

  #detailCtrl: AbortController | null = null;
  #skusCtrl: AbortController | null = null;

  open(keyword: string): void {
    if (this.keyword === keyword) return;
    this.keyword = keyword;
    this.detail = null;
    this.skus = null;
    this.reloadDetail();
    this.reloadSkus();
  }

  reloadDetail(): void {
    const kw = this.keyword;
    if (kw === null) return;
    this.#detailCtrl?.abort();
    const ctrl = new AbortController();
    this.#detailCtrl = ctrl;
    void fetchKeywordDetail(kw, ctrl.signal).then((res) => {
      if (!ctrl.signal.aborted) this.detail = res;
    });
  }

  reloadSkus(): void {
    const kw = this.keyword;
    if (kw === null) return;
    this.#skusCtrl?.abort();
    const ctrl = new AbortController();
    this.#skusCtrl = ctrl;
    this.skusLoading = true;
    void fetchSkus(kw, ctrl.signal).then((res) => {
      if (ctrl.signal.aborted) return;
      this.skus = res;
      this.skusLoading = false;
    });
  }

  close(): void {
    this.#detailCtrl?.abort();
    this.#skusCtrl?.abort();
    this.keyword = null;
  }
}
