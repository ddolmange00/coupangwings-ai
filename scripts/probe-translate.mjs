// 파파고 vs LLM 번역 품질을 실제 소싱 키워드로 대조한다. 어느 쪽이 나은지 눈으로 본다.
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");

const { papagoTranslate, glossary } = await import("../lib/translate.ts");
const { DatabaseSync } = await import("node:sqlite");

const db = new DatabaseSync(path.join(root, "data", "sourcing.db"), { readOnly: true });
const words = process.argv.length > 2
  ? process.argv.slice(2)
  : db.prepare(`SELECT k.keyword FROM keyword_daily k LEFT JOIN keyword_category c ON c.keyword=k.keyword
      WHERE k.snapshot_date=(SELECT MAX(snapshot_date) FROM keyword_daily)
        AND k.total_qc>=8000 AND c.sourcing_fit=1
      ORDER BY k.total_qc DESC LIMIT 14`).all().map((r) => r.keyword);
db.close();

const g = glossary();
console.log("키워드".padEnd(14), "파파고 EN".padEnd(30), "파파고 ZH");
console.log("─".repeat(74));
for (const w of words) {
  const [en, zh] = await Promise.all([papagoTranslate(w, "en"), papagoTranslate(w, "zh-CN")]);
  const mark = g[w] ? " ★용어집" : "";
  console.log(
    w.padEnd(14),
    (en.ok ? en.text : "실패 " + en.reason.slice(0, 24)).padEnd(30),
    (zh.ok ? zh.text : "실패"),
    mark,
  );
}
