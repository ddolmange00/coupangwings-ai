import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { fetchActivity, fetchPeople, fetchSecurity } from "$lib/api/auth";
import { fetchSettings } from "$lib/api/settings";
import { logKind, settingsTab } from "$lib/shell/people";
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
    activity: tab === "log" ? await fetchActivity({ who: who ?? undefined, kind: kind === "all" ? undefined : kind }, fetch) : null,
    security: tab === "security" ? await fetchSecurity(fetch) : null,
    keys: tab === "keys" ? await fetchSettings(fetch) : null,
  };
};
