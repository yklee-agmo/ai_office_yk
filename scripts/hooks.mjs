#!/usr/bin/env node
// Register / remove the AI Office hook in Claude Code's user settings.
//   node scripts/hooks.mjs install | uninstall | status [--settings <path>]
// Settings file: $CLAUDE_CONFIG_DIR/settings.json, else ~/.claude/settings.json.
// A timestamped backup is written before every change. Only entries pointing at server/hook.mjs are touched.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join(ROOT, "server", "hook.mjs").replaceAll("\\", "/");
const MARK = "ai-office";
const EVENTS = [
  "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
  "PermissionRequest", "Notification", "SubagentStart", "SubagentStop", "Stop", "StopFailure",
];
// tool / agent events take a matcher; "*" matches everything
const WITH_MATCHER = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "SubagentStart", "SubagentStop"]);

const args = process.argv.slice(2);
const cmd = args[0] ?? "status";
const i = args.indexOf("--settings");
const configDir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
const file = i >= 0 ? args[i + 1] : path.join(configDir, "settings.json");

const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8") || "{}") : {});
const isOurs = (h) => typeof h?.command === "string" && h.command.includes(HOOK) || h?.[MARK] === true;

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

function write(settings) {
  if (fs.existsSync(file)) {
    const backup = `${file}.bak-${MARK}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup);
    console.log(`backup: ${backup}`);
  } else fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
}

function count(settings) {
  return Object.values(settings.hooks ?? {}).flat().flatMap((g) => g.hooks ?? []).filter(isOurs).length;
}

if (cmd === "install") {
  const settings = strip(read());
  settings.hooks ??= {};
  for (const ev of EVENTS) {
    const entry = { hooks: [{ type: "command", command: `node "${HOOK}"`, timeout: 5, async: true }] };
    if (WITH_MATCHER.has(ev)) entry.matcher = "*";
    (settings.hooks[ev] ??= []).push(entry);
  }
  write(settings);
  console.log(`installed AI Office hook for ${EVENTS.length} events in ${file}`);
} else if (cmd === "uninstall") {
  const settings = read();
  const n = count(settings);
  if (n === 0) console.log(`nothing to remove in ${file}`);
  else {
    write(strip(settings));
    console.log(`removed ${n} AI Office hook entries from ${file}`);
  }
} else {
  const n = count(read());
  console.log(`${file}: ${n ? `AI Office hook installed (${n} events)` : "AI Office hook not installed"}`);
}
