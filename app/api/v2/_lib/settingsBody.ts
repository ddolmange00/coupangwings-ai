import type { SettingsBody } from "@/ui/src/lib/api/contract/settings";
import { has, masked } from "../../../../lib/env.ts";
import { llmStatus } from "../../../../lib/llm.ts";
import { DEFAULT_CATEGORY_FEE, MONTHLY_SERVICE_FEE, PAYMENT_FEE_RATE, VAT_RATE } from "../../../../lib/margin.ts";
import { brightDataAllowance } from "../../../../lib/marketSearch.ts";
import { ALL_PAGES, missingKeys } from "../../../../lib/nav.ts";
import { configFilePath, dataDir } from "../../../../lib/paths.ts";
import { DEFAULT_OUTBOUND_SHIPPING_FEE, OUTBOUND_SHIPPING_FEE_MAX, readSettings } from "../../../../lib/settings.ts";
import { groupsOf, KEY_LABEL, TARGET_MAX, TARGET_MIN } from "./settings.ts";

/** #58 본문 — 로컬 파일·env·로컬 AI 상태만(외부 호출 0). 🔴 키 값은 masked() 모양으로만 */
export async function settingsBody(): Promise<SettingsBody> {
  const s = readSettings();
  const ai = await llmStatus();
  const blocks = (key: string) => ALL_PAGES.filter((p) => p.requires?.includes(key)).length;
  const missingMap = new Map<string, string[]>();
  for (const p of ALL_PAGES) for (const k of missingKeys(p, has)) missingMap.set(k, [...(missingMap.get(k) ?? []), p.label]);
  return {
    groups: groupsOf(masked, blocks),
    ai: { available: ai.available, provider: ai.provider, model: ai.model, reason: ai.reason },
    brightData: brightDataAllowance(),
    rates: {
      categoryFee: DEFAULT_CATEGORY_FEE,
      paymentFee: PAYMENT_FEE_RATE,
      vat: VAT_RATE,
      effective: (DEFAULT_CATEGORY_FEE + PAYMENT_FEE_RATE) * (1 + VAT_RATE),
      monthlyServiceFee: MONTHLY_SERVICE_FEE,
    },
    target: { monthlyTarget: s.monthlyTarget, isSet: Boolean(s.updatedAt), updatedAt: s.updatedAt ?? null, min: TARGET_MIN, max: TARGET_MAX },
    outboundShipping: { fee: s.outboundShippingFee, defaultFee: DEFAULT_OUTBOUND_SHIPPING_FEE, min: 0, max: OUTBOUND_SHIPPING_FEE_MAX },
    missing: [...missingMap.entries()].map(([key, pages]) => ({ key, label: KEY_LABEL.get(key) ?? key, pages })),
    paths: { dataDir: dataDir(), configFile: configFilePath() },
  };
}
