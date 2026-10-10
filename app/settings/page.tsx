import { masked } from "@/lib/env";
import { dbStatus } from "@/lib/db";
import { llmStatus } from "@/lib/llm";
import { configFilePath, dataDir } from "@/lib/paths";
import { readSettings } from "@/lib/settings";
import { ALL_PAGES } from "@/lib/nav";
import {
  DEFAULT_CATEGORY_FEE,
  PAYMENT_FEE_RATE,
  VAT_RATE,
  MONTHLY_SERVICE_FEE,
} from "@/lib/margin";
import { ClassifyLimitEditor, ConnectionEditor, SourcingSeedsEditor } from "./ConnectionEditor";

export const dynamic = "force-dynamic";

interface ConnectionSpec {
  k: string;
  label: string;
  critical?: boolean;
  secret?: boolean;
}
const KEYS: ConnectionSpec[] = [
  { k: "COUPANG_ACCESS_KEY", label: "쿠팡 Access Key", secret: true },
  { k: "COUPANG_SECRET_KEY", label: "쿠팡 Secret Key", secret: true },
  { k: "COUPANG_VENDOR_ID", label: "쿠팡 업체코드 (vendorId)", critical: true },
  { k: "COUPANG_VENDOR_USER_ID", label: "쿠팡 사용자 ID" },
  { k: "NAVER_AD_CUSTOMER_ID", label: "네이버 검색광고 CUSTOMER_ID" },
  { k: "NAVER_AD_API_KEY", label: "네이버 검색광고 API Key", secret: true },
  { k: "NAVER_AD_SECRET_KEY", label: "네이버 검색광고 Secret Key", secret: true },
  { k: "NAVER_SEARCH_CLIENT_ID", label: "NAVER API HUB Client ID (검색·유행·쇼핑인사이트)" },
  { k: "NAVER_SEARCH_CLIENT_SECRET", label: "NAVER API HUB Client Secret", secret: true },
  { k: "NCP_APIGW_API_KEY_ID", label: "구 API HUB Client ID (검색 권한 없는 앱 · 선택)" },
  { k: "NCP_APIGW_API_KEY", label: "구 API HUB Client Secret (선택)", secret: true },
  { k: "DOMEGGOOK_API_KEY", label: "도매꾹 API Key", secret: true },
  { k: "EXA_API_KEY", label: "Exa 해외소싱 API Key", secret: true },
  { k: "KIPRIS_SERVICE_KEY", label: "KIPRIS 상표 검색 키 (선택 · 없으면 상표 판독은 사전·사진만)", secret: true },
  { k: "ANTHROPIC_API_KEY", label: "Claude API Key (선택 폴백)", secret: true },
];

const MARKET_FIELDS: ConnectionSpec[] = [
  { k: "BRIGHTDATA_API_KEY", label: "Bright Data API Key", secret: true },
  { k: "BRIGHTDATA_SERP_ZONE", label: "Bright Data SERP zone", secret: false },
  { k: "SERPAPI_API_KEY", label: "SerpApi API Key", secret: true },
];

/**
 * 이 키가 없으면 막히는 화면 수.
 * 🔴 "5개 화면"을 하드코딩해 두면 lib/nav.ts 의 requires 가 바뀔 때 화면이 거짓말을 한다 —
 *    화면 명세(SSOT)에서 파생시킨다.
 */
function blockedBy(key: string): number {
  return ALL_PAGES.filter((p) => p.requires?.includes(key)).length;
}

const LOCAL_FIELDS: ConnectionSpec[] = [
  { k: "OLLAMA_BASE_URL", label: "Ollama 주소", secret: false },
  { k: "OLLAMA_MODEL", label: "상담·분류 모델", secret: false },
  { k: "OLLAMA_VISION_MODEL", label: "이미지 분석 모델", secret: false },
];

export default async function Settings() {
  const db = dbStatus();
  const settings = readSettings();
  const ai = await llmStatus();
  const effective = (DEFAULT_CATEGORY_FEE + PAYMENT_FEE_RATE) * (1 + VAT_RATE);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">설정</h1>
        <p className="mt-1 text-sm text-neutral-500">계산의 기준값을 여기서 정합니다.</p>
      </div>

      <section>
        <h2 className="mb-3 text-sm font-semibold">로컬 AI</h2>
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          <div className="flex items-center gap-2">
            <span className={`size-2 rounded-full ${ai.provider === "ollama" ? "bg-emerald-500" : ai.available ? "bg-amber-500" : "bg-red-500"}`} />
            <strong>{ai.provider === "ollama" ? "Ollama 연결됨" : ai.provider === "anthropic" ? "Claude 폴백" : "LLM 연결 안 됨"}</strong>
            {ai.model && <span className="font-mono text-xs text-neutral-500">{ai.model}</span>}
          </div>
          {ai.reason && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{ai.reason}</p>}
          <p className="mt-2 text-xs text-neutral-500">상담과 소싱 분류는 Ollama를 우선 사용하며 입력 데이터는 PC 밖으로 나가지 않습니다.</p>
          <div className="mt-4">
            <ConnectionEditor
              fields={LOCAL_FIELDS.map((field) => ({ key: field.k, label: field.label, masked: masked(field.k), secret: field.secret }))}
            />
          </div>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold">시장가 데이터</h2>
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-neutral-900 px-2.5 py-1 font-medium text-white dark:bg-white dark:text-neutral-900">1 · Bright Data</span>
            <span className="text-neutral-300">→</span>
            <span className="rounded-full bg-neutral-100 px-2.5 py-1 dark:bg-neutral-800">2 · SerpApi</span>
            <span className="text-neutral-300">→</span>
            <span className="rounded-full bg-neutral-100 px-2.5 py-1 dark:bg-neutral-800">3 · 다나와</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-neutral-500">
            앞 공급자가 미설정·오류·표본 3건 미만이면 다음으로 자동 전환합니다. 이 앱의 Bright Data 요청은 월 5,000회에서 멈추며, 다나와는 robots.txt 확인 후 요청 사이를 최소 10초 띄웁니다. Bright Data 무료 credits는 계정의 다른 제품과 공유되므로 실제 잔량은 공급자 대시보드가 기준입니다.
          </p>
          <div className="mt-4">
            <ConnectionEditor
              fields={MARKET_FIELDS.map((field) => ({ key: field.k, label: field.label, masked: masked(field.k), secret: field.secret }))}
            />
          </div>
        </div>
      </section>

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
                {!v && critical && blockedBy(k) > 0 && (
                  <span className="ml-auto shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/50 dark:text-red-400">
                    {blockedBy(k)}개 화면이 막혀 있음
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          설정 파일: <code className="break-all font-mono">{configFilePath()}</code> · 화면에는 설정 여부와 길이만 나오고 키 값은 어떤 조각도 표시하지 않습니다.
        </p>
        <div className="mt-4 rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
          <ConnectionEditor
            fields={KEYS.map((field) => ({ key: field.k, label: field.label, masked: masked(field.k), secret: field.secret !== false }))}
          />
        </div>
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
        <h2 className="mb-3 text-sm font-semibold">전체 카테고리 소싱</h2>
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900">
          {db.exists ? (
            <>
              <p>
                <b className="tabular-nums">{db.distinctKeywords.toLocaleString()}</b>개 키워드 ·{" "}
                <b className="tabular-nums">{db.days.length}</b>일 수집
              </p>
              <p className="mt-1 text-xs text-neutral-500">
                최근 실행 시드 {db.seeds.length.toLocaleString()}개 — {db.seeds.slice(0, 6).join(" · ")}
                {db.seeds.length > 6 ? " 외" : ""}
              </p>
              <p className="mt-2 text-xs text-neutral-400">
                수집은 소싱 화면의 “최신 수집” 버튼으로만 시작합니다 — 화면에 들어왔다는 이유로
                광고 API를 호출하지 않습니다. 상품·가격은 최종 키워드를 고른 뒤 조회합니다.
              </p>
            </>
          ) : (
            <p className="text-neutral-500">적재된 데이터가 없습니다. 쿠팡·네이버 연결 키를 저장한 뒤 소싱 화면에서 최신 수집을 실행하십시오.</p>
          )}
          <div className="mt-4 border-t border-neutral-100 pt-4 dark:border-neutral-800">
            <p className="mb-1 text-xs font-medium text-neutral-600 dark:text-neutral-400">사용자 추가 시드 · 쉼표 또는 줄바꿈으로 구분</p>
            <p className="mb-2 text-xs text-neutral-500">
              수집을 실행하면 쿠팡 중·소분류 전체를 훑습니다. 여기는 카테고리 트리에 없는 계절 상품군이나 관심 상품만 추가합니다.
            </p>
            <SourcingSeedsEditor initial={settings.sourcingSeeds} />
          </div>
          <div className="mt-4 border-t border-neutral-100 pt-4 dark:border-neutral-800">
            <p className="mb-1 text-xs font-medium text-neutral-600 dark:text-neutral-400">
              한 번의 수집에서 상품성을 판정할 키워드 수
            </p>
            <p className="mb-2 text-xs text-neutral-500">
              절기·장소·서비스처럼 팔 상품이 없는 검색어를 걸러냅니다. 로컬 AI가 판정하므로
              값이 클수록 수집이 오래 걸립니다.
            </p>
            <ClassifyLimitEditor initial={settings.llmClassifyLimit ?? 300} />
          </div>
          <p className="mt-3 break-all text-[11px] text-neutral-400">데이터 폴더: {dataDir()}</p>
        </div>
      </section>
    </div>
  );
}
