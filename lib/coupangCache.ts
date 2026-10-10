/**
 * 쿠팡 조회 캐시 — "앱 열 때 1회, 버튼 누를 때만 다시".
 *
 * 문제: 서버 컴포넌트가 `force-dynamic` 이라 **화면을 열 때마다** 쿠팡을 실호출했다.
 * 탭을 오갈 때마다 API 한도를 태우고 429 를 맞는다(실측 2026-08-03).
 *
 * 해결: 모듈 스코프 Map 캐시. Electron 이 앱 실행마다 next 서버를 새로 띄우므로
 * **"앱 열 때 1회"의 실체 = 서버 프로세스 수명 캐시**다. 그래서 TTL 이 없다 —
 * 무효화는 오직 `invalidate(scope)`(=화면의 "최신 정보" 버튼)와 프로세스 종료뿐이다.
 *
 * ⚠️ Next 16 문서 확인 결과(node_modules/next/dist/docs):
 *   - `cacheHandlers.md:24` — "The default in-memory cache is isolated to each Next.js
 *     process ... lost on restart." 즉 **프로세스 단위로 유지**된다. self-host(`next start`)
 *     단일 프로세스에서는 요청 간 모듈 스코프가 살아 있다(실측으로도 확인함 — 재방문 시
 *     MISS 로그가 추가되지 않았다).
 *   - 같은 문서가 경고하는 "서버리스에서 요청 간 미유지"는 여러 인스턴스로 뜨는 배포
 *     환경 이야기이고, 이 앱은 Electron 로컬 단일 프로세스라 해당하지 않는다.
 *   - `next dev` 는 HMR 로 모듈이 다시 평가되면 캐시가 비워질 수 있다(그때는 그냥
 *     한 번 더 실호출될 뿐이라 동작은 안전하다).
 *
 * 🔴 이 캐시는 **조회 전용**이다. 쓰기(coupangWrite)는 절대 태우지 않는다.
 */

interface Entry {
  value: unknown;
  fetchedAt: number;
}

/**
 * 🔴 저장소는 반드시 `globalThis` 에 매단다 — 모듈 스코프 `const` 로 두면 안 된다.
 *
 * 실측(2026-08-03): Next 는 서버 컴포넌트 번들과 route handler 번들을 **따로** 만든다.
 * 그래서 모듈 스코프에 두면 페이지가 채운 Map 과 `/api/coupang-refresh` 가 보는 Map 이
 * **다른 인스턴스**가 된다 — 무효화가 `cleared: 0` 을 반환하고 버튼을 눌러도
 * 아무 일도 일어나지 않는다(조용한 실패). globalThis 는 프로세스에 하나뿐이라
 * 두 번들이 같은 저장소를 공유한다.
 */
const KEY = Symbol.for("coupangwings.coupangCache");
interface Bag {
  store: Map<string, Entry>;
  inflight: Map<string, Promise<unknown>>;
}
const g = globalThis as unknown as Record<symbol, Bag | undefined>;
const bag: Bag = (g[KEY] ??= { store: new Map(), inflight: new Map() });

const store = bag.store;
/** 같은 키를 동시에 부르면 실호출은 한 번만 — Promise.all 안에서 중복 호출 방지 */
const inflight = bag.inflight;

/**
 * 실패는 기본적으로 캐시하지 않는다.
 * 일시적 429·네트워크 오류를 굳혀버리면 버튼을 누르기 전까지 화면이 계속 실패로 보인다.
 * `{ ok: false }` 모양(CoupangResult·Result)만 골라내며, 그 외 값은 전부 캐시한다.
 */
function defaultCacheable(v: unknown): boolean {
  return !(v && typeof v === "object" && "ok" in v && (v as { ok: unknown }).ok === false);
}

export interface CacheResult<T> {
  data: T;
  /** 이 값을 실제로 가져온 시각 — 화면이 "HH:MM 기준"으로 표시한다 */
  fetchedAt: Date;
  /** true = 실호출 없이 캐시에서 나왔다 */
  cached: boolean;
}

/**
 * 캐시 경유 조회.
 * @param key   `scope:endpoint:params` 형태. scope 는 화면 단위(무효화 단위)다.
 * @param fetcher 실제 호출. 캐시 히트면 **호출되지 않는다.**
 */
export async function cachedCall<T>(
  key: string,
  fetcher: () => Promise<T>,
  opts?: { cacheable?: (v: T) => boolean },
): Promise<CacheResult<T>> {
  const hit = store.get(key);
  if (hit) {
    return { data: hit.value as T, fetchedAt: new Date(hit.fetchedAt), cached: true };
  }

  const running = inflight.get(key);
  if (running) {
    const value = (await running) as T;
    const e = store.get(key);
    return { data: value, fetchedAt: new Date(e?.fetchedAt ?? Date.now()), cached: true };
  }

  // 실호출 지점 — 이 로그가 찍히지 않으면 캐시가 듣고 있다는 뜻이다(검증용)
  console.log(`[coupang-cache] MISS ${key}`);
  const p = fetcher();
  inflight.set(key, p as Promise<unknown>);
  try {
    const value = await p;
    const cacheable = opts?.cacheable ?? defaultCacheable;
    const fetchedAt = Date.now();
    if (cacheable(value)) store.set(key, { value, fetchedAt });
    return { data: value, fetchedAt: new Date(fetchedAt), cached: false };
  } finally {
    inflight.delete(key);
  }
}

/**
 * 화면(scope) 단위 무효화 — "최신 정보 불러오기" 버튼이 부른다.
 * prefix 매칭이라 `invalidate("home")` 은 `home:` 으로 시작하는 키를 전부 지운다.
 * @returns 지운 항목 수 — 라우트가 응답에 실어 "정말 지워졌나"를 말할 수 있게 한다.
 */
export function invalidate(scope: string): number {
  const prefix = `${scope}:`;
  let n = 0;
  for (const k of store.keys()) {
    if (k === scope || k.startsWith(prefix)) {
      store.delete(k);
      n += 1;
    }
  }
  return n;
}

/**
 * 이 화면 데이터의 기준 시각.
 * 여러 호출이 섞이면 **가장 오래된 것**을 쓴다 — "이 시각 이후로는 갱신 안 됨"이
 * 화면이 약속할 수 있는 정직한 상한이기 때문이다.
 */
export function fetchedAtOf(scope: string): Date | null {
  const prefix = `${scope}:`;
  let oldest: number | null = null;
  for (const [k, v] of store) {
    if (k !== scope && !k.startsWith(prefix)) continue;
    if (oldest === null || v.fetchedAt < oldest) oldest = v.fetchedAt;
  }
  return oldest === null ? null : new Date(oldest);
}

/**
 * 동기 계산 결과 캐시 — SQLite 무거운 집계용(categoryReport 등).
 *
 * 쿠팡 캐시와 같은 저장소·같은 무효화 규칙을 쓴다. scope 를 `sourcing` 으로 두면
 * "최신 수집" 버튼과 수집 완료 시점에 한 번에 비울 수 있다.
 *
 * 🔴 소싱 리포트는 38만행 조인이라 콜드 1.9초·warm 0.09초다(실측). 캐시가 없으면
 *    화면을 열 때마다 그 값을 다시 치른다 — 클릭이 굼떠 보이는 주범이었다.
 */
export function cachedSync<T>(key: string, compute: () => T): { data: T; cached: boolean } {
  const hit = store.get(key);
  if (hit) return { data: hit.value as T, cached: true };
  console.log(`[sourcing-cache] MISS ${key}`);
  const value = compute();
  if (defaultCacheable(value)) store.set(key, { value, fetchedAt: Date.now() });
  return { data: value, cached: false };
}

/** "14:32 기준" — 캐시가 비어 있으면 null(호출부가 "방금 조회"로 표시) */
export function fetchedLabel(scope: string): string | null {
  const at = fetchedAtOf(scope);
  if (!at) return null;
  return `${at.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })} 기준`;
}

/**
 * 캐시에 **이미 있는** 값만 본다 — 없으면 null 이고 실호출은 절대 하지 않는다(cachedCall 과 다르다).
 * 판매 퍼널(GET /api/v2/funnel)처럼 쿠팡을 부르면 안 되는 화면이 다른 화면이 채운 조회를 빌려 쓸 때 쓴다.
 */
export function peekCached<T>(key: string): { data: T; fetchedAt: Date } | null {
  const hit = store.get(key);
  return hit ? { data: hit.value as T, fetchedAt: new Date(hit.fetchedAt) } : null;
}
