import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  branchName, commitAll, createWorktree, gitInfo, projectKey, push, scanSecrets, slugify, unpushedCount,
} from "./gitops.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "gitops-test-"));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

let seq = 0;
const g = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();

function configure(dir: string) {
  g(dir, "config", "user.name", "Office Test");
  g(dir, "config", "user.email", "office@test.invalid");
  g(dir, "config", "commit.gpgsign", "false");
  g(dir, "config", "core.autocrlf", "false");
}

/** A bare "origin" plus a working repo with one commit on main, not pushed yet. */
function setup(): { origin: string; repo: string } {
  const base = path.join(tmp, `r${++seq}`);
  const origin = path.join(base, "origin.git");
  const repo = path.join(base, "repo");
  g(tmp, "init", "-q", "--bare", "-b", "main", origin);
  g(tmp, "init", "-q", "-b", "main", repo);
  configure(repo);
  g(repo, "remote", "add", "origin", origin);
  writeFileSync(path.join(repo, "README.md"), "hello\n");
  g(repo, "add", "-A");
  g(repo, "commit", "-q", "-m", "init");
  return { origin, repo };
}

function clone(origin: string, name: string): string {
  const dir = path.join(path.dirname(origin), name);
  g(tmp, "clone", "-q", origin, dir);
  configure(dir);
  return dir;
}

test("projectKey normalizes remotes and falls back to the root path", () => {
  const key = (remote: string | null, root = "/x") => projectKey({ root, remote, branch: "main" }, root);
  assert.equal(key("https://github.com/Owner/Repo.git"), "github.com/owner/repo");
  assert.equal(key("https://user:pw@github.com/owner/repo/"), "github.com/owner/repo");
  assert.equal(key("git@github.com:owner/repo.git"), "github.com/owner/repo");
  assert.equal(key("ssh://git@github.com:22/owner/repo.git"), "github.com/owner/repo");
  assert.equal(key(null, "C:\\Users\\lee\\proj"), "c:/Users/lee/proj");
  assert.equal(key(null, "/home/lee/proj"), "/home/lee/proj");
  assert.equal(projectKey(null, "D:\\work\\x\\"), "d:/work/x");
});

test("slugify keeps 2-4 english words and maps korean to task", () => {
  assert.equal(slugify("Please fix the login API bug now"), "fix-login-api-bug");
  assert.equal(slugify("Farm dashboard UI"), "farm-dashboard-ui");
  assert.equal(slugify("로그인 버그 고쳐줘"), "task");
  assert.equal(slugify("로그인 API 수정"), "api");
  assert.ok(slugify("internationalization localization refactoring everything").length <= 30);
});

test("branchName format, length and dedupe", () => {
  const d = new Date(2026, 9, 5);
  assert.equal(branchName(d, "login-api-fix", "bori", new Set()), "office/1005-login-api-fix-bori");
  const long = branchName(d, "a".repeat(80), "gogoma", new Set());
  assert.ok(long.length <= 50);
  assert.ok(long.endsWith("-gogoma"));
  const taken = new Set(["office/1005-login-api-fix-bori", "office/1005-login-api-fix-bori-2"]);
  assert.equal(branchName(d, "login-api-fix", "bori", taken), "office/1005-login-api-fix-bori-3");
  const longTaken = new Set([long]);
  const second = branchName(d, "a".repeat(80), "gogoma", longTaken);
  assert.ok(second.length <= 50 && second.endsWith("-gogoma-2"));
});

test("gitInfo and createWorktree", async () => {
  const { repo, origin } = setup();
  assert.equal(await gitInfo(tmp), null);
  const info = await gitInfo(repo);
  assert.ok(info);
  assert.equal(info.branch, "main");
  assert.equal(info.remote, origin);
  const dir = await createWorktree(repo, "office/1005-test-bori", path.join(tmp, "wt"));
  assert.equal(path.basename(dir), "repo--office-1005-test-bori");
  assert.ok(existsSync(path.join(dir, "README.md")));
  assert.equal(g(dir, "branch", "--show-current"), "office/1005-test-bori");
  await assert.rejects(createWorktree(repo, "office/1005-test-bori", path.join(tmp, "wt")));
});

test("commitAll commits, skips when clean, blocks secrets", async () => {
  const { repo } = setup();
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  const r = await commitAll(repo, "checkpoint");
  assert.equal(r.committed, true);
  assert.equal(r.sha, g(repo, "rev-parse", "HEAD"));

  assert.deepEqual(await commitAll(repo, "nothing"), { committed: false });

  const token = "ghp_" + "A1b2C3d4E5".repeat(4).slice(0, 36);
  writeFileSync(path.join(repo, "conf.ts"), `const x = 1;\nconst t = "${token}";\n`);
  writeFileSync(path.join(repo, ".env"), "X=1\n");
  writeFileSync(path.join(repo, ".env.example"), "X=\n");
  const b = await commitAll(repo, "leak");
  assert.equal(b.committed, false);
  assert.ok(b.blocked);
  assert.ok(b.blocked.includes(".env: env file"));
  assert.ok(b.blocked.includes("conf.ts:2: GitHub token"));
  assert.ok(!b.blocked.some((f) => f.includes(".env.example")));
  assert.ok(!b.blocked.join("\n").includes(token));
  assert.equal(g(repo, "diff", "--cached", "--name-only"), "");
  assert.equal(g(repo, "rev-parse", "HEAD"), r.sha);
});

test("scanSecrets reports patterns with line numbers and no values", async () => {
  const { repo } = setup();
  const lines = [
    "ok line",
    "-----BEGIN RSA PRIVATE KEY-----",
    "aws = AKIAABCDEFGHIJKLMNOP",
    "k = sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    "o = sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
    "s = xoxb-1234567890-abcdef",
    'password: "hunter2hunter2hunter2"',
  ];
  writeFileSync(path.join(repo, "s.txt"), lines.join("\n") + "\n");
  g(repo, "add", "-A");
  assert.deepEqual(await scanSecrets(repo), [
    "s.txt:2: private key",
    "s.txt:3: AWS access key id",
    "s.txt:4: Anthropic API key",
    "s.txt:5: OpenAI-style API key",
    "s.txt:6: Slack token",
    "s.txt:7: hard-coded secret",
  ]);
});

test("push without and with upstream, unpushedCount follows", async () => {
  const { repo, origin } = setup();
  assert.equal(await unpushedCount(repo), 1);
  assert.deepEqual(await push(repo, "main"), { ok: true });
  assert.equal(await unpushedCount(repo), 0);
  assert.equal(g(origin, "rev-parse", "main"), g(repo, "rev-parse", "HEAD"));

  writeFileSync(path.join(repo, "b.txt"), "two\n");
  await commitAll(repo, "second");
  assert.equal(await unpushedCount(repo), 1);
  assert.deepEqual(await push(repo, "main"), { ok: true });
  assert.equal(await unpushedCount(repo), 0);
  assert.equal(g(origin, "rev-parse", "main"), g(repo, "rev-parse", "HEAD"));
  assert.equal(await unpushedCount(tmp), 0);
});

test("push rebases onto remote work and reports conflicts without leaving a rebase", async () => {
  const { repo, origin } = setup();
  await push(repo, "main");
  const other = clone(origin, "other");

  // non-conflicting: other pushes first, repo rebases on top
  writeFileSync(path.join(other, "o.txt"), "o\n");
  await commitAll(other, "other work");
  assert.deepEqual(await push(other, "main"), { ok: true });
  writeFileSync(path.join(repo, "r.txt"), "r\n");
  await commitAll(repo, "repo work");
  assert.deepEqual(await push(repo, "main"), { ok: true });
  assert.ok(existsSync(path.join(repo, "o.txt")));

  // conflicting edit on the same line
  await push(other, "main");
  writeFileSync(path.join(other, "README.md"), "from other\n");
  await commitAll(other, "other readme");
  assert.deepEqual(await push(other, "main"), { ok: true });
  writeFileSync(path.join(repo, "README.md"), "from repo\n");
  const mine = (await commitAll(repo, "repo readme")).sha;
  const r = await push(repo, "main");
  assert.equal(r.ok, false);
  assert.equal(r.conflict, true);
  assert.ok(r.error);
  assert.equal(g(repo, "status", "--porcelain"), "");
  assert.equal(g(repo, "rev-parse", "HEAD"), mine);
  assert.ok(!existsSync(path.join(repo, ".git", "rebase-merge")));
  assert.ok(!existsSync(path.join(repo, ".git", "rebase-apply")));
});
