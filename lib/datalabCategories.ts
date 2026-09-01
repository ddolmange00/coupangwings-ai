/** 네이버 쇼핑 대분류 cid — getCategory.naver?cid=0 실응답과 동일한 순서다. */
export const DATALAB_CATEGORIES = [
  { cid: "50000000", name: "패션의류" },
  { cid: "50000001", name: "패션잡화" },
  { cid: "50000002", name: "화장품/미용" },
  { cid: "50000003", name: "디지털/가전" },
  { cid: "50000004", name: "가구/인테리어" },
  { cid: "50000005", name: "출산/육아" },
  { cid: "50000006", name: "식품" },
  { cid: "50000007", name: "스포츠/레저" },
  { cid: "50000008", name: "생활/건강" },
  { cid: "50000009", name: "여가/생활편의" },
  { cid: "50000010", name: "면세점" },
  { cid: "50005542", name: "도서" },
] as const;

export interface DatalabCategorySummary {
  cid: string;
  pid: string;
  name: string;
  fullPath: string;
  level: number;
  leaf: boolean;
  /** 네이버 데이터랩 인기검색어를 제공하는 분야인가. */
  rankAvailable: boolean;
}

export interface DatalabCategoryNode extends DatalabCategorySummary {
  parents: { cid: string; name: string }[];
  children: DatalabCategorySummary[];
}

export interface DatalabCategoryContext {
  node: DatalabCategoryNode;
  branches: DatalabCategorySummary[];
  branchKind: "children" | "siblings";
}

export function isDatalabCid(value: string): boolean {
  return /^\d{1,12}$/.test(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cid(value: unknown, field: string): string {
  const parsed = typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);
  if (!/^-?\d{1,12}$/.test(parsed)) throw new Error(`네이버 분야 응답의 ${field}가 올바르지 않습니다`);
  return parsed;
}

function summary(value: unknown): DatalabCategorySummary {
  if (!value || typeof value !== "object") throw new Error("네이버 분야 응답 항목이 객체가 아닙니다");
  const row = value as Record<string, unknown>;
  const name = text(row.name);
  if (!name) throw new Error("네이버 분야 응답에 이름이 없습니다");
  const fullPath = text(row.fullPath) || [text(row.parentPath), name].filter(Boolean).join(" > ");
  return {
    cid: cid(row.cid, "cid"),
    pid: cid(row.pid, "pid"),
    name,
    fullPath,
    level: Number.isFinite(Number(row.level)) ? Number(row.level) : 0,
    leaf: Boolean(row.leaf),
    rankAvailable: row.sblogUse !== false,
  };
}

/** undocumented 웹 응답을 화면 계약으로 쓰기 전에 필수 필드와 계보를 검증한다. */
export function parseDatalabCategoryNode(value: unknown): DatalabCategoryNode {
  const base = summary(value);
  const row = value as Record<string, unknown>;
  const parents = Array.isArray(row.parents)
    ? row.parents
        .filter((parent): parent is Record<string, unknown> => Boolean(parent && typeof parent === "object"))
        .map((parent) => ({ cid: cid(parent.cid, "parent.cid"), name: text(parent.name) }))
        .filter((parent) => parent.name)
    : [];
  const children = Array.isArray(row.childList)
    ? row.childList
        .filter((child): child is Record<string, unknown> =>
          Boolean(child && typeof child === "object" && child.deleted !== true && child.svcUse !== false),
        )
        .map(summary)
    : [];
  return { ...base, parents, children };
}
