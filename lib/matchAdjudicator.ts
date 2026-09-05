/**
 * 밴드 정제 — **시세 표본에 형태가 다른 것이 섞였는지** LLM 에게 묻는다.
 *
 * 🔴 여기 없는 것: **짝 판정을 LLM 에게 맡기는 길.** 만들어서 재 봤고 **효과가 0 이었다.**
 *    실측(2026-09-03, 3키워드 18건): 규칙이 확정 못 한 8건을 LLM 에게 넘겼더니
 *    8건 전부 "같은 상품 없음"이라 답했다 — 규칙과 같은 결론이라 새로 찾아낸 짝이 없었다.
 *    병목은 매칭기가 아니라 **후보 자체**다. 다나와는 브랜드 공산품 카탈로그이고
 *    도매꾹 물건은 대개 노브랜드라 시장에 개별 등록돼 있지 않다
 *    (검색 0건 4/18 · 유사도가 낮아 물을 것도 없음 4/18). 그래서 그 함수는 빼고,
 *    LLM 은 실제로 값에 기여하는 자리에만 둔다.
 */

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");

export interface AdjudicatorDeps {
  /** LLM 1회. 형식이 안 맞으면 판정 없음으로 떨어진다. */
  ask: (system: string, user: string) => Promise<string>;
}

/**
 * 시세 밴드에 **형태가 다른 것이 섞여 있는지** 짚는다.
 *
 * 🔴 확정 짝은 2/18 뿐이다(실측 2026-09-03, 3키워드 18건). 나머지는 밴드 아니면 하한이고,
 *    밴드가 잡힌 것이 그중 절반쯤이다(칼꽂이 4/6·수저통 2/5). 그래서 짝짓기보다
 *    밴드가 값에 크게 기여한다 — 정확도의 실체가 여기다.
 *
 * 규칙(세트 제외·이상치 절단)이 굵은 오염은 이미 걷어낸다. 남는 것은 **형태 차이**다 —
 * 규칙이 못 보는 자리다. 실측 잔여물: 수저통 밴드에 "센스2030 수저정리함 **길이조절 서랍**
 * 정리함 21,980원"이 최고가로 앉아 있었다. 서랍 안에 넣는 칸막이지 세워 쓰는 수저통이 아니다.
 *
 * 🔴 **한 건씩 묻는다. 목록으로 묻지 않는다.** 목록으로 물으면 문맥 효과로 판정이 뒤집힌다 —
 *    실측(2026-09-03): 같은 실행 안에서 "살림마녀 칼꽂이"를 한 밴드에서는 빼고 다른 밴드에서는
 *    남겼고, "나인딜즈 멀티 칼블럭"은 정반대로 갈렸다. 그 결과 중앙값이 방향 없이
 *    -16%·-19%·+19%·-4% 로 흔들렸다. 건별로 묻자 3회 반복에서 흔들림 0/4 로 안정됐다.
 *
 * 🔴 **이 결과로 가격을 자동으로 바꾸지 않는다.** 안정적인 것과 옳은 것은 다르고,
 *    정확성은 아직 미검증이다(정답표가 없다). 검수에서 사람에게 보여 주는 데까지만 쓴다 —
 *    미검증 판정이 값을 조용히 움직이게 두지 않는다.
 */
export interface BandItem {
  title: string;
  price: number;
}

export interface BandDoubt<T extends BandItem> {
  /** 형태가 다르다고 지목된 것들 */
  suspect: { item: T; why: string }[];
  /** 물어본 건수(비용 추적용) */
  asked: number;
  /** 못 물어본 사유들 */
  failures: string[];
}

const BAND_SYSTEM =
  "당신은 온라인 셀러입니다. 내 상품과 후보가 **같은 값을 매겨도 되는 상품**인지 판정합니다. " +
  "형태·용도·구성이 같아야 합니다. " +
  "예: 세워 쓰는 수저통과 서랍 안에 넣는 칸막이는 다릅니다. " +
  "빈 거치대와 내용물이 함께 든 세트는 다릅니다. " +
  "브랜드·색상·소재·디자인이 다른 것은 괜찮습니다 — 그건 같은 물건의 변형입니다.";

/**
 * 밴드 한 건에 물어볼 최대 건수 — **가격 양끝만** 묻는다(위 2 + 아래 2).
 *
 * 🔴 가운데 항목은 빼도 값이 거의 안 움직인다. 물어봐야 지적만 늘고 값은 그대로다.
 *    실측(2026-09-03): 8건 전부 물었더니 5건이 지적으로 올라와 사람이 읽을 것이 너무 많아졌다.
 *    끝을 빼야 low·high 가 움직이고 중앙값도 따라 움직인다 — 물을 값어치가 거기 있다.
 */
export const MAX_BAND_ASKS = 4;

/**
 * 지적 사유로 인정하지 않는 것 — **브랜드·색상·소재·디자인 차이는 같은 물건의 변형이다.**
 * 🔴 시스템 프롬프트에 그렇게 적어도 모델이 어긴다. 실측(2026-09-03): "'생활살림' 브랜드의
 *    '북유럽 스타일 원목 3단'이라 다릅니다", "'쿠지나인 감성'으로 브랜드와 디자인이 다릅니다"
 *    — 5건 중 2건이 이 사유였다. 지시로 못 막으면 출력에서 거른다.
 *
 * 🔴 단, **형태·용도 얘기가 함께 있으면 살린다.** "재질이 아니라 형태가 다릅니다"는
 *    재질을 부정하며 형태를 말하는 정당한 지적인데, 단어만 보고 거르면 그것까지 죽는다.
 */
const WEAK_REASON = /(브랜드|색상|컬러|디자인|스타일|소재|재질|무늬)/;
const REAL_REASON = /(형태|용도|구조|구성|세트|크기|규격|기능|방식)/;
function weakOnly(why: string): boolean {
  return WEAK_REASON.test(why) && !REAL_REASON.test(why);
}

export async function doubtBand<T extends BandItem>(
  supplyTitle: string,
  items: T[],
  deps: AdjudicatorDeps,
): Promise<BandDoubt<T>> {
  // 가격 양끝을 고른다. 표본이 적으면 있는 대로 다 본다.
  const sorted = [...items].sort((a, b) => a.price - b.price);
  const half = Math.floor(MAX_BAND_ASKS / 2);
  const pool =
    sorted.length <= MAX_BAND_ASKS ? sorted : [...sorted.slice(0, half), ...sorted.slice(-half)];
  const suspect: { item: T; why: string }[] = [];
  const failures: string[] = [];

  /**
   * 🔴 **한 건씩 차례로** 묻는다 — 동시에 던지지 않는다.
   *    Ollama 는 요청을 한 줄로 세워 처리하므로 4건을 동시에 던지면 넷이 **한 타임아웃 창을 나눠 쓴다.**
   *    실측(2026-09-05 실 DB 소싱): 비전 판독 뒤 텍스트 모델이 다시 적재되는 10~20초까지 겹쳐
   *    30초 창 안에 넷 다 끝나지 못해 **4/4 타임아웃**, 밴드 검사 결과 0건. 차례로 물으면 창이 건마다 새로 열린다.
   */
  const results: { item: T; raw: string; error: string | null }[] = [];
  for (const item of pool) {
    const user = [
      `내 상품: ${supplyTitle}`,
      `후보: ${item.title} — ${won(item.price)}원`,
      "",
      "같은 값을 매겨도 되는 상품입니까?",
      "형식(두 줄, 다른 말 없이):",
      "SAME: YES 또는 NO",
      "WHY: <NO 일 때만. 무엇이 다른지 한 마디>",
    ].join("\n");
    try {
      results.push({ item, raw: await deps.ask(BAND_SYSTEM, user), error: null });
    } catch (error) {
      results.push({ item, raw: "", error: error instanceof Error ? error.message : String(error) });
    }
  }

  for (const r of results) {
    if (r.error) {
      failures.push(`${r.item.title.slice(0, 20)} — ${r.error}`);
      continue;
    }
    const same = /SAME\s*:\s*(YES|NO)/i.exec(r.raw)?.[1]?.toUpperCase();
    if (!same) {
      failures.push(`${r.item.title.slice(0, 20)} — 형식이 맞지 않습니다`);
      continue;
    }
    // 🔴 YES 는 아무것도 하지 않는다. 이 함수는 **의심만** 낸다.
    if (same === "NO") {
      const why = /WHY\s*:\s*(.+)/i.exec(r.raw)?.[1]?.trim() || "형태가 다릅니다";
      // 브랜드·디자인만 다르다는 사유는 지적이 아니다 — 그건 같은 물건의 변형이다.
      if (weakOnly(why)) continue;
      suspect.push({ item: r.item, why });
    }
  }

  return { suspect, asked: pool.length, failures };
}
