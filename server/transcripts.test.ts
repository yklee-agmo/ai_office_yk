import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { readTranscript, readTurns, SearchIndex, sessionTitle, toDigest, type TranscriptMessage } from "./transcripts.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-transcripts-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const iso = (sec: number) => new Date(Date.UTC(2026, 9, 5, 10, 0, sec)).toISOString();

const userText = (text: string, sec: number) =>
  ({ type: "user", isSidechain: false, timestamp: iso(sec), message: { role: "user", content: [{ type: "text", text }] } });
const userString = (content: string, sec: number, extra: Record<string, unknown> = {}) =>
  ({ type: "user", timestamp: iso(sec), message: { role: "user", content }, ...extra });
const toolResult = (sec: number) => ({
  type: "user", timestamp: iso(sec), toolUseResult: { stdout: "ok" },
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "SECRET OUTPUT", is_error: false }] },
});
const assistant = (id: string, sec: number, ...content: unknown[]) =>
  ({ type: "assistant", timestamp: iso(sec), message: { id, role: "assistant", type: "message", content } });

function writeLines(lines: unknown[], partial?: string): string {
  const file = path.join(dir, `t${n++}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join("") + (partial ?? ""));
  return file;
}

const sample = () => [
  { type: "queue-operation", operation: "enqueue", timestamp: iso(0), sessionId: "s1" },
  { type: "summary", summary: "old summary", leafUuid: "x" },
  { type: "attachment", timestamp: iso(0), attachment: { type: "hook_success", content: "hook text" } },
  userString("<system-reminder>caveat</system-reminder>meta", 0, { isMeta: true }),
  userText("로그인 API 버그 수정해줘", 1),
  assistant("msg_1", 2, { type: "thinking", thinking: "private thought", signature: "sig" }),
  assistant("msg_1", 3, { type: "text", text: "확인해볼게요." }),
  assistant("msg_1", 4, { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "a.ts" } }),
  toolResult(5),
  assistant("msg_2", 6, { type: "tool_use", id: "toolu_2", name: "Edit", input: {} }),
  { type: "system", subtype: "stop_hook_summary", timestamp: iso(7) },
  { type: "file-history-snapshot", messageId: "m", snapshot: {} },
  userString("then fix the logout redirect", 8),
  assistant("msg_3", 9, { type: "text", text: "Done, logout redirect fixed." }),
];

test("readTranscript keeps user/assistant text, records tools, skips meta/tool results/thinking", () => {
  const file = writeLines(sample());
  const r = readTranscript(file);
  assert.deepEqual(r.messages.map((m) => [m.role, m.text, m.tools]), [
    ["user", "로그인 API 버그 수정해줘", []],
    ["assistant", "확인해볼게요.", ["Read"]],
    ["assistant", "", ["Edit"]],
    ["user", "then fix the logout redirect", []],
    ["assistant", "Done, logout redirect fixed.", []],
  ]);
  assert.equal(r.messages[0].ts, Date.parse(iso(1)));
  assert.equal(r.offset, fs.statSync(file).size);
  const all = JSON.stringify(r.messages);
  assert.ok(!all.includes("SECRET") && !all.includes("private thought") && !all.includes("hook text"));
});

test("readTranscript does not consume a partial last line and resumes from offset", () => {
  const lines = sample();
  const partial = JSON.stringify(userText("나중에 완성될 줄", 20));
  const file = writeLines(lines, partial.slice(0, 25));
  const first = readTranscript(file);
  assert.equal(first.messages.length, 5);
  assert.equal(first.offset, fs.statSync(file).size - 25);
  assert.deepEqual(readTranscript(file, first.offset), { messages: [], offset: first.offset });

  fs.appendFileSync(file, partial.slice(25) + "\n" + JSON.stringify(assistant("msg_9", 21, { type: "text", text: "끝" })) + "\n");
  const second = readTranscript(file, first.offset);
  assert.deepEqual(second.messages.map((m) => m.text), ["나중에 완성될 줄", "끝"]);
  assert.equal(second.offset, fs.statSync(file).size);
});

test("toDigest formats roles/tools, trims per message and keeps the newest", () => {
  const msgs: TranscriptMessage[] = [
    { role: "user", text: "first " + "a".repeat(100), ts: 1, tools: [] },
    { role: "assistant", text: "working", ts: 2, tools: ["Edit", "Bash", "Edit"] },
    { role: "user", text: "last", ts: 3, tools: [] },
  ];
  assert.equal(toDigest(msgs, 10_000, 20),
    `[user] first ${"a".repeat(13)}…\n[assistant] working (tools: Edit, Bash)\n[user] last`);
  const cut = toDigest(msgs, 60, 20);
  assert.equal(cut, "[assistant] working (tools: Edit, Bash)\n[user] last");
  assert.ok(cut.length <= 60);
});

test("SearchIndex: Korean/English queries, floor filter, summaries, incremental indexing", () => {
  const idx = new SearchIndex(new DatabaseSync(":memory:"));
  const fileA = writeLines(sample());
  assert.equal(idx.indexSession("s1", "farm-app", "보리", fileA), 5);
  const fileB = writeLines([userText("로그인 화면 버그 디자인", 30), userText("deploy the logout page", 31)]);
  assert.equal(idx.indexSession("s2", "web", "콩", fileB), 2);

  const ko = idx.search("로그인 버그");
  assert.equal(ko.length, 2);
  assert.ok(ko.some((h) => h.sessionId === "s1" && h.snippet.includes("«로그인»") && h.role === "user"));
  assert.deepEqual(idx.search("로그인 버그", { floor: "farm-app" }).map((h) => h.sessionId), ["s1"]);
  assert.equal(idx.search("로그인 결제").length, 0);

  const en = idx.search("Logout redirect");
  assert.equal(en.length, 2);
  assert.ok(en.every((h) => h.sessionId === "s1" && h.kind === "message"));
  assert.equal(idx.search("버그", { limit: 1 }).length, 1);
  assert.deepEqual(idx.search("  a \" ( "), []);
  assert.deepEqual(idx.search(""), []);

  idx.indexSummary("sum1", "s1", "farm-app", "보리", 100, "결정: 세션 토큰은 쿠키에 저장");
  const sum = idx.search("토큰 쿠키");
  assert.equal(sum.length, 1);
  assert.equal(sum[0].kind, "summary");
  idx.indexSummary("sum1", "s1", "farm-app", "보리", 101, "결정: 세션 토큰은 헤더에 저장");
  assert.equal(idx.search("토큰 쿠키").length, 0);
  assert.equal(idx.search("세션 토큰").length, 1);

  assert.equal(idx.indexSession("s1", "farm-app", "보리", fileA), 0);
  fs.appendFileSync(fileA, JSON.stringify(userText("결제 모듈 추가", 40)) + "\n");
  assert.equal(idx.indexSession("s1", "farm-app", "보리", fileA), 1);
  assert.equal(idx.search("로그인 API").length, 1);
  assert.equal(idx.search("결제 모듈").length, 1);
  assert.ok(idx.search("Edit").some((h) => h.role === "assistant"));
});

test("sessionTitle: the /rename title wins over the automatic one, the newest of each counts", () => {
  const ai = (aiTitle: string) => ({ type: "ai-title", aiTitle, sessionId: "s1" });
  const custom = (customTitle: string) => ({ type: "custom-title", customTitle, sessionId: "s1" });
  assert.equal(sessionTitle(writeLines(sample())), null, "no title yet");
  assert.equal(sessionTitle(writeLines([...sample(), ai("로그인 버그"), ai("로그인·로그아웃 버그")])), "로그인·로그아웃 버그");
  assert.equal(sessionTitle(writeLines([custom("보리 작업"), ...sample(), ai("자동 제목")])), "보리 작업");
  assert.equal(sessionTitle(writeLines([ai("자동 제목")], '{"type":"custom-title","customTi')), "자동 제목", "half-written line");
  assert.equal(sessionTitle(path.join(dir, "missing.jsonl")), null);
  assert.equal(sessionTitle(null), null);
});

test("readTurns pairs each question with every answer text up to the next one, newest first", () => {
  const file = writeLines([
    userText("로그인 버그 고쳐줘", 0),
    assistant("m1", 1, { type: "text", text: "원인을 찾아볼게요." }),
    assistant("m1", 2, { type: "tool_use", name: "Read", input: {} }),
    toolResult(3),
    assistant("m2", 4, { type: "text", text: "고쳤어요." }, { type: "tool_use", name: "Edit", input: {} }),
    userString("<system-reminder>x</system-reminder>테스트도 돌려줘", 5),
    assistant("m3", 6, { type: "text", text: "모두 통과했어요." }),
  ]);
  const t = readTurns(file);
  assert.equal(t.length, 2);
  assert.equal(t[0].q, "테스트도 돌려줘");
  assert.equal(t[0].a, "모두 통과했어요.");
  assert.equal(t[1].q, "로그인 버그 고쳐줘");
  assert.equal(t[1].a, "고쳤어요.");
  assert.deepEqual(t[1].steps, ["원인을 찾아볼게요."]);
  assert.deepEqual(t[1].tools, ["Read", "Edit"]);
  assert.doesNotMatch(JSON.stringify(t), /SECRET OUTPUT/);
  assert.deepEqual(readTurns(null), []);
});
