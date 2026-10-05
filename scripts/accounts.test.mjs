// node --test scripts/accounts.test.mjs
// Uses temp dirs for AI_OFFICE_HOME / AI_OFFICE_DEFAULT_CONFIG and AI_OFFICE_SKIP_HOOKS=1,
// so the real ~/.claude and ~/.ai-office are never touched.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-accounts-"));
const HOME = path.join(tmp, "office");
const DEF = path.join(tmp, "claude-default");
process.env.AI_OFFICE_HOME = HOME;
process.env.AI_OFFICE_DEFAULT_CONFIG = DEF;
process.env.AI_OFFICE_SKIP_HOOKS = "1";

const acc = await import("./accounts.mjs");

before(() => {
  fs.mkdirSync(DEF, { recursive: true });
  fs.writeFileSync(path.join(DEF, "settings.json"), JSON.stringify({ theme: "dark" }));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("paths come from env", () => {
  assert.equal(acc.officeHome(), path.resolve(HOME));
  assert.equal(acc.defaultConfig(), path.resolve(DEF));
  assert.equal(acc.accountDir("default"), path.resolve(DEF));
});

test("invalid names are rejected", () => {
  for (const bad of ["default", "", "-x", "Upper", "a b", "a/b", "..", "x".repeat(21), "a_b"]) {
    assert.throws(() => acc.addAccount(bad), undefined, bad);
  }
  assert.throws(() => acc.removeAccount("default"));
  assert.throws(() => acc.removeAccount("../x"));
});

test("add creates dir, a working projects link and copies settings.json", () => {
  const r = acc.addAccount("work2");
  const dir = path.join(HOME, "accounts", "work2");
  assert.equal(r.dir, dir);
  assert.ok(fs.statSync(dir).isDirectory());
  assert.ok(fs.lstatSync(path.join(dir, "projects")).isSymbolicLink());
  // write through the link -> appears in the default projects dir
  fs.mkdirSync(path.join(dir, "projects", "proj-a"), { recursive: true });
  fs.writeFileSync(path.join(dir, "projects", "proj-a", "s1.jsonl"), "{}\n");
  assert.equal(fs.readFileSync(path.join(DEF, "projects", "proj-a", "s1.jsonl"), "utf8"), "{}\n");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")), { theme: "dark" });
  assert.equal(acc.projectsLinkState(dir), "ok");
  // idempotent
  acc.addAccount("work2");
  assert.equal(acc.projectsLinkState(dir), "ok");
});

test("accountDirs lists default first", () => {
  const names = acc.accountDirs().map((a) => a.name);
  assert.equal(names[0], "default");
  assert.ok(names.includes("work2"));
});

test("readAccountInfo returns subscription/tier/email and never token fields", () => {
  const dir = acc.accountDir("work2");
  fs.writeFileSync(path.join(dir, ".credentials.json"), JSON.stringify({
    claudeAiOauth: {
      accessToken: "sk-ant-oat-SECRET", refreshToken: "sk-ant-ort-SECRET", expiresAt: 1,
      scopes: ["user:inference"], subscriptionType: "max", rateLimitTier: "default_claude_max_5x",
    },
  }));
  fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({
    oauthAccount: { emailAddress: "a@example.com", accountUuid: "u" }, userID: "x",
  }));
  const info = acc.readAccountInfo(dir, false);
  assert.equal(info.loggedIn, true);
  assert.equal(info.subscription, "max");
  assert.equal(info.tier, "default_claude_max_5x");
  assert.equal(info.email, "a@example.com");
  assert.equal(info.projects, "ok");
  assert.ok(!JSON.stringify(info).includes("SECRET"));
  assert.deepEqual(Object.keys(info).sort(), ["configDir", "email", "isDefault", "loggedIn", "projects", "subscription", "tier"]);

  const listed = acc.listAccounts().find((a) => a.name === "work2");
  assert.ok(!JSON.stringify(listed).includes("SECRET"));

  // default account reads .claude.json from the given override (normally ~/.claude.json)
  const def = acc.readAccountInfo(DEF, true, { claudeJson: path.join(tmp, "nope.json") });
  assert.equal(def.loggedIn, false);
  assert.equal(def.email, null);
  assert.equal(def.projects, "n/a");
});

test("remove deletes the account but keeps shared transcripts", () => {
  const dir = acc.accountDir("work2");
  const r = acc.removeAccount("work2");
  assert.equal(r.removed.length, 2);
  assert.equal(fs.existsSync(dir), false);
  assert.ok(fs.statSync(path.join(DEF, "projects")).isDirectory());
  assert.equal(fs.readFileSync(path.join(DEF, "projects", "proj-a", "s1.jsonl"), "utf8"), "{}\n");
  assert.equal(fs.existsSync(path.join(DEF, "settings.json")), true);
  assert.throws(() => acc.removeAccount("work2"), /no such account/);
});

test("remove refuses when projects is a real folder", () => {
  const dir = path.join(HOME, "accounts", "solo");
  fs.mkdirSync(path.join(dir, "projects"), { recursive: true });
  fs.writeFileSync(path.join(dir, "projects", "keep.jsonl"), "x");
  assert.throws(() => acc.removeAccount("solo"), /real folder/);
  assert.ok(fs.existsSync(path.join(dir, "projects", "keep.jsonl")));
});
