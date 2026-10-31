import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { CheckRes, KeysReq, OutboundShippingReq, SettingsRes, TargetReq } from "./contract/settings";

/** S14 연결·키 — #58~#60(주인 전용) */

export function fetchSettings(fetcher?: Fetcher): Promise<SettingsRes | CallFail> {
  return getJson<SettingsRes>("/api/v2/settings", { fetcher });
}
export function saveKeys(req: KeysReq): Promise<SettingsRes | CallFail> {
  return sendJson<SettingsRes>("PUT", "/api/v2/settings/keys", req);
}
export function saveTarget(req: TargetReq): Promise<SettingsRes | CallFail> {
  return sendJson<SettingsRes>("PUT", "/api/v2/settings/target", req);
}
export function saveOutboundShipping(req: OutboundShippingReq): Promise<SettingsRes | CallFail> {
  return sendJson<SettingsRes>("PUT", "/api/v2/settings/outbound-shipping", req);
}
export function checkConnections(): Promise<CheckRes | CallFail> {
  return sendJson<CheckRes>("POST", "/api/v2/settings/check", undefined);
}

export interface DeskPolicy {
  ok: true;
  asOf: string;
  shortlistLimit: number;
  minProfitWon: number;
  undercutWon: number;
  priceFreshHours: number;
  minMarginRate: number;
  llmProvider: "auto" | "agent";
}

export function fetchDeskPolicy(fetcher?: Fetcher): Promise<DeskPolicy | CallFail> {
  return getJson<DeskPolicy>("/api/v2/settings/desk", { fetcher });
}

export function saveDeskPolicy(body: Partial<Omit<DeskPolicy, "ok" | "asOf">>): Promise<DeskPolicy | CallFail> {
  return sendJson<DeskPolicy>("PUT", "/api/v2/settings/desk", body);
}
