// node --test server/memory-hook.test.mjs
// Temp directories only; the hook is spawned with stdin JSON like Claude Code does.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMemoryFile, findProject, render, truncate, MAX_CHARS } from "./memory-hook.mjs";

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "memory-hook.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-memhook-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

let n = 0;
function repo(memory, gitAsFile) {
  const root = path.join(TMP, `repo${n++}`);
  fs.mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  if (gitAsFile) fs.writeFileSync(path.join(root, ".git"), gitAsFile);
  else fs.mkdirSync(path.join(root, ".git"));
  if (memory !== undefined) {
    fs.mkdirSync(path.join(root, ".office"));
    fs.writeFileSync(path.join(root, ".office", "memory.md"), memory);
  }
  return root;
}

function runHook(stdin, env = {}) {
  const e = { ...process.env, ...env };
  if (!("AI_OFFICE_INTERNAL" in env)) delete e.AI_OFFICE_INTERNAL;
  return spawnSync(process.execPath, [HOOK], { input: stdin, env: e, encoding: "utf8", timeout: 10000 });
}

test("nested cwd finds the repo root (.git dir) and its memory", () => {
  const root = repo("# 기억\n- 결정: A\n");
  const file = path.join(root, ".office", "memory.md");
  assert.equal(findMemoryFile(path.join(root, "src", "deep")), file);
  assert.equal(findMemoryFile(root), file);
  assert.deepEqual(findProject(path.join(root, "src")), { root, file });
});

test("repo without memory: project found, no memory file, no output", () => {
  const root = repo();
  assert.equal(findProject(path.join(root, "src")).root, root);
  assert.equal(findMemoryFile(path.join(root, "src")), null);
  assert.equal(render(path.join(root, "src")), "");
});

test(".office/memory.md marks a root even without .git", () => {
  const root = path.join(TMP, "plain");
  fs.mkdirSync(path.join(root, ".office"), { recursive: true });
  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  fs.writeFileSync(path.join(root, ".office", "memory.md"), "x\n");
  assert.equal(findMemoryFile(path.join(root, "a", "b")), path.join(root, ".office", "memory.md"));
});

test("git worktree (.git file) uses the main checkout's memory", () => {
  const main = repo("# main memory\n");
  fs.mkdirSync(path.join(main, ".git", "worktrees", "wt1"), { recursive: true });
  const wt = repo(undefined, `gitdir: ${path.join(main, ".git", "worktrees", "wt1").replaceAll("\\", "/")}\n`);
  assert.equal(findMemoryFile(path.join(wt, "src", "deep")), path.join(main, ".office", "memory.md"));
  // relative gitdir works too
  const rel = path.relative(TMP, main);
  const wt2 = repo(undefined, `gitdir: ../${rel}/.git/worktrees/wt1\n`);
  assert.equal(findMemoryFile(wt2), path.join(main, ".office", "memory.md"));
  // a worktree with its own memory prefers it
  const wt3 = repo("# own\n", `gitdir: ${path.join(main, ".git", "worktrees", "wt1")}\n`);
  assert.equal(findMemoryFile(wt3), path.join(wt3, ".office", "memory.md"));
  // .git file that is not a worktree pointer (e.g. submodule) -> its own root
  const sub = repo(undefined, `gitdir: ${path.join(main, ".git", "modules", "x")}\n`);
  assert.equal(findProject(sub).root, sub);
  assert.equal(findMemoryFile(sub), null);
});

test("no repo -> nothing", () => {
  const dir = path.join(TMP, "norepo", "x");
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(findMemoryFile(dir), null);
  assert.equal(render(dir), "");
  const r = runHook(JSON.stringify({ cwd: dir, source: "startup" }));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("truncate cuts at a line boundary and points at the full file", () => {
  const line = "가".repeat(99) + "\n";
  const text = line.repeat(200); // 20000 chars
  const out = truncate(text, "C:\\p\\.office\\memory.md");
  const lines = out.split("\n");
  assert.equal(lines.at(-1), "…(생략됨 — 전체: C:/p/.office/memory.md)");
  const body = lines.slice(0, -1);
  assert.ok(body.join("\n").length <= MAX_CHARS);
  assert.ok(body.every((l) => l === "가".repeat(99)));
  assert.equal(body.length, Math.floor(MAX_CHARS / 100));
  assert.equal(truncate("short\n", "f"), "short\n");
});

test("hook prints header, CLI hint and memory", () => {
  const root = repo("# 기억\n- 결정: SQLite 사용\r\n");
  const r = runHook(JSON.stringify({ cwd: path.join(root, "src"), source: "startup", hook_event_name: "SessionStart" }));
  assert.equal(r.status, 0);
  const lines = r.stdout.split("\n");
  assert.equal(lines[0], "# 프로젝트 기억 (AI Office: .office/memory.md)");
  assert.match(lines[1], /^더 오래된 기억 검색: node ".*\/scripts\/memory\.mjs" search "<키워드>"$/);
  assert.ok(r.stdout.includes("# 기억\n- 결정: SQLite 사용"));
  assert.ok(!r.stdout.includes("\r"));
});

test("hook output is truncated for a large memory file", () => {
  const root = repo("줄\n".repeat(10000));
  const r = runHook(JSON.stringify({ cwd: root }));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /…\(생략됨 — 전체: .*memory\.md\)\n$/);
  assert.ok(r.stdout.length < MAX_CHARS + 500);
});

test("AI_OFFICE_INTERNAL suppresses output", () => {
  const root = repo("# secret summary\n");
  const r = runHook(JSON.stringify({ cwd: root }), { AI_OFFICE_INTERNAL: "1" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("invalid or empty stdin -> no output, exit 0", () => {
  for (const input of ["not json", "", "{\"cwd\":"]) {
    const r = runHook(input);
    assert.equal(r.status, 0, input);
    assert.equal(r.stdout, "", input);
    assert.equal(r.stderr, "", input);
  }
});
