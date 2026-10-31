import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { fetchActivity, fetchPeople, fetchSecurity, fetchWorkLog } from "$lib/api/auth";
import type { ActivityRow } from "$lib/api/contract/auth";
import { fetchDeskPolicy, fetchSettings } from "$lib/api/settings";
import { isAccountKind, logKind, settingsTab, type LogKind } from "$lib/shell/people";
import type { PageLoad } from "./$types";

/**
 * S14 설정 — 주인 전용(ui/README.md E-3). 동업자는 메뉴에 없고, 여기 와도 /denied 로 보낸다(서버도 403).
 * 탭마다 필요한 것 하나만 부른다(첫 진입 요청 1회).
 */
export const load: PageLoad = async ({ parent, url, fetch, depends }) => {
  depends("app:settings");
  const { me } = await parent();
  if (!me.ok || me.role !== "owner") redirect(307, resolve("/denied"));
  const tab = settingsTab(url.searchParams.get("tab"));
  const who = url.searchParams.get("who");
  const kind = logKind(url.searchParams.get("kind"));
  return {
    tab,
    who,
    kind,
    people: tab === "people" ? await fetchPeople(fetch) : null,
    activity: tab === "log" ? await loadLog(who, kind, fetch) : null,
    security: tab === "security" ? await fetchSecurity(fetch) : null,
    keys: tab === "keys" ? await fetchSettings(fetch) : null,
    desk: tab === "queue" ? await fetchDeskPolicy(fetch) : null,
  };
};

/**
 * 작업 기록 = 계정·로그인(Rust auth_log) + 초안 판정·작업·쿠팡 쓰기(Node access_log·approvals.log)를 시각순으로 합친다.
 * 🔴 한쪽만 실패하면 나머지는 보여 주고 실패 사유를 issues 에 싣는다(0건으로 숨기지 않는다). 둘 다 실패하면 Fail.
 */
async function loadLog(who: string | null, kind: LogKind, fetcher: typeof fetch) {
  const w = who ?? undefined;
  const [acc, work] = await Promise.all([
    kind === "all" || isAccountKind(kind) ? fetchActivity({ who: w, kind: kind === "login" || kind === "account" ? kind : undefined }, fetcher) : null,
    kind === "all" || !isAccountKind(kind) ? fetchWorkLog({ who: w, kind: kind === "decision" || kind === "coupang" || kind === "work" ? kind : undefined }, fetcher) : null,
  ]);
  const issues: string[] = [];
  const rows: ActivityRow[] = [];
  let asOf: string | null = null;
  for (const [label, r] of [["계정·로그인 기록", acc], ["작업·쿠팡 쓰기 기록", work]] as const) {
    if (!r) continue;
    if (!r.ok) issues.push(`${label}을 읽지 못했습니다 — ${r.reason}`);
    else {
      rows.push(...r.rows);
      asOf ??= r.asOf;
      if ("issues" in r) issues.push(...r.issues);
    }
  }
  if (asOf === null) return { ok: false as const, reason: issues.join(" / ") || "기록을 읽지 못했습니다", status: null };
  rows.sort((a, b) => b.at.localeCompare(a.at));
  return { ok: true as const, asOf, rows, issues };
}
