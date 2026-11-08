import assert from "node:assert/strict";
import { test } from "node:test";
import { LEVEL_RULES } from "../../shared/types.ts";
import type { SessionView, TodoItem } from "../../shared/types.ts";
import { PHASES, ago, levelRatio, progressOf, rank } from "./progress.ts";

function session(over: Partial<SessionView> = {}): SessionView {
  return {
    id: "s1", name: "보리", roman: "bori", color: 0x8ccb8a, project: "p", cwd: "/p", floor: "p",
    state: "idle", zone: "outdoor", level: 1, activeMs: 0, toolCalls: 0, tool: null, bubble: null,
    apprentices: [], startedAt: 0, updatedAt: 0, levelUpAt: null, ...over,
  };
}
const todo = (key: TodoItem["key"]): TodoItem => ({ key, detail: "", action: null });

test("진행 단계는 상태에서 나온다", () => {
  assert.equal(progressOf(session({ state: "idle" })).step, 0);
  assert.equal(progressOf(session({ state: "thinking" })).step, 1);
  assert.equal(progressOf(session({ state: "working" })).step, 2);
  assert.equal(progressOf(session({ state: "waiting" })).step, 2);
});

test("일하는 중에는 진행바가 흐르고, 확인이 필요하면 막힌 상태", () => {
  assert.equal(progressOf(session({ state: "working" })).live, true);
  assert.equal(progressOf(session({ state: "waiting" })).live, false);
  assert.equal(progressOf(session({ state: "waiting" })).blocked, true);
  assert.equal(progressOf(session({ state: "done" })).blocked, false);
});

test("턴이 끝나면 남은 할 일이 단계를 정한다", () => {
  assert.equal(progressOf(session({ state: "done", todos: [todo("reply")] })).step, 3);
  assert.equal(progressOf(session({ state: "done", todos: [todo("commit"), todo("push")] })).step, 4);
  assert.equal(progressOf(session({ state: "done", todos: [todo("push")] })).step, 5);
  assert.equal(progressOf(session({ state: "resting", unpushed: 2 })).step, 5);
  // 할 일이 없으면 다 끝난 상태 (진행바 100%)
  const clean = progressOf(session({ state: "done", unpushed: 0 }));
  assert.equal(clean.step, PHASES.length);
  assert.equal(clean.ratio, 1);
});

test("지나온 단계만 done, 지금 단계만 active", () => {
  const p = progressOf(session({ state: "working" }));
  assert.deepEqual(p.phases.map((x) => x.done), [true, true, false, false, false, false]);
  assert.deepEqual(p.phases.map((x) => x.active), [false, false, true, false, false, false]);
  // 다 끝났으면 active 없음
  assert.ok(progressOf(session({ state: "done" })).phases.every((x) => x.done && !x.active));
});

test("진행바 아래 한 줄은 지금 쓰는 도구 → 할 일 → 상태 순", () => {
  assert.equal(progressOf(session({ state: "working", tool: "Edit office.ts" })).note, "Edit office.ts");
  assert.equal(progressOf(session({ state: "done", todos: [todo("commit")] })).note, "커밋할 변경이 있어요");
  assert.equal(progressOf(session({ state: "resting", unpushed: 3 })).note, "push 대기 · 커밋 3개");
  assert.equal(progressOf(session({ state: "idle" })).note, "대기");
});

test("숙련도 진행률", () => {
  assert.equal(levelRatio(session({ level: 1 })), 0);
  assert.equal(levelRatio(session({ level: 1, toolCalls: LEVEL_RULES.lv2.toolCalls })), 1);
  assert.equal(levelRatio(session({ level: 3 })), 1);
});

test("경과 표시", () => {
  const now = 1_000_000_000;
  assert.equal(ago(now, now), "방금");
  assert.equal(ago(now - 5 * 60_000, now), "5분 전");
  assert.equal(ago(now - 3 * 3_600_000, now), "3시간 전");
  assert.equal(ago(now - 2 * 86_400_000, now), "2일 전");
});

test("확인이 필요한 세션이 맨 위로 정렬된다", () => {
  const list = [session({ state: "idle" }), session({ state: "working" }), session({ state: "waiting" })];
  assert.deepEqual([...list].sort((a, b) => rank(a) - rank(b)).map((s) => s.state), ["waiting", "working", "idle"]);
});
