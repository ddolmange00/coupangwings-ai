import { masked } from "@/lib/env";
import { dbStatus } from "@/lib/db";
import {
  DEFAULT_CATEGORY_FEE,
  PAYMENT_FEE_RATE,
  VAT_RATE,
  MONTHLY_SERVICE_FEE,
} from "@/lib/margin";

export const dynamic = "force-dynamic";

const KEYS = [
  { k: "COUPANG_ACCESS_KEY", label: "쿠팡 Access Key" },
  { k: "COUPANG_SECRET_KEY", label: "쿠팡 Secret Key" },
  { k: "COUPANG_VENDOR_ID", label: "쿠팡 업체코드 (vendorId)", critical: true },
  { k: "NAVER_AD_CUSTOMER_ID", label: "네이버 검색광고 CUSTOMER_ID" },
  { k: "NAVER_AD_API_KEY", label: "네이버 검색광고 API Key" },
  { k: "DOMEGGOOK_API_KEY", label: "도매꾹 API Key" },
  { k: "ANTHROPIC_API_KEY", label: "Claude API Key" },
];

export default function Settings() {
  const db = dbStatus();
  const effective = (DEFAULT_CATEGORY_FEE + PAYMENT_FEE_RATE) * (1 + VAT_RATE);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">설정</h1>
        <p className="mt-1 text-sm text-neutral-500">계산의 기준값을 여기서 정합니다.</p>
      </div>

      <section>
        <h2 className="mb-3 text-sm font-semibold">연결 키</h2>
        <div className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 bg-white dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
          {KEYS.map(({ k, label, critical }) => {
            const v = masked(k);
            return (
              <div key={k} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span
                  aria-hidden
                  className={`size-2 shrink-0 rounded-full ${v ? "bg-emerald-500" : critical ? "bg-red-500" : "bg-neutral-300 dark:bg-neutral-600"}`}
                />
                <span className="w-56 shrink-0">{label}</span>
                <span className="truncate font-mono text-xs text-neutral-400">
                  {v ?? "(미설정)"}
                </span>
                {!v && critical && (
                  <span className="ml-auto shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/50 dark:text-red-400">
                    5개 화면이 막혀 있음
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          값은 프로젝트 루트 <code className="font-mono">.env</code> 에서 읽습니다. 화면에는 마스킹된 값만 표시됩니다.
        </p>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold">마진 계산 기준값</h2>
        <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              <tr>
                <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-400">
                  카테고리 판매수수료
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {(DEFAULT_CATEGORY_FEE * 100).toFixed(1)}%
                </td>
                <td className="px-4 py-2.5 text-right text-xs text-amber-600 dark:text-amber-500">
                  ⚠️ 상한 가정 — 실제 4~10.9%
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-400">결제수수료</td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {(PAYMENT_FEE_RATE * 100).toFixed(1)}%
                </td>
                <td className="px-4 py-2.5" />
              </tr>
              <tr>
                <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-400">
                  부가세 (수수료에 부과)
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {(VAT_RATE * 100).toFixed(0)}%
                </td>
                <td className="px-4 py-2.5" />
              </tr>
              <tr className="bg-neutral-50 dark:bg-neutral-800/50">
                <td className="px-4 py-2.5 font-semibold">실효 수수료</td>
                <td className="px-4 py-2.5 text-right text-base font-bold tabular-nums">
                  {(effective * 100).toFixed(1)}%
                </td>
                <td className="px-4 py-2.5 text-right text-xs text-neutral-500">
                  업계 통설 13~18%와 정합
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-400">
                  월 서비스 이용료
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {MONTHLY_SERVICE_FEE.toLocaleString()}원
                </td>
                <td className="px-4 py-2.5 text-right text-xs text-neutral-500">
                  월매출 100만원 초과 시
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-400">예상 반품률</td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">0%</td>
                <td className="px-4 py-2.5 text-right text-xs text-neutral-500">
                  실측 전까지 추정하지 않음
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800/50 dark:bg-amber-950/30">
          <p className="font-semibold text-amber-900 dark:text-amber-300">
            카테고리별 실제 수수료율이 필요합니다
          </p>
          <p className="mt-1 text-amber-800 dark:text-amber-400">
            지금은 전 상품을 <b>상한 10.9%</b>로 계산합니다. 실제 요율이 4%대인 카테고리라면
            지금 <b>적자로 판정된 상품이 흑자일 수 있습니다.</b> 즉 현재 적자 판정 자체를
            신뢰할 수 없습니다.
          </p>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold">키워드 수집</h2>
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          {db.exists ? (
            <>
              <p>
                <b className="tabular-nums">{db.distinctKeywords.toLocaleString()}</b>개 키워드 ·{" "}
                <b className="tabular-nums">{db.days.length}</b>일 수집
              </p>
              <p className="mt-1 text-xs text-neutral-500">
                시드 {db.seeds.length}개 — {db.seeds.join(" · ")}
              </p>
              <p className="mt-2 text-xs text-neutral-400">
                수집은 앱이 자동으로 합니다 — 앱을 열면 하루 1회, 또는 소싱 화면의 “최신 수집”
                버튼으로 지금 실행합니다.
              </p>
            </>
          ) : (
            <p className="text-neutral-500">적재된 데이터가 없습니다.</p>
          )}
        </div>
      </section>
    </div>
  );
}
