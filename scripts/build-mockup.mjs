// 목업 HTML 에 실제 API 응답을 주입한다. 지어낸 숫자로 승인을 받으면 안 되기 때문이다.
// 사용: node --experimental-strip-types scripts/build-mockup.mjs <template.html> <out.html>
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { resolveKeywords, defaultResolveDeps, latestSnapshot } = await import("../lib/keywordResolve.ts");

const [templatePath, outPath] = process.argv.slice(2);
if (!templatePath || !outPath) throw new Error("사용법: build-mockup.mjs <template> <out>");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const deps = await defaultResolveDeps();
const snapshotDate = latestSnapshot(db);

const slim = (rows) =>
  (rows ?? []).map((r) => ({
    kw: r.keyword,
    g: r.grade,
    s: r.score,
    a: r.action,
    origin: r.origin,
    path: r.category?.path ?? null,
    rank: r.category?.rank ?? null,
    blocked: r.scored.blocked,
    cov: Math.round(r.scored.evidence.coverage * 1000) / 1000,
    obs: r.scored.evidence.observed,
    parts: r.scored.components.map((c) => ({
      l: c.label, v: c.value, w: c.weight, raw: c.raw, src: c.source, f: c.formula,
    })),
    e: {
      qc: r.evidence.monthlyQc, depth: r.evidence.adDepth,
      bid1: r.evidence.bid1, bid3: r.evidence.bid3,
      supply: r.evidence.supplyCount, clicks: r.evidence.monthlyClicks,
      news: r.evidence.newsShare, buzz: r.evidence.trendRatio,
    },
    t: (r.evidence.trendSeries ?? []).map((p) => ({ p: p.period.slice(0, 7), q: p.estimatedQc })),
  }));

// 실제 상위(2026-09-02 재채점) — 지어낸 목록이 아니다.
const products = [
  "종합비타민", "고압세척기", "보냉가방", "온습도계", "지퍼백",
  "고양이사료", "영양제", "바닥매트", "여행용크로스백", "현관CCTV",
];
// 차단 표본 — 사유가 서로 다른 것을 하나씩 담는다(서비스 / 정보탐색 / LLM 판정).
const blocked = ["키링제작", "티셔츠주문제작", "올리브유추천", "추석", "미세먼지"];

const out = {};
const list = await resolveKeywords(db, { mode: "list", snapshotDate, keywords: [...products, ...blocked] }, deps);
out.list = list.ok ? slim(list.data) : [];

const cid = (db.prepare("SELECT cid FROM datalab_rank GROUP BY cid ORDER BY COUNT(*) DESC LIMIT 1").get())?.cid;
if (cid) {
  const cat = await resolveKeywords(db, { mode: "category", cid, snapshotDate, limit: 8 }, deps);
  out.category = cat.ok ? slim(cat.data) : [];
}
const search = await resolveKeywords(db, { mode: "search", query: "실리콘밥주걱거치대" }, deps);
out.search = search.ok ? slim(search.data) : [];
db.close();

const template = fs.readFileSync(templatePath, "utf-8");
if (!template.includes("__MOCKUP_DATA__")) throw new Error("템플릿에 __MOCKUP_DATA__ 자리가 없습니다");
fs.writeFileSync(outPath, template.replace("__MOCKUP_DATA__", JSON.stringify(out)), "utf-8");

const n = (k) => (out[k] ?? []).length;
console.log(`주입 완료 — list ${n("list")} · category ${n("category")} · search ${n("search")} → ${outPath}`);
console.log(`용량 ${Math.round(fs.statSync(outPath).size / 1024)}KB`);
