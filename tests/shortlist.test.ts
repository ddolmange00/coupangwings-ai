import assert from "node:assert/strict";
import test from "node:test";
import { evidenceRankOf, rankShortlist, type RankCandidate } from "../lib/shortlist.ts";

function item(patch: Partial<RankCandidate> & Pick<RankCandidate, "id">): RankCandidate {
  return {
    title: patch.id,
    profitWon: 5_000,
    marginRate: 0.2,
    evidenceRank: 2,
    demand: 3,
    competition: 10,
    complianceBlock: false,
    complianceReason: null,
    belowMinProfit: false,
    ...patch,
  };
}

test("규정 차단과 최소이익 미달은 순위 전에 탈락하고, 나머지는 상위 N만 승인 대기", () => {
  const decisions = rankShortlist(
    [
      item({ id: "block", complianceBlock: true, complianceReason: "상표 차단", profitWon: 99_000 }),
      item({ id: "poor", belowMinProfit: true, profitWon: 400, dropReason: "기대이익 400원 < 최소이익 1,000원" }),
      item({ id: "a", profitWon: 8_000, evidenceRank: 5 }),
      item({ id: "b", profitWon: 8_000, evidenceRank: 3 }),
      item({ id: "c", profitWon: 3_000 }),
      item({ id: "unknown", profitWon: null }),
    ],
    2,
  );
  const kind = Object.fromEntries(decisions.map((d) => [d.id, d.kind]));
  assert.equal(kind.block, "auto_drop");
  assert.equal(kind.poor, "auto_drop");
  assert.match(decisions.find((d) => d.id === "poor")?.reason ?? "", /400/);
  assert.equal(kind.a, "shortlist");
  assert.equal(decisions.find((d) => d.id === "a")?.rank, 1);
  assert.equal(kind.b, "shortlist");
  assert.equal(kind.c, "held");
  assert.equal(kind.unknown, "held");
  assert.match(decisions.find((d) => d.id === "c")?.reason ?? "", /상위 2건 밖/);
});

test("같은 이익이면 동일상품 근거가 중앙값보다 앞선다", () => {
  assert.ok(evidenceRankOf("exact", "floor") > evidenceRankOf("median", "confirmed"));
  const [first] = rankShortlist(
    [item({ id: "med", evidenceRank: evidenceRankOf("median", null) }), item({ id: "ex", evidenceRank: evidenceRankOf("exact", null) })],
    1,
  );
  assert.equal(first?.id, "ex");
  assert.equal(first?.kind, "shortlist");
});

test("칸 수는 인자 그대로. 1 미만은 1", () => {
  const one = rankShortlist([item({ id: "a" }), item({ id: "b", profitWon: 1_000 })], 1);
  assert.equal(one.filter((d) => d.kind === "shortlist").length, 1);
  assert.equal(rankShortlist([item({ id: "a" })], 0).filter((d) => d.kind === "shortlist").length, 1);
});
