// 그래프 탭 집계: 이벤트를 상태 구간으로 묶고, 조용한 시간은 일한 시간에서 빼야 합니다.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionView } from "../shared/types.ts";
import { QUIET_MS, WAIT_CAP_MS, bucketsOf, lanesOf, stuckOf } from "./graph.ts";
import type { RawEvent } from "./graph.ts";

const T0 = 1_700_000_000_000;
const min = (n: number) => n * 60_000;

function session(over: Partial<SessionView> = {}): SessionView {
  return {
    id: "s1", name: "보리", roman: "bori", color: 0x8ccb8a, project: "p", cwd: "/p", floor: "f",
    state: "working", zone: "farm", level: 1, activeMs: 0, toolCalls: 0, tool: null, bubble: null,
    apprentices: [], startedAt: T0, updatedAt: T0, levelUpAt: null, ...over,
  };
}
const ev = (ts: number, event: string, id = "s1"): RawEvent => ({ id, event, tool: null, ts });

test("질문 → 도구 → 끝: 상태 구간이 이어진다", () => {
  const events = [
    ev(T0, "SessionStart"),
    ev(T0 + min(1), "UserPromptSubmit"),
    ev(T0 + min(2), "PreToolUse"),
    ev(T0 + min(5), "Stop"),
  ];
  const [lane] = lanesOf(events, [session({ state: "done" })], T0, T0 + min(6));
  assert.deepEqual(lane.spans.map((s) => s.state), ["idle", "thinking", "working", "done"]);
  assert.equal(lane.toolCalls, 1);
  // 계획 1분 + 작업 3분 = 4분 (확인 대기는 따로 셉니다)
  assert.equal(lane.activeMs, min(4));
  assert.equal(lane.blockedMs, 0);
});

test("소식이 끊기면 그만큼은 일한 시간에서 뺀다", () => {
  const events = [
    ev(T0, "UserPromptSubmit"),
    ev(T0 + min(60), "PreToolUse"), // 한 시간 뒤에야 다음 소식
  ];
  const [lane] = lanesOf(events, [session()], T0, T0 + min(61));
  // 앞 10분만 일한 것으로 치고 나머지는 '쉼'
  assert.equal(lane.activeMs, QUIET_MS + min(1));
  assert.ok(lane.spans.some((s) => s.state === "resting"), JSON.stringify(lane.spans));
});

test("기간 밖은 잘라 낸다", () => {
  const events = [ev(T0 - min(30), "UserPromptSubmit"), ev(T0 + min(5), "PreToolUse")];
  const [lane] = lanesOf(events, [session()], T0, T0 + min(10));
  assert.ok(lane.spans.every((s) => s.from >= T0 && s.to <= T0 + min(10)), JSON.stringify(lane.spans));
});

test("세션이 여러 개면 오래 일한 순으로", () => {
  const events = [
    ev(T0, "UserPromptSubmit", "a"), ev(T0 + min(2), "Stop", "a"),
    ev(T0, "UserPromptSubmit", "b"), ev(T0 + min(8), "Stop", "b"),
  ];
  const lanes = lanesOf(events, [session({ id: "a", name: "가" }), session({ id: "b", name: "나" })], T0, T0 + min(9));
  assert.deepEqual(lanes.map((l) => l.name), ["나", "가"]);
});

test("시간대별 막대: 도구 호출과 일한 시간이 각 칸에 담긴다", () => {
  const events = [
    ev(T0 + min(5), "UserPromptSubmit"), ev(T0 + min(10), "PreToolUse"),
    ev(T0 + min(70), "UserPromptSubmit"), ev(T0 + min(75), "PreToolUse"), ev(T0 + min(80), "Stop"),
  ];
  const lanes = lanesOf(events, [session()], T0, T0 + min(120));
  const buckets = bucketsOf(lanes, events, T0, T0 + min(120), min(60));
  assert.equal(buckets.length, 2);
  assert.deepEqual(buckets.map((b) => b.tools), [1, 1]);
  assert.ok(buckets[0].activeMs > 0 && buckets[1].activeMs > 0, JSON.stringify(buckets));
  // 소식이 끊겼던 50분은 일한 시간에 들어가지 않습니다
  assert.ok(buckets[0].activeMs <= min(20), JSON.stringify(buckets));
});

test("오래 멈춰 있던 곳을 찾아 준다", () => {
  const events = [
    ev(T0, "UserPromptSubmit"),
    ev(T0 + min(1), "Notification"), // 확인 기다림
    ev(T0 + min(9), "PreToolUse"),   // 8분 뒤에야 사람이 눌러 줌
  ];
  const lanes = lanesOf(events, [session()], T0, T0 + min(10));
  const stuck = stuckOf(lanes, min(5));
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0].to - stuck[0].from, min(8));
});

test("확인 대기는 일한 시간과 따로 세고, 상한까지만", () => {
  const events = [
    ev(T0, "UserPromptSubmit"),
    ev(T0 + min(1), "Notification"),   // 사람 확인을 기다림
    ev(T0 + min(21), "PreToolUse"),    // 20분 뒤에 눌러 줌
  ];
  const [lane] = lanesOf(events, [session()], T0, T0 + min(25));
  assert.equal(lane.blockedMs, min(20));
  assert.ok(lane.activeMs <= min(5), String(lane.activeMs));
  assert.equal(stuckOf([lane], min(5))[0].to - stuckOf([lane], min(5))[0].from, min(20));
});

test("창을 닫고 자리를 뜬 뒤의 알림은 며칠씩 막힌 것으로 세지 않는다", () => {
  const events = [ev(T0, "Notification"), ev(T0 + min(60 * 24 * 3), "SessionStart")];
  const [lane] = lanesOf(events, [session({ state: "ended" })], T0, T0 + min(60 * 24 * 3 + 5));
  assert.equal(lane.blockedMs, WAIT_CAP_MS);
  assert.ok(lane.spans.some((x) => x.state === "resting"));
});
