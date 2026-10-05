import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Accounts, parseResetTime } from "./accounts.ts";
import { Store } from "./store.ts";

function fakeAccount(dir: string, subscription: string | null) {
  fs.mkdirSync(dir, { recursive: true });
  if (subscription) {
    fs.writeFileSync(path.join(dir, ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "secret-token", subscriptionType: subscription, rateLimitTier: `default_claude_${subscription}_5x` },
    }));
  }
}

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aio-acct-"));
  const home = path.join(base, "office");
  const def = path.join(base, "claude-default");
  fakeAccount(def, "max");
  fakeAccount(path.join(home, "accounts", "second"), "max");
  fakeAccount(path.join(home, "accounts", "third"), null); // not logged in
  const accounts = new Accounts(new Store(":memory:"), home, def);
  return { base, home, def, accounts };
}

test("reset time is read from limit messages", () => {
  const now = new Date(2026, 9, 5, 13, 0).getTime();
  assert.equal(new Date(parseResetTime("5-hour limit reached ∙ resets 3pm", now)!).getHours(), 15);
  assert.equal(new Date(parseResetTime("limit will reset at 15:30", now)!).getMinutes(), 30);
  const nextDay = new Date(parseResetTime("resets 9am", now)!);
  assert.equal(nextDay.getDate(), 6); // 9am already passed today -> tomorrow
  assert.equal(parseResetTime("no time here", now), null);
});

test("accounts list default first, read subscription but never tokens", () => {
  const { accounts, base } = setup();
  const list = accounts.list([]);
  assert.deepEqual(list.map((a) => a.name), ["default", "second", "third"]);
  assert.equal(list[0].subscription, "max");
  assert.equal(list[2].loggedIn, false);
  assert.ok(!JSON.stringify(list).includes("secret-token"));
  fs.rmSync(base, { recursive: true, force: true });
});

test("limited and logged-out accounts are skipped when picking", () => {
  const { accounts, base } = setup();
  assert.equal(accounts.pickAvailable(), "default");
  const now = Date.now();
  accounts.markLimited("default", null, now);
  assert.equal(accounts.pickAvailable([], now), "second");
  accounts.markLimited("second", null, now);
  assert.equal(accounts.pickAvailable([], now), null); // third is not logged in
  assert.ok(accounts.nextFree(now)! > now);
  assert.equal(accounts.pickAvailable([], now + 6 * 60 * 60_000), "default"); // limits expire
  accounts.clearLimit("second");
  assert.equal(accounts.pickAvailable(["default"], now), "second");
  fs.rmSync(base, { recursive: true, force: true });
});

test("hook config dirs map to account names", () => {
  const { accounts, home, base } = setup();
  assert.equal(accounts.nameForConfigDir(undefined), "default");
  assert.equal(accounts.nameForConfigDir(path.join(home, "accounts", "second")), "second");
  assert.equal(accounts.configDir("default"), undefined);
  fs.rmSync(base, { recursive: true, force: true });
});

test("an unmanaged config dir maps to the account logged in with the same email", () => {
  const { accounts, home, base } = setup();
  const meta = (email: string) => JSON.stringify({ oauthAccount: { emailAddress: email } });
  fs.writeFileSync(path.join(home, "accounts", "second", ".claude.json"), meta("me@work.example"));
  const own = path.join(base, "claude-account2"); // the user's own alias dir, not under ~/.ai-office
  fakeAccount(own, "team");
  fs.writeFileSync(path.join(own, ".claude.json"), meta("Me@Work.example"));
  assert.equal(accounts.nameForConfigDir(own), "second");
  const other = path.join(base, "claude-other");
  fakeAccount(other, "max");
  fs.writeFileSync(path.join(other, ".claude.json"), meta("someone@else.example"));
  assert.equal(accounts.nameForConfigDir(other), "default");
  assert.equal(accounts.nameForConfigDir(path.join(base, "missing")), "default");
  fs.rmSync(base, { recursive: true, force: true });
});

test("display labels: set, shown in the list, cleared by empty or the folder name", () => {
  const { accounts, base } = setup();
  const label = (n: string) => accounts.list([]).find((a) => a.name === n)?.label;
  assert.equal(label("second"), null);
  accounts.setLabel("second", "  회사   계정 ");
  assert.equal(label("second"), "회사 계정");
  assert.equal(accounts.nameForConfigDir(accounts.configDir("second")), "second", "the id does not change");
  accounts.setLabel("default", "개인");
  assert.equal(label("default"), "개인");
  accounts.setLabel("second", "");
  assert.equal(label("second"), null);
  accounts.setLabel("default", "default");
  assert.equal(label("default"), null);
  assert.throws(() => accounts.setLabel("nope", "x"), /unknown account/);
  assert.throws(() => accounts.setLabel("second", "x".repeat(31)), /30/);
  fs.rmSync(base, { recursive: true, force: true });
});
