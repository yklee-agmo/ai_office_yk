// 퇴근하기 (clock out) with real git (bare "origin"), a fake `claude` and `gh`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { CheckoutItem, CheckoutResult, MemorySummary } from "../shared/types.ts";
import { Accounts } from "./accounts.ts";
import { Checkout } from "./checkout.ts";
import { Floors } from "./floors.ts";
import { Notion } from "./notion.ts";
import type { NotionConfig } from "./notion.ts";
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
// gh: no PRs, nothing else needed here
const FAKE_GH = `
const a = process.argv.slice(2);
if (a[0] === "pr" && a[1] === "list") console.log("[]");
else process.exit(1);
`;

// a Notion table whose only project matches no test folder
const CONFIG: NotionConfig = {
  pages: { owner: "owner0", weekly: "weekly0", daily: "daily0" },
  projects: [{ no: 1, name: "다른 과제", short: "다른", pageId: "p1", location: "", match: ["some_other_repo"] }],
};

async function until(cond: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aio-checkout-"));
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
  bin.gh = [process.execPath, path.join(base, "gh.mjs")];
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "t@example.com";
  const store = new Store(":memory:");
  const sessions = new Sessions();
  const floors = new Floors(store);
  const accounts = new Accounts(store, home, def);
  const runner = new Runner({ floors, sessions, store, accounts, home, claude: [process.execPath, path.join(base, "claude.mjs")] });
  const notion = new Notion({ store, floors, oneshot: { accounts, home }, config: CONFIG });
  const summarized: string[] = [];
  const memory = {
    summarize: async (id: string): Promise<MemorySummary | null> => (summarized.push(id), null),
    cancel: () => {},
  };
  const checkout = new Checkout({ runner, sessions, store, memory, notion });
  const { floor } = await floors.resolve(repo);
  return { base, origin, repo, floor, store, sessions, runner, notion, checkout, summarized };
}

type T = Awaited<ReturnType<typeof setup>>;

/** a web session whose turn finished without the Stop hook's commit (work left in the worktree) */
async function managed(t: T) {
  const m = await t.runner.launch({ floor: t.floor.key, prompt: "로그인 버그 고쳐줘", mode: "acceptEdits" });
  t.sessions.handle({ session_id: m.id, hook_event_name: "SessionStart", cwd: m.cwd } as never, Date.now());
  await until(() => !t.runner.running(m.id));
  return m;
}

const item = (r: CheckoutResult, key: CheckoutItem["key"]) => r.items.find((i) => i.key === key)!;

test("a dirty web session: the checklist fails on commit, fix=true commits, pushes and clocks out", async () => {
  const t = await setup();
  try {
    const m = await managed(t);
    const c = await t.checkout.check(m.id);
    assert.equal(c.clockedOut, false);
    assert.equal(item(c, "commit").ok, false);
    assert.equal(item(c, "commit").fixable, true);
    assert.match(item(c, "commit").detail, /feature\.txt/);
    assert.equal(t.sessions.get(m.id)?.state === "ended", false);

    const plain = await t.checkout.run(m.id); // no fix, no force: stays at work
    assert.equal(plain.clockedOut, false);

    const r = await t.checkout.run(m.id, { fix: true });
    assert.deepEqual(r.fixed, ["커밋", "push"]);
    assert.ok(r.items.every((i) => i.ok), JSON.stringify(r.items));
    assert.equal(r.clockedOut, true);
    assert.equal(r.note, undefined);
    assert.equal(g(m.cwd, "status", "--porcelain"), "");
    assert.equal(g(t.origin, "log", "-1", "--format=%s", m.branch!), "로그인 버그 고쳐줘");
    assert.equal(t.sessions.get(m.id)?.state, "ended");
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("a terminal session with unpushed commits is reported, never pushed", async () => {
  const t = await setup();
  try {
    const id = "term-1";
    t.sessions.handle({ session_id: id, hook_event_name: "UserPromptSubmit", cwd: t.repo } as never, Date.now());
    fs.writeFileSync(path.join(t.repo, "local.txt"), "mine\n");
    g(t.repo, "add", "-A");
    g(t.repo, "commit", "-q", "-m", "local work");
    t.checkout.ownCommit(id, g(t.repo, "rev-parse", "HEAD"));
    fs.writeFileSync(path.join(t.repo, "draft.txt"), "wip\n");
    t.checkout.touch(id, path.join(t.repo, "draft.txt"));

    const r = await t.checkout.run(id, { fix: true });
    assert.equal(r.clockedOut, false);
    assert.deepEqual(r.fixed, []);
    assert.equal(item(r, "commit").ok, false);
    assert.equal(item(r, "commit").fixable, false);
    assert.equal(item(r, "push").ok, false);
    assert.equal(item(r, "push").fixable, false);
    assert.match(item(r, "push").detail, /push 안 된 것 1개/);
    assert.equal(g(t.origin, "log", "-1", "--format=%s", "main"), "init", "nothing pushed");
    assert.ok(fs.existsSync(path.join(t.repo, "draft.txt")));
    assert.notEqual(t.sessions.get(id)?.state, "ended");

    const f = await t.checkout.run(id, { force: true });
    assert.equal(f.clockedOut, true);
    assert.match(f.note ?? "", /터미널/);
    assert.equal(t.sessions.get(id)?.state, "ended");
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("force=true clocks a web session out with its work left as is", async () => {
  const t = await setup();
  try {
    const m = await managed(t);
    const r = await t.checkout.run(m.id, { force: true });
    assert.equal(r.clockedOut, true);
    assert.equal(item(r, "commit").ok, false);
    assert.ok(fs.existsSync(path.join(m.cwd, "feature.txt")), "uncommitted work is kept");
    assert.equal(t.sessions.get(m.id)?.state, "ended");
    // a late SessionEnd hook of the stopped claude does not bring the farmer back to work
    t.sessions.handle({ session_id: m.id, hook_event_name: "SessionEnd", cwd: m.cwd } as never, Date.now());
    assert.equal(t.sessions.get(m.id)?.state, "ended");
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("to-dos of a finished web turn: read the answer, commit and push with one click each", async () => {
  const t = await setup();
  try {
    const m = await managed(t);
    // a transcript whose last answer becomes the preview
    const tr = path.join(t.base, "t.jsonl");
    fs.writeFileSync(tr, [
      { type: "user", message: { content: "로그인 버그 고쳐줘" } },
      { type: "assistant", message: { id: "a1", content: [{ type: "text", text: "고쳤어요.   세션 만료를\n다시 확인합니다." }] } },
    ].map((x) => JSON.stringify(x)).join("\n") + "\n");
    t.sessions.handle({ session_id: m.id, hook_event_name: "UserPromptSubmit", cwd: m.cwd, transcript_path: tr } as never, Date.now());
    assert.deepEqual(await t.checkout.todos(m.id), [], "nothing while it works");
    t.sessions.handle({ session_id: m.id, hook_event_name: "Stop", cwd: m.cwd } as never, Date.now());
    t.checkout.turnEnded(m.id);

    let todos = await t.checkout.todos(m.id);
    assert.deepEqual(todos.map((x) => x.key), ["reply", "commit"]);
    assert.equal(todos[0].detail, "고쳤어요. 세션 만료를 다시 확인합니다.");
    assert.equal(todos[1].action, "커밋하기");

    await t.checkout.refreshTodos(m.id);
    assert.equal(t.sessions.get(m.id)?.todos?.length, 2, "put on the session for the web UI");

    assert.equal((await t.checkout.doTodo(m.id, "reply")).message, "확인했어요");
    assert.equal((await t.checkout.doTodo(m.id, "commit")).message, "커밋했어요");
    todos = t.sessions.get(m.id)!.todos!;
    assert.deepEqual(todos.map((x) => x.key), ["push"]);
    assert.equal(todos[0].action, "push하기");
    assert.equal((await t.checkout.doTodo(m.id, "push")).message, "push했어요");
    assert.deepEqual(t.sessions.get(m.id)?.todos, []);
    assert.equal(g(t.origin, "log", "-1", "--format=%s", m.branch!), "로그인 버그 고쳐줘");

    // the next prompt: the answer counts as read
    t.checkout.turnEnded(m.id);
    t.checkout.turnStarted(m.id);
    assert.deepEqual(await t.checkout.todos(m.id), []);
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("to-dos of a terminal session ask the user to hand git to claude, the office never runs it", async () => {
  const t = await setup();
  try {
    const id = "term-2";
    t.sessions.handle({ session_id: id, hook_event_name: "UserPromptSubmit", cwd: t.repo } as never, Date.now());
    fs.writeFileSync(path.join(t.repo, "draft.txt"), "wip\n");
    t.checkout.touch(id, path.join(t.repo, "draft.txt"));
    t.sessions.handle({ session_id: id, hook_event_name: "Stop", cwd: t.repo } as never, Date.now());
    t.checkout.turnEnded(id);
    const todos = await t.checkout.todos(id);
    assert.deepEqual(todos.map((x) => x.key), ["reply", "commit"]);
    assert.equal(todos[0].detail, "답변이 끝났어요. 확인해 주세요.", "no transcript: plain text");
    assert.equal(todos[1].action, null);
    assert.match(todos[1].ask ?? "", /커밋/);
    await assert.rejects(t.checkout.doTodo(id, "commit"), /터미널 세션/);
    assert.match(g(t.repo, "status", "--porcelain"), /draft\.txt/, "left as is");
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("two terminal sessions in one folder: each one's commit / push badges count only its own work", async () => {
  const t = await setup();
  try {
    const now = Date.now();
    for (const id of ["a", "b"]) {
      t.sessions.handle({ session_id: id, hook_event_name: "UserPromptSubmit", cwd: t.repo } as never, now);
      t.sessions.handle({ session_id: id, hook_event_name: "Stop", cwd: t.repo } as never, now + 1);
    }
    // a edits one file and commits another; b edits a third; the office writes its memory
    fs.writeFileSync(path.join(t.repo, "a-wip.txt"), "a\n");
    t.checkout.touch("a", path.join(t.repo, "a-wip.txt"));
    fs.writeFileSync(path.join(t.repo, "a-done.txt"), "a\n");
    g(t.repo, "add", "a-done.txt");
    g(t.repo, "commit", "-q", "-m", "a's work");
    t.checkout.ownCommit("a", g(t.repo, "rev-parse", "HEAD"));
    fs.writeFileSync(path.join(t.repo, "b-wip.txt"), "b\n");
    t.checkout.touch("b", path.join(t.repo, "sub", "..", "b-wip.txt"));
    fs.mkdirSync(path.join(t.repo, ".office"));
    fs.writeFileSync(path.join(t.repo, ".office", "memory.md"), "# memory\n");

    const keys = async (id: string) => (await t.checkout.todos(id)).filter((x) => x.key !== "reply");
    const a = await keys("a");
    assert.deepEqual(a.map((x) => x.key), ["commit", "push"]);
    assert.match(a[0].detail, /파일 1개 \(a-wip\.txt\)/);
    assert.match(a[0].detail, /다른 세션·직접 바꾼 파일 1개는 빼고/);
    assert.match(a[1].detail, /push 안 된 것 1개/);
    const b = await keys("b");
    assert.deepEqual(b.map((x) => x.key), ["commit"], "b made no commit: no push badge");
    assert.match(b[0].detail, /b-wip\.txt/);

    // a session that changed nothing has no git badges at all
    t.sessions.handle({ session_id: "c", hook_event_name: "UserPromptSubmit", cwd: t.repo } as never, now);
    assert.deepEqual(await keys("c"), []);
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});

test("the Notion item does not apply to a floor without a Notion project", async () => {
  const t = await setup();
  try {
    const m = await managed(t);
    const n = item(await t.checkout.check(m.id), "notion");
    assert.equal(n.ok, true);
    assert.equal(n.na, true);
    assert.match(n.detail, /해당 없음/);
    assert.deepEqual(t.summarized, [], "no summary needed when nothing goes to Notion");

    // mapped floor: a pending entry of this session fails the check until it is sent
    t.notion.setMapping(t.floor.key, 1);
    t.notion.onSummary({ id: "sum-1", sessionId: m.id, floor: t.floor.key, project: "farm", name: "보리", from: 1, to: Date.now(),
      title: "로그인 수정", decisions: [], progress: ["버그 수정"], todo: [], notes: [], createdAt: Date.now() });
    const c = item(await t.checkout.check(m.id), "notion");
    assert.equal(c.ok, false);
    assert.equal(c.fixable, true);
    assert.deepEqual(t.summarized, [m.id], "the newest work is summarized first");
    t.notion.setMode("off");
    assert.equal(item(await t.checkout.check(m.id), "notion").na, true);
  } finally {
    fs.rmSync(t.base, { recursive: true, force: true });
  }
});
