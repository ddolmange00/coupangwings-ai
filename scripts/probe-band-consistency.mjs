// LLM 밴드 정제가 **일관된가**. 같은 실행에서 같은 상품에 정반대 판정이 나왔다(실측 2026-09-03).
// 두 가설을 가른다.
//   H1 목록으로 물어서 생긴 문맥 효과다 → 건별로 물으면 일관될 것이다
//   H2 이 판단 자체가 모델에게 어렵다  → 어떻게 물어도 흔들릴 것이다
import path from "node:path";
const root = path.join(process.env.APPDATA, "카이브라 AI");
process.env.KAIBRA_CONFIG_DIR = root;
process.env.KAIBRA_DATA_DIR = path.join(root, "data");
const { llmChat } = await import("../lib/llm.ts");

const ask = async (system, user) => {
  const r = await llmChat(system, [{ role: "user", content: user }], { numPredict: 120, temperature: 0 });
  return r.text;
};

// 실측에서 정반대 판정이 나온 두 건
const cases = [
  { supply: "칼블럭 스테인레스칼꽂이 칼꽂이 칼정리함 칼보관함", cand: "살림마녀 스텐 칼 꽂이 칼 브럭 보관함 칼 블럭 칼 도마거치대" },
  { supply: "스테인리스 칼블럭 칼꽂이", cand: "살림마녀 스텐 칼 꽂이 칼 브럭 보관함 칼 블럭 칼 도마거치대" },
  { supply: "칼블럭 스테인레스칼꽂이 칼꽂이 칼정리함 칼보관함", cand: "나인딜즈 쿠지나인 스테인리스 멀티 칼 블럭" },
  { supply: "스테인리스 칼블럭 칼꽂이", cand: "나인딜즈 쿠지나인 스테인리스 멀티 칼 블럭" },
];

const SYSTEM =
  "당신은 온라인 셀러입니다. 내 상품과 후보가 **같은 값을 매겨도 되는 상품**인지 판정합니다. " +
  "형태·용도·구성이 같아야 합니다. 브랜드·색상·소재가 다른 것은 괜찮습니다 — 같은 물건의 변형입니다.";

const ROUNDS = 3;
console.log(`건별로 ${ROUNDS}회씩 물어 흔들림을 본다 (temperature 0)\n`);
let flips = 0;
for (const c of cases) {
  const answers = [];
  for (let i = 0; i < ROUNDS; i++) {
    const raw = await ask(SYSTEM,
      `내 상품: ${c.supply}\n후보: ${c.cand}\n\n같은 값을 매겨도 되는 상품입니까?\n형식(한 줄): YES 또는 NO`);
    answers.push(/\bYES\b/i.test(raw) ? "YES" : /\bNO\b/i.test(raw) ? "NO" : "?");
  }
  const stable = new Set(answers).size === 1;
  if (!stable) flips++;
  console.log(`  ${stable ? "안정" : "흔들림"} [${answers.join(" ")}]  ${c.supply.slice(0, 22)} ↔ ${c.cand.slice(0, 34)}`);
}
console.log(`\n같은 질문 반복에서 흔들린 것 ${flips}/${cases.length}건`);

// 같은 후보를 서로 다른 도매 제목에 물었을 때 답이 갈리나 (문맥 효과의 직접 증거)
console.log("\n같은 후보, 다른 도매 제목 — 답이 갈리나:");
console.log("  (위 1·2행이 같은 후보 · 3·4행이 같은 후보)");
