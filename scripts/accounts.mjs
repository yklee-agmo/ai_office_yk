#!/usr/bin/env node
// Manage several Claude Code accounts. Each extra account is its own config dir (CLAUDE_CONFIG_DIR).
//   node scripts/accounts.mjs add <name> | login <name> | list | remove <name>
// Paths: AI_OFFICE_HOME (default ~/.ai-office) -> accounts live in <home>/accounts/<name>
//        AI_OFFICE_DEFAULT_CONFIG (default ~/.claude) -> the "default" account
// All accounts share <default>/projects (junction on Windows, symlink elsewhere) so that
// `claude --resume <id>` works from any account.
// AI_OFFICE_SKIP_HOOKS=1 skips running `hooks.mjs install` on add (used by the tests).
// Only subscriptionType / rateLimitTier are ever read from .credentials.json; tokens are never read out.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOKS_SCRIPT = path.join(HERE, "hooks.mjs");
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;
const COPY_FILES = ["settings.json", "CLAUDE.md"];

// env is read on every call so tests can set it after import
export const officeHome = () => path.resolve(process.env.AI_OFFICE_HOME ?? path.join(os.homedir(), ".ai-office"));
export const defaultConfig = () => path.resolve(process.env.AI_OFFICE_DEFAULT_CONFIG ?? path.join(os.homedir(), ".claude"));
export const accountsRoot = () => path.join(officeHome(), "accounts");
export const sharedProjects = () => path.join(defaultConfig(), "projects");

/** Throws unless `name` is a valid, non-default account name. */
export function validateName(name) {
  if (name === "default") throw new Error(`"default" is reserved (it is ${defaultConfig()})`);
  if (typeof name !== "string" || !NAME_RE.test(name)) {
    throw new Error(`invalid account name "${name}": use 1-20 chars of a-z, 0-9, "-" (not starting with "-")`);
  }
  return name;
}

/** Config dir of an account ("default" -> default config dir). */
export function accountDir(name) {
  if (name === "default") return defaultConfig();
  return path.join(accountsRoot(), validateName(name));
}

/** [{ name, dir, isDefault }] — default first, then folders under accounts/ (sorted). */
export function accountDirs() {
  const out = [{ name: "default", dir: defaultConfig(), isDefault: true }];
  let entries = [];
  try { entries = fs.readdirSync(accountsRoot(), { withFileTypes: true }); } catch { /* none yet */ }
  for (const e of entries.filter((e) => e.isDirectory() && NAME_RE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    out.push({ name: e.name, dir: path.join(accountsRoot(), e.name), isDefault: false });
  }
  return out;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** "ok" | "missing" | "broken" | "not-link" | "n/a" (default account owns the real dir). */
export function projectsLinkState(dir, isDefault = false) {
  if (isDefault) return "n/a";
  const link = path.join(dir, "projects");
  let st;
  try { st = fs.lstatSync(link); } catch { return "missing"; }
  if (!st.isSymbolicLink()) return "not-link";
  try {
    const real = fs.realpathSync(link);
    return real === fs.realpathSync(sharedProjects()) ? "ok" : "broken";
  } catch { return "broken"; }
}

/**
 * Safe summary of an account. Reads only claudeAiOauth.subscriptionType / .rateLimitTier from
 * <dir>/.credentials.json and oauthAccount.emailAddress from .claude.json
 * (default account: ~/.claude.json, others: <dir>/.claude.json; override with opts.claudeJson).
 * @returns {{ configDir: string, isDefault: boolean, loggedIn: boolean, subscription: string|null,
 *            tier: string|null, email: string|null, projects: string }}
 */
export function readAccountInfo(dir, isDefault = false, opts = {}) {
  const credFile = path.join(dir, ".credentials.json");
  const loggedIn = fs.existsSync(credFile);
  const oauth = loggedIn ? readJson(credFile)?.claudeAiOauth : null;
  const str = (v) => (typeof v === "string" && v ? v : null);
  const claudeJson = opts.claudeJson ?? (isDefault ? path.join(os.homedir(), ".claude.json") : path.join(dir, ".claude.json"));
  const email = str(readJson(claudeJson)?.oauthAccount?.emailAddress);
  return {
    configDir: dir,
    isDefault,
    loggedIn,
    subscription: str(oauth?.subscriptionType),
    tier: str(oauth?.rateLimitTier),
    email,
    projects: projectsLinkState(dir, isDefault),
  };
}

/** accountDirs() + readAccountInfo() for each: [{ name, ...info }] */
export function listAccounts() {
  return accountDirs().map(({ name, dir, isDefault }) => ({ name, ...readAccountInfo(dir, isDefault) }));
}

/** Create/repair the projects link inside an account dir. Returns a short description. */
export function linkProjects(dir) {
  const target = sharedProjects();
  fs.mkdirSync(target, { recursive: true });
  const link = path.join(dir, "projects");
  let st = null;
  try { st = fs.lstatSync(link); } catch { /* absent */ }
  if (st && !st.isSymbolicLink()) {
    throw new Error(`${link} is a real folder, not a link; move its contents into ${target} and delete it, then retry`);
  }
  if (st) {
    if (projectsLinkState(dir) === "ok") return `projects link ok -> ${target}`;
    unlinkLink(link);
  }
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  return `linked ${link} -> ${target}`;
}

function unlinkLink(link) {
  try { fs.unlinkSync(link); } catch (e) {
    if (process.platform === "win32") fs.rmdirSync(link); // junction fallback; never recursive
    else throw e;
  }
}

/**
 * Create an account dir, share projects/, copy settings.json + CLAUDE.md, install the hook.
 * @param {string} name
 * @param {{ installHooks?: boolean }} [opts] installHooks defaults to !AI_OFFICE_SKIP_HOOKS
 * @returns {{ name: string, dir: string, steps: string[] }}
 */
export function addAccount(name, opts = {}) {
  validateName(name);
  const dir = accountDir(name);
  const steps = [];
  if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); steps.push(`created ${dir}`); }
  else steps.push(`exists ${dir}`);
  steps.push(linkProjects(dir));
  for (const f of COPY_FILES) {
    const src = path.join(defaultConfig(), f);
    const dst = path.join(dir, f);
    if (fs.existsSync(src) && !fs.existsSync(dst)) { fs.copyFileSync(src, dst); steps.push(`copied ${f}`); }
  }
  const installHooks = opts.installHooks ?? !process.env.AI_OFFICE_SKIP_HOOKS;
  if (installHooks) {
    const r = spawnSync(process.execPath, [HOOKS_SCRIPT, "install"], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`hook install failed: ${r.stderr || r.error?.message || r.status}`);
    steps.push(...r.stdout.trim().split(/\r?\n/).filter(Boolean));
  } else steps.push("skipped hook install (AI_OFFICE_SKIP_HOOKS)");
  return { name, dir, steps };
}

/**
 * Delete an account. The projects link is removed first WITHOUT following it, so the shared
 * transcripts in <default>/projects are never touched. Refuses "default".
 * @returns {{ name: string, dir: string, removed: string[] }}
 */
export function removeAccount(name) {
  validateName(name);
  const dir = accountDir(name);
  const root = accountsRoot();
  if (path.dirname(dir) !== root) throw new Error(`refusing to remove ${dir}: not under ${root}`);
  if (!fs.existsSync(dir)) throw new Error(`no such account: ${name} (${dir})`);
  const removed = [];
  const link = path.join(dir, "projects");
  let st = null;
  try { st = fs.lstatSync(link); } catch { /* absent */ }
  if (st) {
    if (!st.isSymbolicLink()) {
      throw new Error(`${link} is a real folder (not a link) and may hold transcripts; move it out first`);
    }
    unlinkLink(link);
    removed.push(`projects link ${link} (shared transcripts kept in ${sharedProjects()})`);
  }
  // sanity: link must be gone before the recursive delete
  if (fs.lstatSync(link, { throwIfNoEntry: false })) {
    throw new Error(`could not remove projects link ${link}; aborting`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  removed.push(`account dir ${dir}`);
  return { name, dir, removed };
}

/** Env for running claude as this account ("default": CLAUDE_CONFIG_DIR removed). */
export function accountEnv(name, base = process.env) {
  const env = { ...base };
  if (name === "default") delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = accountDir(name);
  return env;
}

/** Spawn `claude auth login` interactively for an account. Resolves with the exit code. */
export function loginAccount(name) {
  if (name !== "default" && !fs.existsSync(accountDir(name))) {
    return Promise.reject(new Error(`no such account: ${name}; run: ai-office account add ${name}`));
  }
  const env = accountEnv(name);
  const run = (shell) => new Promise((resolve, reject) => {
    const child = spawn("claude", ["auth", "login"], { stdio: "inherit", env, shell });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
  return run(false).catch((e) => {
    if (e.code === "ENOENT" && process.platform === "win32") return run(true);
    throw e;
  });
}

export function loginInstructions(name) {
  const dir = accountDir(name);
  return [
    `Log in to account "${name}":`,
    `  ai-office account login ${name}`,
    `or manually:`,
    `  PowerShell: $env:CLAUDE_CONFIG_DIR="${dir}"; claude auth login`,
    `  bash:       CLAUDE_CONFIG_DIR="${dir}" claude auth login`,
    `Then use this account with CLAUDE_CONFIG_DIR set the same way when running claude.`,
  ].join("\n");
}

function formatRow(a) {
  const login = a.loggedIn ? "logged-in" : "logged-out";
  return [a.name.padEnd(20), login.padEnd(10), `sub=${a.subscription ?? "-"}`, `tier=${a.tier ?? "-"}`,
    `email=${a.email ?? "-"}`, `projects=${a.projects}`, a.configDir].join("  ");
}

const USAGE = `usage: node scripts/accounts.mjs <add|login|remove> <name> | list`;

async function main(argv) {
  const [cmd, name] = argv;
  switch (cmd) {
    case "add": {
      if (!name) throw new Error(USAGE);
      const r = addAccount(name);
      for (const s of r.steps) console.log(s);
      console.log("\n" + loginInstructions(name));
      return 0;
    }
    case "login":
      if (!name) throw new Error(USAGE);
      return await loginAccount(name);
    case "list":
    case undefined:
      for (const a of listAccounts()) console.log(formatRow(a));
      return 0;
    case "remove": {
      if (!name) throw new Error(USAGE);
      const r = removeAccount(name);
      for (const s of r.removed) console.log(`removed ${s}`);
      return 0;
    }
    default:
      throw new Error(USAGE);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
