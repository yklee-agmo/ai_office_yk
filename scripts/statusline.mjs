#!/usr/bin/env node
// Claude Code status line: "🌾 보리 · 3F ai_office" - which farmer of the office this terminal session is.
//   (no args)                       render: stdin = the status line JSON Claude Code sends (session_id ...)
//   install | uninstall | status [--settings <path>]
// A status line that was already set (e.g. another tool's) is kept: it still runs first, with the same
// input, and the farmer is added after it. install saves it in ~/.ai-office/statusline.json and
// uninstall puts it back. The office server is asked with a short timeout; when it is down only the
// previous status line shows.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nodeCommand, runnerOk } from "./hooks.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SCRIPT = path.join(ROOT, "scripts", "statusline.mjs").replaceAll("\\", "/");
const OURS = /scripts\/statusline\.mjs"?\s*$/;
const MARK = "ai-office";
const TIMEOUT_MS = 400;

const home = (env = process.env) => path.resolve(env.AI_OFFICE_HOME ?? path.join(os.homedir(), ".ai-office"));
/** previous status line per settings file: { "<settings.json>": {type, command, padding?} | null } */
export const savedFile = (env = process.env) => path.join(home(env), "statusline.json");
const port = (env = process.env) => Number(env.AI_OFFICE_PORT ?? 4848);

export function settingsFile(configDir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude")) {
  return path.join(configDir, "settings.json");
}

const readJson = (file, fallback) => {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8") || "null") ?? fallback : fallback;
  } catch {
    return fallback;
  }
};
const isOurs = (sl) => typeof sl?.command === "string" && OURS.test(sl.command.replaceAll("\\", "/"));

function writeSettings(file, settings) {
  let backup = null;
  if (fs.existsSync(file)) {
    backup = `${file}.bak-${MARK}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup);
  } else fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  return backup;
}

export function status(file = settingsFile()) {
  const sl = readJson(file, {}).statusLine;
  const prev = readJson(savedFile(), {})[file] ?? null;
  return { file, ok: isOurs(sl) && sl.command.includes(SCRIPT) && runnerOk(sl.command), installed: isOurs(sl), previous: prev?.command ?? null };
}

export function install(file = settingsFile()) {
  const settings = readJson(file, {});
  const cur = settings.statusLine;
  const saved = readJson(savedFile(), {});
  // keep what was there before us (once: re-installing must not save our own line as "previous")
  if (!isOurs(cur)) saved[file] = cur ?? null;
  fs.mkdirSync(path.dirname(savedFile()), { recursive: true });
  fs.writeFileSync(savedFile(), JSON.stringify(saved, null, 2) + "\n");
  const prev = saved[file];
  settings.statusLine = { type: "command", command: nodeCommand(SCRIPT), ...(prev?.padding !== undefined ? { padding: prev.padding } : {}) };
  return { backup: writeSettings(file, settings), ...status(file) };
}

export function uninstall(file = settingsFile()) {
  const settings = readJson(file, {});
  if (!isOurs(settings.statusLine)) return { removed: false, backup: null };
  const saved = readJson(savedFile(), {});
  const prev = saved[file];
  if (prev) settings.statusLine = prev;
  else delete settings.statusLine;
  delete saved[file];
  fs.writeFileSync(savedFile(), JSON.stringify(saved, null, 2) + "\n");
  return { removed: true, backup: writeSettings(file, settings) };
}

/** the status line that was set before ours, run with the same input (Claude Code runs them in bash on Windows too) */
function runPrevious(command, input) {
  if (!command) return "";
  let r;
  if (process.platform === "win32") {
    const bash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, "C:\\Program Files\\Git\\bin\\bash.exe"].find((p) => p && fs.existsSync(p));
    r = bash
      ? spawnSync(bash, ["-c", command], { input, encoding: "utf8", timeout: 3000, windowsHide: true })
      : spawnSync(command, { input, encoding: "utf8", timeout: 3000, windowsHide: true, shell: true });
  } else r = spawnSync(command, { input, encoding: "utf8", timeout: 3000, shell: true });
  return (r.stdout ?? "").replace(/\s+$/, "");
}

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** "🌾 보리 · 3F ai_office" for a session (null when the office does not know it / is down) */
export function label(id, sessions, floors) {
  const s = (sessions ?? []).find((x) => x.id === id);
  if (!s) return null;
  const f = (floors ?? []).find((x) => x.key === s.floor);
  return `🌾 ${s.name}${f ? ` · ${f.number}F ${f.name}` : ""}`;
}

async function render() {
  const input = fs.readFileSync(0, "utf8");
  let id = null;
  try {
    id = JSON.parse(input).session_id ?? null;
  } catch {
    // not JSON: just the previous line
  }
  const file = settingsFile();
  const prev = readJson(savedFile(), {})[file] ?? null;
  const base = `http://127.0.0.1:${port()}`;
  const [before, sessions, floors] = await Promise.all([
    Promise.resolve().then(() => runPrevious(prev?.command, input)),
    id ? getJson(`${base}/api/sessions`) : null,
    id ? getJson(`${base}/api/floors`) : null,
  ]);
  const mine = id ? label(id, sessions, floors) : null;
  const out = [before, mine].filter(Boolean);
  // after the previous status line (on its last line)
  process.stdout.write(out.join("  │  ") + "\n");
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const i = args.indexOf("--settings");
  const file = i >= 0 ? args[i + 1] : settingsFile();
  if (!cmd) await render();
  else if (cmd === "install") {
    const r = install(file);
    console.log(`status line: 🌾 farmer name in ${file}${r.previous ? ` (keeps: ${r.previous})` : ""}`);
  } else if (cmd === "uninstall") {
    const r = uninstall(file);
    console.log(r.removed ? `status line restored in ${file}` : `no AI Office status line in ${file}`);
  } else console.log(JSON.stringify(status(file)));
}
