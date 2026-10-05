// Commit / push from the panel, with real git (bare "origin") and no Claude.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Accounts } from "./accounts.ts";
import { Floors } from "./floors.ts";
import { changedFiles, commitFiles, pushCurrent } from "./gitops.ts";
import { Runner } from "./runner.ts";
import { SessionGit } from "./sessiongit.ts";
import { Sessions } from "./sessions.ts";
import { Store } from "./store.ts";

const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aio-sgit-"));
  const origin = path.join(base, "origin.git");
  const work = path.join(base, "farm");
  g(base, "init", "-q", "--bare", "-b", "main", origin);
  g(base, "init", "-q", "-b", "main", work);
  g(work, "config", "user.email", "t@example.com");
  g(work, "config", "user.name", "t");
  fs.writeFileSync(path.join(work, "a.txt"), "a");
  fs.writeFileSync(path.join(work, "b.txt"), "b");
  g(work, "add", "-A");
  g(work, "commit", "-q", "-m", "init");
  g(work, "remote", "add", "origin", origin);
  g(work, "push", "-q", "-u", "origin", "main");
  return { base, origin, work, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test("changed files: modified, new, deleted", async () => {
  const r = repo();
  try {
    fs.writeFileSync(path.join(r.work, "a.txt"), "a2");
    fs.writeFileSync(path.join(r.work, "새 파일.txt"), "n");
    fs.rmSync(path.join(r.work, "b.txt"));
    const files = await changedFiles(r.work);
    const kind = Object.fromEntries(files.map((f) => [f.path, f.kind]));
    assert.deepEqual(kind, { "a.txt": "수정", "b.txt": "삭제", "새 파일.txt": "새 파일" });
  } finally {
    r.done();
  }
});

test("only the ticked files are committed; what the user staged stays staged", async () => {
  const r = repo();
  try {
    fs.writeFileSync(path.join(r.work, "a.txt"), "mine");
    fs.writeFileSync(path.join(r.work, "b.txt"), "someone else's");
    g(r.work, "add", "b.txt"); // staged by hand, not ticked
    fs.writeFileSync(path.join(r.work, "c.txt"), "new");
    const res = await commitFiles(r.work, ["a.txt", "c.txt"], "보리: a와 c 저장");
    assert.equal(res.committed, true);
    assert.deepEqual(g(r.work, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["a.txt", "c.txt"]);
    assert.equal(g(r.work, "log", "-1", "--format=%s"), "보리: a와 c 저장");
    assert.equal(g(r.work, "diff", "--cached", "--name-only"), "b.txt");
  } finally {
    r.done();
  }
});

test("a secret in a ticked file: nothing is committed and the staging is put back", async () => {
  const r = repo();
  try {
    fs.writeFileSync(path.join(r.work, "a.txt"), `token = "${"ghp_" + "x".repeat(36)}"`);
    const head = g(r.work, "rev-parse", "HEAD");
    const res = await commitFiles(r.work, ["a.txt"], "oops");
    assert.equal(res.committed, false);
    assert.match(res.blocked?.join(" ") ?? "", /a\.txt:1: GitHub token/);
    assert.equal(g(r.work, "rev-parse", "HEAD"), head);
    assert.equal(g(r.work, "diff", "--cached", "--name-only"), "");
  } finally {
    r.done();
  }
});

test("push of the user's branch never rebases: when the remote is ahead it asks for a pull", async () => {
  const r = repo();
  try {
    fs.writeFileSync(path.join(r.work, "a.txt"), "local");
    await commitFiles(r.work, ["a.txt"], "local work");
    assert.deepEqual(await pushCurrent(r.work), { ok: true });
    assert.equal(g(r.origin, "log", "-1", "--format=%s", "main"), "local work");

    // someone else pushes first
    const other = path.join(r.base, "other");
    g(r.base, "clone", "-q", r.origin, other);
    g(other, "-c", "user.email=o@example.com", "-c", "user.name=o", "commit", "-q", "--allow-empty", "-m", "theirs");
    g(other, "push", "-q");
    fs.writeFileSync(path.join(r.work, "b.txt"), "mine again");
    await commitFiles(r.work, ["b.txt"], "mine");
    fs.writeFileSync(path.join(r.work, "draft.txt"), "uncommitted");
    const res = await pushCurrent(r.work);
    assert.equal(res.ok, false);
    assert.equal(res.behind, true);
    assert.match(res.error ?? "", /git pull/);
    assert.equal(fs.readFileSync(path.join(r.work, "draft.txt"), "utf8"), "uncommitted"); // working copy untouched
  } finally {
    r.done();
  }
});

test("the commit card works on a terminal session's own folder", async () => {
  const r = repo();
  try {
    const home = path.join(r.base, "office");
    const def = path.join(r.base, "claude-default");
    fs.mkdirSync(def, { recursive: true });
    fs.writeFileSync(path.join(def, ".credentials.json"), JSON.stringify({ claudeAiOauth: { subscriptionType: "max" } }));
    const store = new Store(":memory:");
    const sessions = new Sessions();
    const runner = new Runner({ floors: new Floors(store), sessions, store, accounts: new Accounts(store, home, def), home });
    const now = Date.now();
    sessions.handle({ session_id: "t1", hook_event_name: "SessionStart", cwd: r.work } as never, now);
    sessions.handle({ session_id: "t1", hook_event_name: "UserPromptSubmit", cwd: r.work } as never, now + 1);
    sessions.handle({ session_id: "t1", hook_event_name: "Stop", cwd: r.work } as never, now + 2);

    const sg = new SessionGit({ sessions, runner, store });
    fs.writeFileSync(path.join(r.work, "a.txt"), "from the web");
    const v = await sg.changes("t1");
    assert.equal(v.branch, "main");
    assert.match(v.message, /AI-Office-Session: .* \(t1\)/);
    const c = await sg.commit("t1", ["a.txt"], "웹에서 커밋");
    assert.equal(c.unpushed, 1);
    assert.equal((await sg.push("t1")).unpushed, 0);
    assert.equal(g(r.origin, "log", "-1", "--format=%s", "main"), "웹에서 커밋");
  } finally {
    r.done();
  }
});

test("모두 저장: one row per folder, preview first, then commit + push; busy folders are left alone", async () => {
  const r = repo();
  const r2 = repo();
  try {
    const home = path.join(r.base, "home");
    const def = path.join(r.base, "claude-default");
    fs.mkdirSync(def, { recursive: true });
    const store = new Store(":memory:");
    const sessions = new Sessions();
    const runner = new Runner({ floors: new Floors(store), sessions, store, accounts: new Accounts(store, home, def), home });
    const now = Date.now();
    // two farmers in one checkout, one busy farmer in another
    for (const id of ["t1", "t2"]) {
      sessions.handle({ session_id: id, hook_event_name: "UserPromptSubmit", cwd: r.work } as never, now);
      sessions.handle({ session_id: id, hook_event_name: "Stop", cwd: r.work } as never, now + 1);
    }
    sessions.handle({ session_id: "t3", hook_event_name: "UserPromptSubmit", cwd: r2.work } as never, now);
    fs.writeFileSync(path.join(r.work, "a.txt"), "changed");
    fs.writeFileSync(path.join(r2.work, "a.txt"), "half done");
    const sg = new SessionGit({ sessions, runner, store });

    const plan = await sg.saveAll(true);
    assert.equal(plan.rows.length, 2);
    const mine = plan.rows.find((x) => x.cwd === r.work)!;
    assert.deepEqual(mine.names.length, 2);
    assert.equal(mine.files, 1);
    assert.equal(mine.unpushed, 1);
    assert.match(plan.rows.find((x) => x.cwd === r2.work)!.skipped ?? "", /작업 중/);
    assert.equal(g(r.work, "status", "--porcelain"), "M a.txt"); // a preview changes nothing

    const done = await sg.saveAll(false);
    const row = done.rows.find((x) => x.cwd === r.work)!;
    assert.ok(row.sha);
    assert.equal(row.pushed, true);
    assert.equal(row.unpushed, 0);
    assert.equal(g(r.work, "status", "--porcelain"), "");
    assert.equal(g(r.origin, "log", "-1", "--format=%s", "main").startsWith("작업 저장:"), true);
    assert.equal(g(r2.work, "status", "--porcelain"), "M a.txt");
  } finally {
    r.done();
    r2.done();
  }
});
