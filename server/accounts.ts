// Claude accounts = config dirs (CLAUDE_CONFIG_DIR). "default" is ~/.claude; extra accounts live in
// ~/.ai-office/accounts/<name> (created by scripts/accounts.mjs). Tracks usage limits and which account
// a new / resumed session should use (docs/SPEC.md 4.1).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AccountView, SessionView, SwitchMode } from "../shared/types.ts";
import { pathKey } from "./floors.ts";
import type { Store } from "./store.ts";

export const DEFAULT_ACCOUNT = "default";
/** Without a reset time in the error, assume the 5-hour window. */
const DEFAULT_LIMIT_MS = 5 * 60 * 60_000;

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Reset time from a limit message such as "5-hour limit reached ∙ resets 3pm", "resets at 15:30",
 * "limit will reset at 9am (Asia/Seoul)". Returns the next local occurrence, or null.
 */
export function parseResetTime(text: string | null | undefined, now = Date.now()): number | null {
  if (!text) return null;
  const m = /reset[s]?\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  const d = new Date(now);
  d.setHours(h, min, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export class Accounts {
  private store: Store;
  private home: string;
  private defaultDir: string;
  private limits = new Map<string, number>();
  mode: SwitchMode;

  constructor(store: Store, home: string, defaultDir = process.env.AI_OFFICE_DEFAULT_CONFIG ?? path.join(os.homedir(), ".claude")) {
    this.store = store;
    this.home = home;
    this.defaultDir = defaultDir;
    this.mode = store.getSetting("switchMode") === "manual" ? "manual" : "auto";
    for (const [name, until] of Object.entries(JSON.parse(store.getSetting("limits") ?? "{}") as Record<string, number>)) {
      if (until > Date.now()) this.limits.set(name, until);
    }
  }

  /** name -> config dir, default first. */
  dirs(): { name: string; dir: string; isDefault: boolean }[] {
    const out = [{ name: DEFAULT_ACCOUNT, dir: this.defaultDir, isDefault: true }];
    const base = path.join(this.home, "accounts");
    try {
      for (const name of fs.readdirSync(base).sort()) {
        const dir = path.join(base, name);
        if (fs.statSync(dir).isDirectory()) out.push({ name, dir, isDefault: false });
      }
    } catch {
      // no extra accounts yet
    }
    return out;
  }

  /** CLAUDE_CONFIG_DIR value for an account (undefined = default, do not set the variable). */
  configDir(name: string): string | undefined {
    if (name === DEFAULT_ACCOUNT) return undefined;
    return this.dirs().find((a) => a.name === name)?.dir;
  }

  /**
   * Account of a hook event, from the CLAUDE_CONFIG_DIR the hook saw. A config dir the office does not
   * manage (e.g. a user's own `CLAUDE_CONFIG_DIR=~/.claude-account2 claude` alias) is matched by the
   * email it is logged in with; otherwise it counts as default.
   */
  nameForConfigDir(dir: string | null | undefined): string {
    if (!dir) return DEFAULT_ACCOUNT;
    const k = pathKey(dir).toLowerCase();
    const all = this.dirs();
    const exact = all.find((a) => pathKey(a.dir).toLowerCase() === k);
    if (exact) return exact.name;
    const email = this.email(dir)?.toLowerCase();
    if (!email) return DEFAULT_ACCOUNT;
    return all.find((a) => !a.isDefault && this.email(a.dir)?.toLowerCase() === email)?.name ?? DEFAULT_ACCOUNT;
  }

  /** logged-in email of a non-default config dir; cached briefly since every hook event asks */
  private emails = new Map<string, { email: string | null; at: number }>();
  private email(dir: string, now = Date.now()): string | null {
    const hit = this.emails.get(dir);
    if (hit && now - hit.at < 60_000) return hit.email;
    const acct = (readJson(path.join(dir, ".claude.json"))?.oauthAccount ?? null) as { emailAddress?: string } | null;
    const email = acct?.emailAddress ?? null;
    this.emails.set(dir, { email, at: now });
    return email;
  }

  private info(dir: string, isDefault: boolean) {
    // only the subscription fields - never the tokens
    const cred = readJson(path.join(dir, ".credentials.json"));
    const oauth = (cred?.claudeAiOauth ?? null) as { subscriptionType?: string; rateLimitTier?: string } | null;
    const meta = readJson(isDefault ? path.join(os.homedir(), ".claude.json") : path.join(dir, ".claude.json"));
    const acct = (meta?.oauthAccount ?? null) as { emailAddress?: string } | null;
    return {
      loggedIn: Boolean(oauth),
      subscription: oauth?.subscriptionType ?? null,
      tier: oauth?.rateLimitTier ?? null,
      email: acct?.emailAddress ?? null,
    };
  }

  limitedUntil(name: string, now = Date.now()): number | null {
    const until = this.limits.get(name);
    if (until && until > now) return until;
    if (until) this.limits.delete(name);
    return null;
  }

  private labels(): Record<string, string> {
    return JSON.parse(this.store.getSetting("accountLabels") ?? "{}") as Record<string, string>;
  }

  /**
   * Display name of an account, shown in the web UI. Only a label: the folder (and so CLAUDE_CONFIG_DIR,
   * aliases and the sessions' account) keeps its name. Empty = back to the folder name.
   */
  setLabel(name: string, label: string) {
    if (!this.dirs().some((a) => a.name === name)) throw new Error(`unknown account: ${name}`);
    const text = label.replace(/\s+/g, " ").trim();
    if (text.length > 30) throw new Error("label must be 30 characters or fewer");
    const labels = this.labels();
    if (text && text !== name) labels[name] = text;
    else delete labels[name];
    this.store.setSetting("accountLabels", JSON.stringify(labels));
  }

  list(sessions: SessionView[], now = Date.now()): AccountView[] {
    const labels = this.labels();
    return this.dirs().map(({ name, dir, isDefault }) => ({
      name, label: labels[name] ?? null, configDir: dir, isDefault, ...this.info(dir, isDefault),
      limitedUntil: this.limitedUntil(name, now),
      sessions: sessions.filter((s) => s.state !== "ended" && (s.account ?? DEFAULT_ACCOUNT) === name).length,
    }));
  }

  private saveLimits() {
    this.store.setSetting("limits", JSON.stringify(Object.fromEntries(this.limits)));
  }

  markLimited(name: string, message?: string | null, now = Date.now()): number {
    const until = parseResetTime(message, now) ?? now + DEFAULT_LIMIT_MS;
    this.limits.set(name, until);
    this.saveLimits();
    return until;
  }

  clearLimit(name: string) {
    if (this.limits.delete(name)) this.saveLimits();
  }

  setMode(mode: SwitchMode) {
    this.mode = mode;
    this.store.setSetting("switchMode", mode);
  }

  /** First logged-in account that is not limited (default first), skipping `exclude`. */
  pickAvailable(exclude: string[] = [], now = Date.now()): string | null {
    for (const { name, dir, isDefault } of this.dirs()) {
      if (exclude.includes(name)) continue;
      if (this.limitedUntil(name, now)) continue;
      if (!this.info(dir, isDefault).loggedIn) continue;
      return name;
    }
    return null;
  }

  /** Earliest time any account frees up (for "all accounts limited" messages). */
  nextFree(now = Date.now()): number | null {
    const times = [...this.limits.values()].filter((t) => t > now);
    return times.length ? Math.min(...times) : null;
  }
}
