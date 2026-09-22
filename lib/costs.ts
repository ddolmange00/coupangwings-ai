import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths.ts";

/**
 * 상품별 매입원가 장부 — `data/costs.json`.
 *
 * 쿠팡은 내 매입원가를 모른다. 실마진을 알려면 셀러가 한 번 입력해야 한다.
 * 🔴 입력이 없으면 **추정하지 않는다.** 화면은 "원가 미입력 — 계산 불가"로 둔다
 *    (CLAUDE.md §3.4 · 원칙1 추측 금지). 그럴듯한 원가율을 곱해 만든 수익은 거짓이다.
 *
 * 키는 쿠팡 `vendorItemId`(옵션 단위 식별자)를 문자열로 쓴다 — 상품명은 바뀔 수 있다.
 */
const FILE = () => dataPath("costs.json");

export interface CostEntry {
  /** 매입가(원) */
  cost: number;
  /** 셀러가 부담하는 배송비(원). 모르면 0 */
  shipping: number;
  /** 사람이 알아보기 위한 메모 — 판정에는 쓰지 않는다 */
  name?: string;
  updatedAt: string;
}

export type CostBook = Record<string, CostEntry>;

export function readCosts(): CostBook {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf-8")) as CostBook;
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

/**
 * 장부 파일이 **깨진** 것인지 진단한다(lib/listings.ts listingsFileIssue 와 같은 방식) —
 * readCosts 의 빈 장부가 "원가를 아직 안 넣음"인지 "파일 손상"인지 구분해 사유로 올리기 위한 것.
 * 파일이 아예 없으면 정상(null)이다.
 */
export function costsFileIssue(): string | null {
  const file = FILE();
  if (!fs.existsSync(file)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
    return j && typeof j === "object" && !Array.isArray(j)
      ? null
      : "costs.json 이 상품별 객체 형식이 아닙니다 — 원가 장부가 손상됐습니다";
  } catch (e) {
    return `costs.json 을 읽지 못했습니다 — ${e instanceof Error ? e.message : String(e)}`;
  }
}

export function writeCost(key: string, entry: Omit<CostEntry, "updatedAt">): CostBook {
  const book = readCosts();
  book[key] = { ...entry, updatedAt: new Date().toISOString() };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`, "utf-8");
  return book;
}
