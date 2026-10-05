// node --test scripts/hooks.test.mjs
// Only temp settings files are written; the real ~/.claude is never touched.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { install, uninstall, status, EVENTS, HOOK, MEMORY_HOOK, MEMORY_MATCHER } from "./hooks.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-hooks-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
let n = 0;
const fresh = (settings) => {
  const file = path.join(TMP, `s${n++}`, "settings.json");
  if (settings) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings));
  }
  return file;
};
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const all = (s) => Object.values(s.hooks ?? {}).flat().flatMap((g) => g.hooks);
const USER_HOOK = { type: "command", command: 'node "C:/tools/my-hook.mjs"' };

test("install registers 12 async event hooks + 1 sync memory hook", () => {
  const file = fresh();
  const r = install(file);
  assert.equal(r.backup, null);
  assert.equal(r.ok, true);
  assert.equal(r.events, EVENTS.length);
  assert.equal(r.memory, 1);
  const s = load(file);
  const hooks = all(s);
  assert.equal(hooks.length, EVENTS.length + 1);
  assert.equal(hooks.filter((h) => h.command === `node "${HOOK}"` && h.async === true).length, EVENTS.length);
  const mem = s.hooks.SessionStart.find((g) => g.hooks[0].command === `node "${MEMORY_HOOK}"`);
  assert.equal(mem.matcher, MEMORY_MATCHER);
  assert.equal(mem.matcher, "startup|resume|clear|compact");
  assert.equal(mem.hooks[0].timeout, 5);
  assert.equal(mem.hooks[0].async, undefined);
});

test("install is idempotent and keeps a backup", () => {
  const file = fresh();
  install(file);
  const first = load(file);
  const r = install(file);
  assert.ok(r.backup && fs.existsSync(r.backup));
  assert.deepEqual(load(file), first);
  assert.equal(all(load(file)).length, EVENTS.length + 1);
  assert.equal(status(file).ok, true);
});

test("stale paths are replaced, user hooks kept", () => {
  const file = fresh({
    theme: "dark",
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: 'node "C:/old/ai_office/server/hook.mjs"', async: true }] },
        { matcher: "startup", hooks: [{ type: "command", command: 'node "/home/u/old/server/memory-hook.mjs"' }] },
        { hooks: [USER_HOOK] },
      ],
      Stop: [{ hooks: [{ type: "command", command: "node C:\\old\\ai_office\\server\\hook.mjs" }, USER_HOOK] }],
    },
  });
  const before = status(file);
  assert.equal(before.ok, false);
  assert.equal(before.ours, 3);
  assert.equal(before.stale, 3);
  const r = install(file);
  assert.equal(r.ok, true);
  assert.equal(r.stale, 0);
  const s = load(file);
  assert.equal(s.theme, "dark");
  const hooks = all(s);
  assert.equal(hooks.filter((h) => h.command.includes("/old/")).length, 0);
  assert.equal(hooks.filter((h) => h.command === USER_HOOK.command).length, 2);
  assert.equal(hooks.length, EVENTS.length + 1 + 2);
});

test("status requires the memory hook as well as all event hooks", () => {
  const file = fresh();
  install(file);
  const s = load(file);
  s.hooks.SessionStart = s.hooks.SessionStart.filter((g) => !g.hooks[0].command.includes("memory-hook"));
  fs.writeFileSync(file, JSON.stringify(s));
  const st = status(file);
  assert.equal(st.events, EVENTS.length);
  assert.equal(st.memory, 0);
  assert.equal(st.ok, false);

  const file2 = fresh({
    hooks: { SessionStart: [{ matcher: MEMORY_MATCHER, hooks: [{ type: "command", command: `node "${MEMORY_HOOK}"` }] }] },
  });
  assert.equal(status(file2).ok, false);
  assert.equal(status(file2).memory, 1);
});

test("uninstall removes both kinds and leaves user hooks", () => {
  const file = fresh({ hooks: { Stop: [{ hooks: [USER_HOOK] }] } });
  install(file);
  const r = uninstall(file);
  assert.equal(r.removed, EVENTS.length + 1);
  assert.deepEqual(load(file), { hooks: { Stop: [{ hooks: [USER_HOOK] }] } });
  assert.equal(uninstall(file).removed, 0);
});
