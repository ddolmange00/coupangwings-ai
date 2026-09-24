import { resolve } from "$app/paths";

/** 브라우저 주소에서 paths.base(미리보기 기간 "/v2")를 뗀 앱 안 경로. base 밖 주소는 그대로. */
export function appPath(pathname: string): string {
  const base = resolve("/").replace(/\/$/, "");
  if (base === "") return pathname;
  if (pathname === base) return "/";
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
}
