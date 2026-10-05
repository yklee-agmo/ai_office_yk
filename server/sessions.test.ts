import assert from "node:assert/strict";
import { test } from "node:test";
import { apprenticeKind, Sessions, toolLabel } from "./sessions.ts";

const ev = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  ({ hook_event_name, session_id: "s1", cwd: "/home/lee/proj/farm-app", ...extra });

test("a turn walks outdoor -> office -> farm -> outdoor", () => {
  const s = new Sessions();
  let v = s.handle(ev("SessionStart", { source: "resume" }), 0)!;
  assert.equal(v.zone, "outdoor");
  assert.equal(v.project, "farm-app");
  assert.equal(v.name, "보리");
  v = s.handle(ev("UserPromptSubmit", { prompt: "fix the login bug please" }), 1_000)!;
  assert.equal(v.state, "thinking");
  assert.equal(v.zone, "office");
  v = s.handle(ev("PreToolUse", { tool_name: "Edit", tool_input: { file_path: "/x/src/server.ts" } }), 2_000)!;
  assert.equal(v.zone, "farm");
  assert.equal(v.bubble, "Edit server.ts");
  assert.equal(v.toolCalls, 1);
  v = s.handle(ev("Stop"), 61_000)!;
  assert.equal(v.zone, "outdoor");
  assert.equal(v.activeMs, 60_000);
});

test("notification puts the session in the office waiting", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit"), 0);
  const v = s.handle(ev("Notification", { message: "Claude needs your permission to use Bash" }), 10)!;
  assert.equal(v.state, "waiting");
  assert.equal(v.zone, "office");
});

test("subagents spawn apprentices and their tools count half", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit"), 0);
  let v = s.handle(ev("PreToolUse", { tool_name: "Task", tool_use_id: "t1", tool_input: { subagent_type: "Explore" } }), 1)!;
  assert.equal(v.apprentices.length, 1);
  assert.equal(v.apprentices[0].kind, "scout");
  v = s.handle(ev("PreToolUse", { tool_name: "Grep", agent_id: "a1" }), 2)!;
  assert.equal(v.toolCalls, 1.5);
  v = s.handle(ev("PostToolUse", { tool_name: "Task", tool_use_id: "t1" }), 3)!;
  assert.equal(v.apprentices[0].state, "delivering");
});

test("level goes up by active time or tool calls", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit"), 0);
  let v = s.handle(ev("PreToolUse", { tool_name: "Read" }), 31 * 60_000)!;
  assert.equal(v.level, 2);
  assert.ok(v.levelUpAt);
  for (let i = 0; i < 300; i++) v = s.handle(ev("PreToolUse", { tool_name: "Read" }), 31 * 60_000 + i)!;
  assert.equal(v.level, 3);
});

test("long idle moves to the lounge", () => {
  const s = new Sessions();
  s.handle(ev("Stop"), 0);
  s.tick(21 * 60_000);
  assert.equal(s.list()[0].zone, "lounge");
  assert.equal(s.list()[0].bubble, "20분 동안 지시가 없어 휴식 중", "the farmer says why it went to the lounge");
});

test("a farmer leaving by the elevator says why", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit"), 0);
  assert.equal(s.end("s1", 1_000, "창이 닫혀서 퇴근해요")?.bubble, "창이 닫혀서 퇴근해요");
  const t = new Sessions();
  t.handle(ev("UserPromptSubmit"), 0);
  assert.equal(t.handle(ev("SessionEnd"), 1_000)?.bubble, "세션 종료 · 퇴근해요");
  const u = new Sessions();
  u.handle(ev("UserPromptSubmit"), 0);
  assert.equal(u.end("s1", 1_000)?.bubble, "퇴근해요");
});

test("helpers", () => {
  assert.equal(apprenticeKind("Plan"), "surveyor");
  assert.equal(apprenticeKind("general-purpose"), "worker");
  assert.equal(toolLabel("Bash", { command: "npm test\nmore" }), "Bash npm test");
});

test("SubagentStart binds to the Agent call, SubagentStop delivers it", () => {
  const s = new Sessions();
  s.handle(ev("PreToolUse", { tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "Plan" } }), 0);
  let v = s.handle(ev("SubagentStart", { agent_id: "a1", agent_type: "Plan" }), 1)!;
  assert.equal(v.apprentices.length, 1);
  assert.equal(v.apprentices[0].agentId, "a1");
  v = s.handle(ev("SubagentStop", { agent_id: "a1", agent_type: "Plan" }), 2)!;
  assert.equal(v.apprentices[0].state, "delivering");
});

test("rate limit sends the farmer to the lounge, idle_prompt does not", () => {
  const s = new Sessions();
  s.handle(ev("Stop"), 0);
  let v = s.handle(ev("Notification", { notification_type: "idle_prompt", message: "waiting" }), 1)!;
  assert.equal(v.zone, "outdoor");
  v = s.handle(ev("StopFailure", { error_type: "rate_limit" }), 2)!;
  assert.equal(v.zone, "lounge");
});

test("mcp tool labels are shortened", () => {
  assert.equal(toolLabel("mcp__plugin_playwright_playwright__browser_take_screenshot", {}), "playwright browser_take_screenshot");
  assert.equal(toolLabel("mcp__blender__get_scene_info", {}), "blender get_scene_info");
});

test("a web-launched session survives the end of its claude -p run", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit"), 0);
  s.patch("s1", { managed: true });
  const v = s.handle(ev("SessionEnd", { reason: "other" }), 5)!;
  assert.equal(v.state, "done");
  assert.equal(v.zone, "outdoor");
});

test("after a restart, silent 'working' sessions are settled without counting the downtime", () => {
  const t0 = 1_000_000;
  const restored = { ...new Sessions().handle(ev("UserPromptSubmit"), t0)!, state: "working" as const, zone: "farm" as const,
    activeMs: 60_000, updatedAt: t0 };
  const s = new Sessions([restored]);
  assert.equal(s.normalizeStale(t0 + 11 * 60_000), 1);
  const v = s.list()[0];
  assert.equal(v.state, "done");
  assert.equal(v.zone, "outdoor");
  assert.equal(v.bubble, "10분 넘게 소식이 없어 대기로 바꿨어요");
  assert.equal(v.activeMs, 60_000); // the 11 silent minutes are not added
});

test("a resumed session gets its farmer and XP back from the earlier record", () => {
  const first = new Sessions();
  first.handle(ev("UserPromptSubmit"), 0);
  for (let i = 0; i < 120; i++) first.handle(ev("PreToolUse", { tool_name: "Read" }), 10 + i);
  const old = { ...first.list()[0], state: "ended" as const };
  const s = new Sessions([], (id) => (id === "s1" ? old : undefined));
  const v = s.handle(ev("SessionStart", { source: "resume" }), 999_999)!;
  assert.equal(v.name, old.name);
  assert.equal(v.toolCalls, 120);
  assert.equal(v.level, 2);
  assert.equal(v.zone, "outdoor");
});

test("an older event arriving late does not roll the state back", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit"), 10_000);
  s.handle(ev("Stop"), 20_000);
  const v = s.handle(ev("PreToolUse", { tool_name: "Edit" }), 15_000)!; // replayed from the spool
  assert.equal(v.state, "done");
});

test("a fresh or picker session gets no farmer until it is resumed or prompted", () => {
  const s = new Sessions();
  assert.equal(s.handle(ev("SessionStart", { source: "startup" }), 0), null);
  assert.equal(s.handle(ev("Notification", { notification_type: "idle_prompt" }), 60_000), null);
  assert.equal(s.handle(ev("SessionEnd", { reason: "other" }), 70_000), null);
  assert.equal(s.list().length, 0);
  assert.equal(s.handle(ev("UserPromptSubmit", { prompt: "hi" }), 80_000)!.state, "thinking");
  assert.ok(s.handle(ev("SessionStart", { session_id: "s2", source: "resume" }), 90_000));
  assert.equal(s.list().length, 2);
});

test("committing or pushing takes the farmer outdoors; the next tool brings it back to the farm", () => {
  const s = new Sessions();
  s.handle(ev("UserPromptSubmit", { prompt: "commit and push" }), 0);
  let v = s.handle(ev("PreToolUse", { tool_name: "Bash", tool_input: { command: "git add -A && git commit -m 'fix'" } }), 1_000)!;
  assert.equal(v.state, "working");
  assert.equal(v.zone, "outdoor");
  assert.equal(v.bubble, "📦 커밋 중");
  v = s.handle(ev("PreToolUse", { tool_name: "Bash", tool_input: { command: "git push origin main" } }), 2_000)!;
  assert.equal(v.zone, "outdoor");
  assert.equal(v.bubble, "🚚 push 중");
  v = s.handle(ev("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } }), 3_000)!;
  assert.equal(v.zone, "farm");
  v = s.handle(ev("PreToolUse", { tool_name: "Bash", tool_input: { command: "git status" } }), 4_000)!;
  assert.equal(v.zone, "farm", "other git commands are ordinary work");
});
