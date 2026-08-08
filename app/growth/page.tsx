import { readGrowth, readNotes, readPlaybook } from "@/lib/growth";
import { ROADMAP, currentStage } from "@/lib/roadmap";
import { has } from "@/lib/env";
import { PageHead } from "@/app/Panels";
import Roadmap from "./Roadmap";
import Playbook from "./Playbook";
import Notes from "./Notes";
import Consult from "./Consult";

export const dynamic = "force-dynamic";

/**
 * 성장 로드맵 — "지금 뭘 해야 하나"를 단계로 답하는 화면.
 *
 * 🔴 이 화면의 데이터(체크 상태·메모·플레이북)가 **그대로 AI 상담 컨텍스트**가 된다
 *    (대표님 요구). 화면 전용 포맷을 만들지 않고 의미 단위 JSON 을 그대로 쓴다.
 */
export default async function Growth() {
  const growth = readGrowth();
  const notes = readNotes();
  const playbook = readPlaybook();
  const cur = currentStage(growth.checked);
  const total = ROADMAP.flatMap((s) => s.items.filter((i) => !i.optional)).length;
  const doneAll = ROADMAP.flatMap((s) => s.items.filter((i) => !i.optional)).filter(
    (i) => growth.checked[i.id],
  ).length;

  return (
    <div className="space-y-6">
      <PageHead
        title="성장 로드맵"
        tagline="매출 단계별로 지금 할 일 · 조사 근거 · 내 메모를 한곳에"
        right={
          <span className="text-xs text-neutral-500">
            {doneAll}/{total} 완료 · 현재 {cur.stage.title}
          </span>
        }
      />

      <Roadmap initial={growth.checked} />

      <section>
        <h2 className="mb-2 text-sm font-semibold">참고사항 · 꿀팁</h2>
        {playbook.reason ? (
          <p className="text-xs text-amber-700 dark:text-amber-400">{playbook.reason}</p>
        ) : (
          <Playbook cards={playbook.cards} source={playbook.source} />
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">내 메모</h2>
        <Notes initial={notes} />
      </section>

      <Consult hasKey={has("ANTHROPIC_API_KEY")} />
    </div>
  );
}
