// PR / merge / clean-up of a web session with real git (bare "origin") and a fake `gh` and `claude`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Accounts } from "./accounts.ts";
import { Floors } from "./floors.ts";
import { bin } from "./pr.ts";
import { Runner } from "./runner.ts";
import { Sessions } from "./sessions.ts";
import { Store } from "./store.ts";

const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// claude: writes a file in its working folder (the session worktree)
const FAKE_CLAUDE = `
import fs from "node:fs";
fs.writeFileSync("feature.txt", "hello");
console.log(JSON.stringify({ type: "result", is_error: false, subtype: "success", result: "ok" }));
`;
// gh: keeps one PR in a JSON file; merge really merges into origin/main so the branch can be deleted
const FAKE_GH = `
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const state = process.env.FAKE_GH_STATE;
const a = process.argv.slice(2);
const pr = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : null;
const save = (p) => fs.writeFileSync(state, JSON.stringify(p));
fs.appendFileSync(state + ".log", JSON.stringify(a) + String.fromCharCode(10));
if (a[0] === "repo" && a.includes("defaultBranchRef")) console.log("main");
else if (a[0] === "repo") console.log(JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false }));
else if (a[0] === "pr" && a[1] === "list") console.log(JSON.stringify(pr ? [pr] : []));
else if (a[0] === "pr" && a[1] === "create") {
  const v = (k) => a[a.indexOf(k) + 1];
  save({ number: 7, url: "https://github.com/x/y/pull/7", state: "OPEN", title: v("--title"), body: v("--body"), mergeable: "MERGEABLE", isDraft: false, baseRefName: v("--base"), headRefName: v("--head") });
  console.log("https://github.com/x/y/pull/7");
} else if (a[0] === "pr" && a[1] === "merge") {
  execFileSync("git", ["push", "-q", "origin", pr.headRefName + ":main"], { cwd: process.cwd() });
  save({ ...pr, state: "MERGED", method: a[3] });
} else process.exit(1);
`;

async function until(cond: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aio-pr-"));
  const origin = path.join(base, "origin.git");
  const repo = path.join(base, "farm");
  g(base, "init", "-q", "--bare", "-b", "main", origin);
  g(base, "init", "-q", "-b", "main", repo);
  g(repo, "config", "user.email", "t@example.com");
  g(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "README.md"), "farm\n");
  g(repo, "add", "-A");
  g(repo, "commit", "-q", "-m", "init");
  g(repo, "remote", "add", "origin", origin);
  g(repo, "push", "-q", "-u", "origin", "main");
  const home = path.join(base, "office");
  const def = path.join(base, "claude-default");
  fs.mkdirSync(def, { recursive: true });
  fs.writeFileSync(path.join(def, ".credentials.json"), JSON.stringify({ claudeAiOauth: { subscriptionType: "max", rateLimitTier: "x" } }));
  fs.writeFileSync(path.join(base, "claude.mjs"), FAKE_CLAUDE);
  fs.writeFileSync(path.join(base, "gh.mjs"), FAKE_GH);
  process.env.FAKE_GH_STATE = path.join(base, "pr.json");
  bin.gh = [process.execPath, path.join(base, "gh.mjs")];
  // worktree commits need an identity too
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "t@example.com";
  const store = new Store(":memory:");
  const sessions = new Sessions();
  const floors = new Floors(store);
  const accounts = new Accounts(store, home, def);
  const runner = new Runner({ floors, sessions, store, accounts, home, claude: [process.execPath, path.join(base, "claude.mjs")] });
  const { floor } = await floors.resolve(repo);
  const m = await runner.launch({ floor: floor.key, prompt: "로그인 버그 고쳐줘", mode: "acceptEdits" });
  sessions.handle({ session_id: m.id, hook_event_name: "SessionStart", cwd: m.cwd } as never, Date.now());
  await until(() => !runner.running(m.id));
  await runner.afterTurn(m.id); // the Stop hook: checkpoint commit
  return { base, origin, repo, m, runner, sessions, ghLog: () => fs.readFileSync(`${process.env.FAKE_GH_STATE}.log`, "utf8") };
}

test("PR → merge → the worktree and both branches are cleaned up", async () => {
  const t = await setup();
  try {
    assert.ok(t.m.branch?.startsWith("office/"));
    const pr = await t.runner.openPr(t.m.id);
    assert.equal(pr.number, 7);
    assert.equal(pr.title, "로그인 버그 고쳐줘");
    const created = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE!, "utf8"));
    assert.equal(created.baseRefName, "main");
    assert.match(created.body, /### 커밋\n- [0-9a-f]+ 로그인 버그 고쳐줘/);
    assert.equal(g(t.origin, "branch", "--list", t.m.branch!).replace("*", "").trim(), t.m.branch); // pushed first
    assert.equal(t.sessions.get(t.m.id)?.pr?.state, "open");

    const r = await t.runner.merge(t.m.id);
    assert.equal(r.method, "squash");
    assert.equal(r.pr.state, "merged");
    assert.ok(!fs.existsSync(t.m.cwd), "worktree removed");
    assert.equal(g(t.repo, "branch", "--list", t.m.branch!), "", "local branch removed");
    assert.equal(g(t.origin, "branch", "--list", t.m.branch!), "", "remote branch removed");
    assert.equal(t.sessions.get(t.m.id)?.cleaned, true);
    await assert.rejects(t.runner.send(t.m.id, "더 해줘"), /정리한 세션/);
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("clean-up refuses to lose work", async () => {
  const t = await setup();
  try {
    await assert.rejects(t.runner.cleanup(t.m.id), /push 안 된 커밋/); // committed, not pushed
    await t.runner.pushNow(t.m.id);
    fs.writeFileSync(path.join(t.m.cwd, "draft.txt"), "wip\n");
    await assert.rejects(t.runner.cleanup(t.m.id), /커밋 안 된 변경이 1개/);
    fs.rmSync(path.join(t.m.cwd, "draft.txt"));
    const r = await t.runner.cleanup(t.m.id); // no PR, everything pushed: worktree goes, remote branch stays
    assert.ok(r.notes.includes("작업 폴더 삭제"));
    assert.ok(!fs.existsSync(t.m.cwd));
    assert.equal(g(t.origin, "branch", "--list", t.m.branch!).replace("*", "").trim(), t.m.branch);
    await assert.rejects(t.runner.openPr(t.m.id), /이미 정리한 세션/);
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});
