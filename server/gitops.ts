// git automation: project keys, session branches, worktrees, checkpoint commits with a secret scan, safe push.
import { execFile } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ChangedFile } from "../shared/types.ts";

const execFileP = promisify(execFile);

export interface GitInfo { root: string; remote: string | null; branch: string | null }

interface GitResult { code: number; stdout: string; stderr: string }

/** Run git without a shell. Never throws; a non-zero exit (or spawn failure) is reported in `code`. */
async function git(cwd: string, args: string[]): Promise<GitResult> {
  try {
    const { stdout, stderr } = await execFileP("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof err.code === "number" ? err.code : -1,
      stdout: err.stdout ?? "",
      stderr: err.stderr || err.message || "",
    };
  }
}

const errText = (r: GitResult) => (r.stderr || r.stdout).trim();

/** null when cwd is not inside a git repo */
export async function gitInfo(cwd: string): Promise<GitInfo | null> {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0 || !top.stdout.trim()) return null;
  const root = path.resolve(top.stdout.trim());
  const remote = await git(root, ["remote", "get-url", "origin"]);
  const branch = await git(root, ["branch", "--show-current"]);
  return {
    root,
    remote: remote.code === 0 && remote.stdout.trim() ? remote.stdout.trim() : null,
    branch: branch.code === 0 && branch.stdout.trim() ? branch.stdout.trim() : null,
  };
}

/** Forward slashes, lower-cased drive letter, no trailing slash. */
function normPath(p: string): string {
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[A-Za-z]:/.test(s)) s = s[0].toLowerCase() + s.slice(1);
  return s;
}

function normRemote(url: string): string {
  let s = url.trim();
  // local path remote (C:\x\repo.git, /srv/repo.git, file:///...)
  if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\/\/?/i, "/").replace(/^\/([A-Za-z]:)/, "$1");
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith("/") || s.startsWith("\\")) {
    return normPath(s).replace(/\.git$/i, "");
  }
  const proto = /^[a-z][a-z0-9+.-]*:\/\//i;
  if (proto.test(s)) {
    s = s.replace(proto, "");
  } else {
    // scp-like: [user@]host:owner/repo (host longer than one char, so not a drive letter)
    const m = /^(?:[^@/\\]+@)?([^:/\\]{2,}):(.+)$/.exec(s);
    if (m) s = `${m[1]}/${m[2].replace(/^\/+/, "")}`;
  }
  s = s.replace(/^[^@/]+@/, ""); // user@ / user:pass@
  s = s.replace(/^([^/:]+):\d+(?=\/)/, "$1"); // port
  s = s.replace(/\/+$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  return s.toLowerCase();
}

/** Stable key for "the same project on any PC": normalized remote, else the repo root path. */
export function projectKey(info: GitInfo | null, cwd: string): string {
  if (info?.remote) return normRemote(info.remote);
  return normPath(info?.root ?? path.resolve(cwd));
}

const STOPWORDS = new Set([
  "a", "an", "the", "please", "pls", "to", "of", "for", "and", "or", "in", "on", "at", "with", "is", "are",
  "be", "this", "that", "it", "me", "my", "i", "we", "can", "could", "you", "your", "let", "lets", "some",
]);

/** 2–4 lowercase ASCII words in kebab-case from free text (Korean text yields no ASCII words → "task"). Max 30 chars. */
export function slugify(text: string): string {
  const all = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const kept = all.filter((w) => !STOPWORDS.has(w));
  const words = (kept.length ? kept : all).slice(0, 4);
  let out = "";
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > 30) break;
    out = next;
  }
  if (!out && words.length) out = words[0].slice(0, 30);
  return out || "task";
}

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");

/** office/<MMDD>-<slug>-<roman>, total length <= 50, dedupe against `existing` by appending -2, -3 ... */
export function branchName(date: Date, slug: string, roman: string, existing: Set<string>): string {
  const mmdd = String(date.getMonth() + 1).padStart(2, "0") + String(date.getDate()).padStart(2, "0");
  const prefix = `office/${mmdd}-`;
  const tail = clean(roman).slice(0, 16);
  const body = clean(slug) || "task";
  for (let n = 1; ; n++) {
    const suffix = (tail ? `-${tail}` : "") + (n > 1 ? `-${n}` : "");
    const room = 50 - prefix.length - suffix.length;
    const s = body.slice(0, Math.max(room, 1)).replace(/-+$/, "") || "task";
    const name = `${prefix}${s}${suffix}`;
    if (!existing.has(name)) return name;
  }
}

/** git worktree add -b <branch> <dir> HEAD; returns the dir. */
export async function createWorktree(repoRoot: string, branch: string, baseDir: string): Promise<string> {
  const repoName = path.basename(path.resolve(repoRoot));
  const dir = path.join(baseDir, `${repoName}--${branch.replace(/\//g, "-")}`);
  await mkdir(baseDir, { recursive: true });
  const r = await git(repoRoot, ["worktree", "add", "-b", branch, dir, "HEAD"]);
  if (r.code !== 0) throw new Error(`git worktree add failed: ${errText(r)}`);
  return dir;
}

const LINE_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/, "private key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key id"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}/, "GitHub token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic API key"],
  [/\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/, "OpenAI-style API key"],
  [/\bxox[bp]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/(api[_-]?key|secret|password|token)\s*[:=]\s*["'][^"']{12,}["']/i, "hard-coded secret"],
];

/** .env and .env.* (template variants like .env.example are allowed). */
function isEnvFile(file: string): boolean {
  const base = file.split("/").pop() ?? file;
  if (base !== ".env" && !base.startsWith(".env.")) return false;
  return !/\.(example|sample|template|dist|defaults?)$/i.test(base);
}

/** Scan the STAGED diff (added lines only) and staged file names for secrets. Never includes the secret value. */
export async function scanSecrets(cwd: string, paths: string[] = []): Promise<string[]> {
  const findings: string[] = [];
  const only = paths.length ? ["--", ...paths] : [];
  const names = await git(cwd, ["-c", "core.quotePath=false", "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z", ...only]);
  for (const f of names.stdout.split("\0").filter(Boolean)) {
    if (isEnvFile(f)) findings.push(`${f}: env file`);
  }
  const diff = await git(cwd, ["-c", "core.quotePath=false", "diff", "--cached", "-U0", "--no-color", "--no-ext-diff", "--diff-filter=ACMR", ...only]);
  let file = "";
  let line = 0;
  for (const raw of diff.stdout.split("\n")) {
    const l = raw.replace(/\r$/, "");
    if (l.startsWith("+++ ")) {
      file = l.slice(4).replace(/^b\//, "");
      continue;
    }
    if (l.startsWith("--- ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (l.startsWith("+")) {
      const text = l.slice(1);
      for (const [re, label] of LINE_PATTERNS) {
        if (re.test(text)) {
          findings.push(`${file}:${line}: ${label}`);
          break;
        }
      }
      line++;
    }
  }
  return findings;
}

/** git add -A, secret scan, commit (hooks run). Blocked findings leave nothing staged. */
export async function commitAll(cwd: string, message: string): Promise<{ committed: boolean; sha?: string; blocked?: string[]; error?: string }> {
  const add = await git(cwd, ["add", "-A"]);
  if (add.code !== 0) return { committed: false, error: errText(add) };
  const blocked = await scanSecrets(cwd);
  if (blocked.length) {
    await git(cwd, ["reset", "-q"]);
    return { committed: false, blocked };
  }
  const staged = await git(cwd, ["diff", "--cached", "--quiet"]);
  if (staged.code === 0) return { committed: false };
  const commit = await git(cwd, ["commit", "-q", "-m", message]);
  if (commit.code !== 0) return { committed: false, error: errText(commit) };
  const sha = await git(cwd, ["rev-parse", "HEAD"]);
  return { committed: true, sha: sha.stdout.trim() };
}

async function rebaseInProgress(cwd: string): Promise<boolean> {
  for (const p of ["rebase-merge", "rebase-apply"]) {
    const r = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", p]);
    if (r.code !== 0) continue;
    const dir = r.stdout.trim();
    try {
      await stat(dir);
      return true;
    } catch { /* not there */ }
  }
  return false;
}

/** Never force. With upstream: pull --rebase then push (abort on conflict). Without: push -u origin <branch>. */
export async function push(cwd: string, branch: string): Promise<{ ok: boolean; conflict?: boolean; error?: string }> {
  const remote = await git(cwd, ["config", "--get", `branch.${branch}.remote`]);
  const merge = await git(cwd, ["config", "--get", `branch.${branch}.merge`]);
  if (remote.code !== 0 || merge.code !== 0) {
    const r = await git(cwd, ["push", "-u", "origin", branch]);
    return r.code === 0 ? { ok: true } : { ok: false, error: errText(r) };
  }
  const pull = await git(cwd, ["pull", "--rebase", "--no-edit"]);
  if (pull.code !== 0) {
    if (await rebaseInProgress(cwd)) {
      await git(cwd, ["rebase", "--abort"]);
      return { ok: false, conflict: true, error: errText(pull) };
    }
    return { ok: false, error: errText(pull) };
  }
  const r = await git(cwd, ["push", remote.stdout.trim(), `${branch}:${merge.stdout.trim()}`]);
  return r.code === 0 ? { ok: true } : { ok: false, error: errText(r) };
}

/** Commits not pushed yet. 0 when not a repo. */
export async function unpushedCount(cwd: string): Promise<number> {
  const up = await git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const r = up.code === 0
    ? await git(cwd, ["rev-list", "--count", "@{u}..HEAD"])
    : await git(cwd, ["rev-list", "--count", "HEAD", "--not", "--remotes"]);
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isFinite(n) ? n : 0;
}

// ---------------------------------------------------------------- commit / push from the web panel



/** Uncommitted changes of a working folder (tracked + untracked, ignored files left out). */
export async function changedFiles(cwd: string): Promise<ChangedFile[]> {
  const r = await git(cwd, ["-c", "core.quotePath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (r.code !== 0) return [];
  const out: ChangedFile[] = [];
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const x = e[0];
    const y = e[1];
    const file = e.slice(3);
    if (x === "R" || x === "C") i++; // the old name follows
    const kind = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D") ? "충돌"
      : x === "?" ? "새 파일" : x === "D" || y === "D" ? "삭제" : x === "R" ? "이름 바꿈" : x === "A" ? "새 파일" : "수정";
    out.push({ path: file, kind, staged: x !== " " && x !== "?" });
  }
  return out;
}

/**
 * Commit only `files` (what the user ticked), with the secret scan. Other changes - also ones the user
 * staged by hand - are left as they were. Nothing is committed when a secret is found.
 */
export async function commitFiles(cwd: string, files: string[], message: string): Promise<{ committed: boolean; sha?: string; blocked?: string[]; error?: string }> {
  if (!files.length) return { committed: false, error: "커밋할 파일을 골라 주세요" };
  if (!message.trim()) return { committed: false, error: "커밋 메시지를 써 주세요" };
  const before = new Set((await git(cwd, ["-c", "core.quotePath=false", "diff", "--cached", "--name-only", "-z"])).stdout.split("\0").filter(Boolean));
  const add = await git(cwd, ["add", "-A", "--", ...files]);
  if (add.code !== 0) return { committed: false, error: errText(add) };
  const blocked = await scanSecrets(cwd, files);
  if (blocked.length) {
    // undo only our own staging; what the user had staged stays staged
    const ours = files.filter((f) => !before.has(f));
    if (ours.length) await git(cwd, ["reset", "-q", "--", ...ours]);
    return { committed: false, blocked };
  }
  const commit = await git(cwd, ["commit", "-q", "-m", message.trim(), "--", ...files]);
  if (commit.code !== 0) return { committed: false, error: errText(commit) };
  const sha = await git(cwd, ["rev-parse", "--short", "HEAD"]);
  return { committed: true, sha: sha.stdout.trim() };
}

/** branch checked out in `cwd` (null when detached / not a repo) */
export async function currentBranch(cwd: string): Promise<string | null> {
  const r = await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/**
 * Push the checked-out branch of a folder the user works in (terminal sessions). Never forces and never
 * rebases the user's working copy: when the remote is ahead the push is refused and the user pulls.
 */
export async function pushCurrent(cwd: string): Promise<{ ok: boolean; behind?: boolean; error?: string }> {
  const branch = await currentBranch(cwd);
  if (!branch) return { ok: false, error: "브랜치가 아닌 상태(detached HEAD)라 push할 수 없어요" };
  const up = await git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const r = up.code === 0 ? await git(cwd, ["push"]) : await git(cwd, ["push", "-u", "origin", branch]);
  if (r.code === 0) return { ok: true };
  const text = errText(r);
  const behind = /rejected|fetch first|non-fast-forward/i.test(text);
  return { ok: false, behind, error: behind ? "원격에 새 커밋이 있어요. 터미널에서 git pull 후 다시 push해 주세요" : text };
}

/** full sha of HEAD (null when not a repo / no commit yet) */
export async function headSha(cwd: string): Promise<string | null> {
  const r = await git(cwd, ["rev-parse", "HEAD"]);
  return r.code === 0 ? r.stdout.trim() || null : null;
}

/** commits of the checked-out branch that are not pushed yet (full shas, newest first) */
export async function unpushedShas(cwd: string): Promise<string[]> {
  const up = await git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const r = up.code === 0 ? await git(cwd, ["rev-list", "@{u}..HEAD"]) : await git(cwd, ["rev-list", "HEAD", "--not", "--remotes"]);
  return r.code === 0 ? r.stdout.split("\n").map((x) => x.trim()).filter(Boolean) : [];
}
