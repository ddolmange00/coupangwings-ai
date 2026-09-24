import assert from "node:assert/strict";
import test from "node:test";

import { goalQuestion, roadmapLink } from "../src/lib/partner/labels.ts";

test("제안 질문 — 이번달 남은 날(오늘 포함)을 넣는다", () => {
  assert.match(goalQuestion(new Date(2026, 8, 24)), /^이번달 7일 남았습니다/);
  assert.match(goalQuestion(new Date(2026, 1, 28)), /^이번달 1일 남았습니다/);
});

test("로드맵 링크 — 새 화면으로, 동업자에게 설정 링크 없음, 모르는 주소는 옛 화면", () => {
  assert.deepEqual(roadmapLink("/cs", false), { href: "/orders?tab=inquiry", spa: true });
  assert.deepEqual(roadmapLink("/tax", true), { href: "/results?tab=tax", spa: true });
  assert.equal(roadmapLink("/settings", false), null);
  assert.deepEqual(roadmapLink("/settings", true), { href: "/settings", spa: true });
  assert.deepEqual(roadmapLink("/products/new", true), { href: "/review", spa: true });
  assert.deepEqual(roadmapLink("/somewhere-old", true), { href: "/somewhere-old", spa: false });
  assert.equal(roadmapLink(null, true), null);
});
