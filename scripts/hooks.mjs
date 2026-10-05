#!/usr/bin/env node
// Register / remove the AI Office hook in Claude Code's user settings (one per PC and per account).
//   node scripts/hooks.mjs install | uninstall | status [--json] [--settings <path>]
// Settings file: $CLAUDE_CONFIG_DIR/settings.json, else ~/.claude/settings.json.
// The hook command holds the absolute path of THIS checkout, so run `install` again on every PC
// and after moving the folder (`npm run setup` does it). Entries pointing at an older checkout
// (any ".../server/hook.mjs") are recognised as ours and replaced.
// A timestamped backup is written before every change; other hooks are left alone.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HOOK = path.join(ROOT, "server", "hook.mjs").replaceAll("\\", "/");
const MARK = "ai-office";
export const EVENTS = [
  "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
  "PermissionRequest", "Notification", "SubagentStart", "SubagentStop", "Stop", "StopFailure",
];
// tool / agent events take a matcher; "*" matches everything
const WITH_MATCHER = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "SubagentStart", "SubagentStop"]);

/** settings.json of the current account (CLAUDE_CONFIG_DIR) */
export function settingsFile(configDir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude")) {
  return path.join(configDir, "settings.json");
}

const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8") || "{}") : {});
/** any AI Office hook, including ones left by an older checkout path */
const isOurs = (h) => typeof h?.command === "string" && /node\s+"?[^"]*server\/hook\.mjs"?\s*$/.test(h.command.replaceAll("\\", "/"));
const isCurrent = (h) => isOurs(h) && h.command.replaceAll("\\", "/").includes(HOOK);
const entries = (settings) => Object.values(settings.hooks ?? {}).flat().flatMap((g) => g.hooks ?? []);

function strip(settings) {
  const hooks = settings.hooks ?? {};
  for (const ev of Object.keys(hooks)) {
    hooks[ev] = hooks[ev]
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (hooks[ev].length === 0) delete hooks[ev];
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  else settings.hooks = hooks;
  return settings;
}

function write(file, settings) {
  let backup = null;
  if (fs.existsSync(file)) {
    backup = `${file}.bak-${MARK}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup);
  } else fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  return backup;
}

/** ok = every event points at this checkout's hook */
export function status(file = settingsFile()) {
  const all = entries(read(file));
  const ours = all.filter(isOurs).length;
  const current = all.filter(isCurrent).length;
  return { file, hook: HOOK, ours, current, stale: ours - current, ok: current >= EVENTS.length && ours === current };
}

export function install(file = settingsFile()) {
  const settings = strip(read(file));
  settings.hooks ??= {};
  for (const ev of EVENTS) {
    const entry = { hooks: [{ type: "command", command: `node "${HOOK}"`, timeout: 5, async: true }] };
    if (WITH_MATCHER.has(ev)) entry.matcher = "*";
    (settings.hooks[ev] ??= []).push(entry);
  }
  return { backup: write(file, settings), ...status(file) };
}

export function uninstall(file = settingsFile()) {
  const settings = read(file);
  const n = entries(settings).filter(isOurs).length;
  if (n === 0) return { removed: 0, backup: null };
  return { removed: n, backup: write(file, strip(settings)) };
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href) {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "status";
  const i = args.indexOf("--settings");
  const file = i >= 0 ? args[i + 1] : settingsFile();
  if (cmd === "install") {
    const r = install(file);
    if (r.backup) console.log(`backup: ${r.backup}`);
    console.log(`installed AI Office hook for ${EVENTS.length} events in ${file}`);
  } else if (cmd === "uninstall") {
    const r = uninstall(file);
    if (r.backup) console.log(`backup: ${r.backup}`);
    console.log(r.removed ? `removed ${r.removed} AI Office hook entries from ${file}` : `nothing to remove in ${file}`);
  } else {
    const s = status(file);
    if (args.includes("--json")) console.log(JSON.stringify(s));
    else if (s.ok) console.log(`${file}: AI Office hook installed (${s.current} events) -> ${s.hook}`);
    else if (s.ours) console.log(`${file}: AI Office hook points to another folder (${s.stale} stale entries) - run: npm run hooks:install`);
    else console.log(`${file}: AI Office hook not installed - run: npm run hooks:install`);
  }
}
