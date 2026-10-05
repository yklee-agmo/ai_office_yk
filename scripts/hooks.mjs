#!/usr/bin/env node
// Register / remove the AI Office hooks in Claude Code's user settings (one per PC and per account):
//   server/hook.mjs        async, every event -> forwards activity to the Office server
//   server/memory-hook.mjs sync, SessionStart -> injects <project>/.office/memory.md into the context
//   node scripts/hooks.mjs install | uninstall | status [--json] [--settings <path>]
// Settings file: $CLAUDE_CONFIG_DIR/settings.json, else ~/.claude/settings.json.
// The hook command holds the absolute path of THIS checkout, so run `install` again on every PC
// and after moving the folder (`npm run setup` does it). Entries pointing at an older checkout
// (any ".../server/hook.mjs" or ".../server/memory-hook.mjs") are recognised as ours and replaced.
// The command runs the absolute path of the node that ran `install` (process.execPath), not a bare
// "node": Claude started from an IDE or desktop app often has no nvm/fnm/volta node on its PATH and
// the hook would fail silently. Entries with a bare "node" or a node that no longer exists (upgraded
// or removed) count as stale, so `install` again after changing node versions.
// A timestamped backup is written before every change; other hooks are left alone.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HOOK = path.join(ROOT, "server", "hook.mjs").replaceAll("\\", "/");
export const MEMORY_HOOK = path.join(ROOT, "server", "memory-hook.mjs").replaceAll("\\", "/");
export const MEMORY_MATCHER = "startup|resume|clear|compact";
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

/** node binary that ran this script; hooks and the status line run with it */
export const NODE = process.execPath.replaceAll("\\", "/");
/** `"<node>" "<script>"` */
export const nodeCommand = (script) => `"${NODE}" "${script}"`;
/** runner of a `<runner> <script>` command: the quoted path, or the bare word (e.g. "node") */
export function commandRunner(command) {
  const m = /^\s*(?:"([^"]+)"|(\S+))\s/.exec(command.replaceAll("\\", "/"));
  return m ? m[1] ?? m[2] : null;
}
/** the runner is an absolute node that still exists (a bare "node" depends on the caller's PATH) */
export const runnerOk = (command) => {
  const r = commandRunner(command);
  return r !== null && path.isAbsolute(r) && fs.existsSync(r);
};

const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8") || "{}") : {});
/** any AI Office hook, including ones left by an older checkout path */
const OURS = /^\s*(?:"[^"]+"|\S+)\s+"?([^"]*server\/(memory-)?hook\.mjs)"?\s*$/;
const match = (h) => (typeof h?.command === "string" ? OURS.exec(h.command.replaceAll("\\", "/")) : null);
const isOurs = (h) => match(h) !== null;
/** ours, pointing at this checkout, but run by a bare or missing node */
const badNode = (h) => {
  const m = match(h);
  return m !== null && m[1].endsWith(m[2] ? MEMORY_HOOK : HOOK) && !runnerOk(h.command);
};
/** "event" | "memory" for an entry pointing at this checkout with a usable node, else null */
const currentKind = (h) => {
  const m = match(h);
  if (!m || !runnerOk(h.command)) return null;
  if (m[2] && m[1].endsWith(MEMORY_HOOK)) return "memory";
  if (!m[2] && m[1].endsWith(HOOK)) return "event";
  return null;
};
const isCurrent = (h) => currentKind(h) !== null;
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

/** ok = every event hook and the SessionStart memory hook point at this checkout with a usable node, none elsewhere */
export function status(file = settingsFile()) {
  const all = entries(read(file));
  const ours = all.filter(isOurs).length;
  const current = all.filter(isCurrent).length;
  const events = all.filter((h) => currentKind(h) === "event").length;
  const memory = all.filter((h) => currentKind(h) === "memory").length;
  return {
    file, hook: HOOK, memoryHook: MEMORY_HOOK, ours, current, events, memory, stale: ours - current,
    badNode: all.filter(badNode).length,
    ok: events >= EVENTS.length && memory >= 1 && ours === current,
  };
}

export function install(file = settingsFile()) {
  const settings = strip(read(file));
  settings.hooks ??= {};
  for (const ev of EVENTS) {
    const entry = { hooks: [{ type: "command", command: nodeCommand(HOOK), timeout: 5, async: true }] };
    if (WITH_MATCHER.has(ev)) entry.matcher = "*";
    (settings.hooks[ev] ??= []).push(entry);
  }
  // synchronous: its stdout becomes part of the new session's context
  settings.hooks.SessionStart.push({
    matcher: MEMORY_MATCHER,
    hooks: [{ type: "command", command: nodeCommand(MEMORY_HOOK), timeout: 5 }],
  });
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
    console.log(`installed AI Office hook for ${EVENTS.length} events + SessionStart memory hook in ${file} (node: ${NODE})`);
  } else if (cmd === "uninstall") {
    const r = uninstall(file);
    if (r.backup) console.log(`backup: ${r.backup}`);
    console.log(r.removed ? `removed ${r.removed} AI Office hook entries from ${file}` : `nothing to remove in ${file}`);
  } else {
    const s = status(file);
    if (args.includes("--json")) console.log(JSON.stringify(s));
    else if (s.ok) console.log(`${file}: AI Office hook installed (${s.events} events + memory) -> ${s.hook}`);
    else if (s.badNode) console.log(`${file}: AI Office hook runs a bare or missing node (${s.badNode} entries) - run: ai-office install`);
    else if (s.ours) console.log(`${file}: AI Office hook incomplete or points to another folder (${s.events}/${EVENTS.length} events, memory ${s.memory}, ${s.stale} stale) - run: ai-office install`);
    else console.log(`${file}: AI Office hook not installed - run: ai-office install`);
  }
}
