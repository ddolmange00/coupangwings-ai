// LLM 상품성 분류를 반복 실행해 라벨을 쌓는다. 등급 산식의 판별력 검증에 쓸 정답 표본.
// 백그라운드 실행용 — 진행 상황은 stdout 으로만 남긴다.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { classifyTopKeywords } = await import("../lib/sourcingCollector.ts");
const { llmStatus } = await import("../lib/llm.ts");

const status = await llmStatus();
if (!status.available) {
  console.log(`LLM 사용 불가 — ${status.reason ?? "사유 미상"}`);
  process.exit(1);
}
console.log(`분류기: ${status.model}`);

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"));
db.exec("PRAGMA busy_timeout=20000");
const latest = db.prepare("SELECT MAX(snapshot_date) d FROM keyword_daily").get().d;
const before = db.prepare("SELECT COUNT(*) n FROM keyword_category WHERE sourcing_fit IS NOT NULL").get().n;
console.log(`시작 — 스냅샷 ${latest} · 기존 라벨 ${before}건`);

let total = 0;
for (let round = 1; round <= 40; round += 1) {
  const t0 = Date.now();
  let n = 0;
  try {
    n = await classifyTopKeywords(db, latest);
  } catch (error) {
    console.log(`[${round}] 실패 — ${error instanceof Error ? error.message : String(error)}`);
    break;
  }
  total += n;
  const labelled = db.prepare("SELECT COUNT(*) n FROM keyword_category WHERE sourcing_fit IS NOT NULL").get().n;
  console.log(`[${round}] ${n}건 분류 · 누적 라벨 ${labelled}건 · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
  if (n === 0) { console.log("대상 소진 — 종료"); break; }
}
console.log(`끝 — 이번 실행 ${total}건`);
db.close();
