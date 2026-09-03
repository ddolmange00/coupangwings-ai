// 키워드 → 상품 → 초안 → 등록 직전까지 **한 번에**.
//
// 대표님 목표(2026-09-03): "키워드 발굴 + 상품 발굴(예상판매가격 + 상세페이지생성)까지 자동화
// → 상세페이지 등록까지 매끄럽게". 조각은 다 있었는데 이어져 있지 않았다 — 이게 그 한 줄이다.
//
// 사용:
//   node --experimental-strip-types scripts/run-sourcing.mjs 수저통 칼꽂이 [--take 3]
//   node --experimental-strip-types scripts/run-sourcing.mjs --auto 5 [--take 2]
//     └ --auto 는 저장된 분류에서 상품 키워드를 골라 온다(카테고리 탐색 자동화).
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { runSourcing, pickKeywords } = await import("../lib/sourcingRun.ts");
const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
const { realProductDeps } = await import("./productDeps.mjs");
const dome = await import("../lib/domeggook.ts");
const { llmChat } = await import("../lib/llm.ts");
const { doubtBand } = await import("../lib/matchAdjudicator.ts");

const args = process.argv.slice(2);
const takeAt = args.indexOf("--take");
const take = takeAt >= 0 ? Number(args[takeAt + 1]) || 3 : 3;
const autoAt = args.indexOf("--auto");
const autoN = autoAt >= 0 ? Number(args[autoAt + 1]) || 5 : 0;
const given = args.filter((a, i) => !a.startsWith("--") && i !== takeAt + 1 && i !== autoAt + 1);

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"));
ensureSourcingSchema(db);

const keywords = autoN ? pickKeywords(db, { limit: autoN, exclude: given }) : given;
if (!keywords.length) {
  console.log(autoN ? "고를 만한 상품 키워드가 없습니다(분류된 키워드가 부족합니다)." : "키워드를 하나 이상 주십시오.");
  process.exit(1);
}
if (autoN) console.log(`자동 선택: ${keywords.join(" · ")}
`);

const deps = {
  ...(await realProductDeps()),
  detailImages: async (no, market) => {
    const r = await dome.detailImages(no, market);
    if (!r.ok) throw new Error(r.reason);
    return r.data;
  },
  write: async (system, user) => {
    const r = await llmChat(system, [{ role: "user", content: user }], { numPredict: 300, temperature: 0.2, timeoutMs: 45_000 });
    return r.text;
  },
  doubtBand: async (title, samples) => {
    const d = await doubtBand(title, samples, {
      ask: async (system, user) => {
        const r = await llmChat(system, [{ role: "user", content: user }], { numPredict: 120, temperature: 0, timeoutMs: 30_000 });
        return r.text;
      },
    });
    return { suspect: d.suspect, failures: d.failures };
  },
};

/** 같은 공급사의 공통 배너를 가리려면 키워드를 넘어 누적해야 한다. */
const seenImages = [];
let totals = { scanned: 0, opened: 0, drafted: 0, ready: 0, dropped: 0 };

for (const keyword of keywords) {
  const started = Date.now();
  const r = await runSourcing(db, { keyword, take, seenImages }, deps);
  for (const s of r.steps) if (s.draft) seenImages.push({ no: s.no, urls: [] });
  totals = {
    scanned: totals.scanned + r.scanned, opened: totals.opened + r.opened,
    drafted: totals.drafted + r.drafted, ready: totals.ready + r.ready,
    dropped: totals.dropped + r.dropped,
  };
  console.log(`\n${"=".repeat(76)}`);
  console.log(`■ ${keyword} — 목록 ${r.scanned}건 · 상세 ${r.opened}건 · 초안 ${r.drafted}건 · 등록준비 ${r.ready}건 · 접음 ${r.dropped}건 · ${((Date.now() - started) / 1000).toFixed(0)}초`);
  for (const s of r.steps) {
    console.log(`\n  ${s.ok ? "✅" : "△"} ${s.title.slice(0, 46)}`);
    console.log(`     ${s.note}`);
    if (s.draft) {
      const p = s.draft.price;
      console.log(`     매입 ${s.draft.supplyCost.toLocaleString("ko-KR")}원 → 판매 ${p.low.toLocaleString("ko-KR")}~${p.high.toLocaleString("ko-KR")}원 (권장 ${p.mid.toLocaleString("ko-KR")}) · 마진 ${s.draft.marginRate == null ? "—" : (s.draft.marginRate * 100).toFixed(1) + "%"}`);
    }
    for (const m of s.missing) console.log(`     🔴 ${m}`);
    for (const f of s.review?.findings ?? []) {
      const mark = { blocker: "🔴", warning: "⚠️ ", note: "·" }[f.severity];
      console.log(`     ${mark} [${f.field}] ${f.says.slice(0, 110)}`);
    }
  }
  for (const f of r.failures) console.log(`\n  ? ${f.slice(0, 140)}`);
}

console.log(`\n${"─".repeat(76)}`);
console.log(`합계 — 목록 ${totals.scanned}건 · 상세 ${totals.opened}건 · 초안 ${totals.drafted}건 · **등록 준비 ${totals.ready}건** · 검수가 접음 ${totals.dropped}건`);
console.log("등록은 사람이 승인한 뒤입니다 — 여기까지가 자동입니다.");
db.close();
