import assert from "node:assert/strict";
import { test } from "node:test";
import { apprenticeKind, Sessions, toolLabel } from "./sessions.ts";

const ev = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  ({ hook_event_name, session_id: "s1", cwd: "/home/lee/proj/farm-app", ...extra });

test("a turn walks outdoor -> office -> farm -> outdoor", () => {
  const s = new Sessions();
  let v = s.handle(ev("SessionStart"), 0)!;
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
