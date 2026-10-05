// Is this PC set up? The hook lives in each account's user settings (not in git), so a fresh clone,
// another PC or a moved folder starts without it. The UI shows a banner with an install button.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Accounts } from "./accounts.ts";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "hooks.mjs");

export interface HookCheck {
  account: string;
  file: string;
  ok: boolean;
  /** entries pointing at another checkout folder, or run by a bare/missing node */
  stale: number;
  /** of those, entries whose node is a bare "node" or no longer exists (node upgraded/removed) */
  badNode: number;
}

function run(args: string[], configDir: string | undefined): Promise<string> {
  const env = { ...process.env };
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  else delete env.CLAUDE_CONFIG_DIR;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [SCRIPT, ...args], { env, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(String(out))));
  });
}

export async function hookStatus(accounts: Accounts): Promise<HookCheck[]> {
  return Promise.all(accounts.dirs().map(async (a) => {
    try {
      const s = JSON.parse(await run(["status", "--json"], a.dir)) as { file: string; ok: boolean; stale: number; badNode?: number };
      return { account: a.name, file: s.file, ok: s.ok, stale: s.stale, badNode: s.badNode ?? 0 };
    } catch {
      return { account: a.name, file: path.join(a.dir, "settings.json"), ok: false, stale: 0, badNode: 0 };
    }
  }));
}

/** Install (or repoint) the hook for every account on this PC. */
export async function installHooks(accounts: Accounts): Promise<HookCheck[]> {
  for (const a of accounts.dirs()) await run(["install"], a.dir);
  return hookStatus(accounts);
}
