import CategoryReport from "../CategoryReport";
import SourcingChrome from "../SourcingTabs";
import FocusPicker from "./FocusPicker";
import { ensureSourcingDb } from "@/lib/sourcingCollector";
import { readSettings } from "@/lib/settings";
import { RECOMMENDED_FOCUS } from "@/lib/sourcingSeeds";

export const dynamic = "force-dynamic";

/** 카테고리 — 수집 범위 선택 + 대분류별 기회 리포트. */
export default function SourcingCategories() {
  ensureSourcingDb();
  const settings = readSettings();
  return (
    <div className="space-y-6">
      <SourcingChrome
        active="categories"
        subtitle="수집할 시장을 고르고, 대분류별 기회를 봅니다"
      />
      <FocusPicker current={settings.sourcingFocus} recommended={RECOMMENDED_FOCUS} />
      <p className="text-xs text-neutral-500">
        기본 추천은 인허가 전수 조사(2026-08-18)로 &ldquo;바로 팔 수 있는&rdquo; 시장만 담았습니다.
        인증·자격이 필요한 시장이 궁금하면{" "}
        <a href="/sourcing/special" className="font-medium underline">
          특수상품 안내 →
        </a>
      </p>
      <CategoryReport />
    </div>
  );
}
