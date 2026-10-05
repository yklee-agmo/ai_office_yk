// Account switching with a fake `claude`: the default account answers with a usage-limit error,
// any other account succeeds. No real Claude usage, no git.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Accounts } from "./accounts.ts";
import { Floors } from "./floors.ts";
import { Runner } from "./runner.ts";
import { Sessions } from "./sessions.ts";
import { Store } from "./store.ts";

const FAKE = `
import fs from "node:fs";
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), dir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
if (!process.env.CLAUDE_CONFIG_DIR) {
  console.log(JSON.stringify({ type: "result", is_error: true, subtype: "error_during_execution", result: "Claude AI usage limit reached ∙ resets 3pm" }));
  process.exit(1);
}
console.log(JSON.stringify({ type: "result", is_error: false, subtype: "success", result: "ok" }));
`;

function cred(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { subscriptionType: "max", rateLimitTier: "x" } }));
}

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aio-runner-"));
  const home = path.join(base, "office");
  const def = path.join(base, "claude-default");
  const second = path.join(home, "accounts", "second");
  cred(def);
  cred(second);
  const project = path.join(base, "plain-folder"); // not a git repo -> no worktree
  fs.mkdirSync(project);
  const fake = path.join(base, "fake-claude.mjs");
  fs.writeFileSync(fake, FAKE);
  const log = path.join(base, "calls.jsonl");
  process.env.FAKE_LOG = log;
  const store = new Store(":memory:");
  const sessions = new Sessions();
  const floors = new Floors(store);
  const accounts = new Accounts(store, home, def);
  const runner = new Runner({ floors, sessions, store, accounts, home, claude: [process.execPath, fake] });
  return { base, project, second, log, sessions, floors, accounts, runner };
}

const calls = (log: string) =>
  fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

async function until(cond: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("auto mode: a usage limit resumes the same session on the next account", async () => {
  const t = setup();
  const { floor } = await t.floors.resolve(t.project);
  const m = await t.runner.launch({ floor: floor.key, prompt: "do something", mode: "auto" });
  assert.equal(m.account, "default");
  await until(() => calls(t.log).length >= 2);
  const [first, second] = calls(t.log);
  assert.equal(first.dir, null);
  assert.ok(first.args.includes("--session-id"));
  assert.equal(path.resolve(second.dir), path.resolve(t.second));
  assert.ok(second.args.includes("--resume") && second.args.includes(m.id));
  assert.equal(t.sessions.get(m.id)?.account, "second");
  assert.ok(t.accounts.limitedUntil("default"));
  assert.equal(new Date(t.accounts.limitedUntil("default")!).getHours(), 15); // "resets 3pm"
  await until(() => !t.runner.running(m.id));
  fs.rmSync(t.base, { recursive: true, force: true });
});

test("manual mode: the session rests in the lounge until an account is picked", async () => {
  const t = setup();
  t.accounts.setMode("manual");
  const { floor } = await t.floors.resolve(t.project);
  const m = await t.runner.launch({ floor: floor.key, prompt: "do something", mode: "auto" });
  await until(() => t.sessions.get(m.id)?.state === "resting");
  await until(() => !t.runner.running(m.id));
  assert.equal(calls(t.log).length, 1);
  assert.match(t.sessions.get(m.id)?.lastError ?? "", /다른 계정/);
  // the user picks the second account in the panel
  t.runner.switchAccount(m.id, "second");
  await until(() => calls(t.log).length === 2);
  assert.equal(path.resolve(calls(t.log)[1].dir), path.resolve(t.second));
  await until(() => !t.runner.running(m.id));
  assert.throws(() => t.runner.switchAccount(m.id, "default"), /한도/);
  fs.rmSync(t.base, { recursive: true, force: true });
});

test("launch refuses when every account is limited", async () => {
  const t = setup();
  t.accounts.markLimited("default");
  t.accounts.markLimited("second");
  const { floor } = await t.floors.resolve(t.project);
  await assert.rejects(t.runner.launch({ floor: floor.key, prompt: "x", mode: "auto" }), /쓸 수 있는 Claude 계정이 없어요/);
  fs.rmSync(t.base, { recursive: true, force: true });
});
