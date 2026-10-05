// Pull requests for session branches (GitHub, via the gh CLI the user logged in once) and
// clean-up of a session's worktree. Merging and removal only happen on the user's click.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import type { PrView } from "../shared/types.ts";

const execFileP = promisify(execFile);

interface Result { code: number; stdout: string; stderr: string }

async function run(cmd: string[], cwd: string, args: string[]): Promise<Result> {
  try {
    const { stdout, stderr } = await execFileP(cmd[0], [...cmd.slice(1), ...args], {
      cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    return { code: typeof err.code === "number" ? err.code : -1, stdout: err.stdout ?? "", stderr: err.stderr || err.message || "" };
  }
}

/** commands (+ leading args), replaceable in tests */
export const bin = { git: ["git"], gh: [process.env.AI_OFFICE_GH ?? "gh"] };
const git = (cwd: string, args: string[]) => run(bin.git, cwd, args);
const gh = (cwd: string, args: string[]) => run(bin.gh, cwd, args);
const errText = (r: Result) => (r.stderr || r.stdout).trim().split("\n").slice(-3).join(" ");

/** main / master / ...: GitHub's default branch, else origin/HEAD, else "main" */
export async function defaultBranch(cwd: string): Promise<string> {
  const r = await gh(cwd, ["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"]);
  if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  const h = await git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return h.code === 0 && h.stdout.trim() ? h.stdout.trim().replace(/^origin\//, "") : "main";
}

/** newest PR whose head is this branch (any state), null when none */
export async function findPr(cwd: string, branch: string): Promise<PrView | null> {
  const r = await gh(cwd, ["pr", "list", "--head", branch, "--state", "all", "--limit", "1",
    "--json", "number,url,state,title,mergeable,isDraft,baseRefName"]);
  if (r.code !== 0) return null;
  const [p] = JSON.parse(r.stdout || "[]") as { number: number; url: string; state: string; title: string; mergeable: string; isDraft: boolean; baseRefName: string }[];
  if (!p) return null;
  return {
    number: p.number, url: p.url, title: p.title, base: p.baseRefName, draft: p.isDraft,
    state: p.state === "MERGED" ? "merged" : p.state === "CLOSED" ? "closed" : "open",
    mergeable: p.mergeable === "MERGEABLE" ? true : p.mergeable === "CONFLICTING" ? false : null,
  };
}

/** commits of the branch that are not on the base yet (for the PR body) */
export async function branchCommits(cwd: string, base: string): Promise<string[]> {
  await git(cwd, ["fetch", "-q", "origin", base]);
  const r = await git(cwd, ["log", "--no-merges", "--format=%h %s", `origin/${base}..HEAD`]);
  return r.code === 0 ? r.stdout.trim().split("\n").filter(Boolean) : [];
}

export async function createPr(cwd: string, o: { branch: string; base: string; title: string; body: string }): Promise<{ pr?: PrView; error?: string }> {
  const r = await gh(cwd, ["pr", "create", "--head", o.branch, "--base", o.base, "--title", o.title, "--body", o.body]);
  if (r.code !== 0) return { error: errText(r) || "gh pr create 실패" };
  const pr = await findPr(cwd, o.branch);
  return pr ? { pr } : { error: "PR은 만들었지만 다시 읽지 못했어요" };
}

/** squash when the repo allows it (one commit per session on main), else merge, else rebase. Never deletes branches here. */
export async function mergePr(cwd: string, number: number): Promise<{ ok: boolean; method?: string; error?: string }> {
  const s = await gh(cwd, ["repo", "view", "--json", "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"]);
  const allowed = s.code === 0 ? (JSON.parse(s.stdout) as Record<string, boolean>) : { squashMergeAllowed: true };
  const method = allowed.squashMergeAllowed ? "squash" : allowed.mergeCommitAllowed ? "merge" : allowed.rebaseMergeAllowed ? "rebase" : "squash";
  const r = await gh(cwd, ["pr", "merge", String(number), `--${method}`]);
  return r.code === 0 ? { ok: true, method } : { ok: false, method, error: errText(r) || "gh pr merge 실패" };
}

/** uncommitted changes in the worktree (would be lost by removing it) */
export async function dirtyFiles(cwd: string): Promise<string[]> {
  const r = await git(cwd, ["status", "--porcelain"]);
  return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}

/**
 * Remove a session's worktree and its local branch. The caller has checked that nothing is lost
 * (no uncommitted changes, everything pushed). `deleteRemote` only after the PR was merged.
 */
export async function removeWorktree(repoRoot: string, worktree: string, branch: string, deleteRemote: boolean): Promise<{ ok: boolean; error?: string; notes: string[] }> {
  const notes: string[] = [];
  if (fs.existsSync(worktree)) {
    const r = await git(repoRoot, ["worktree", "remove", worktree]);
    if (r.code !== 0) return { ok: false, error: `worktree 삭제 실패: ${errText(r)}`, notes };
    notes.push("작업 폴더 삭제");
  }
  await git(repoRoot, ["worktree", "prune"]);
  const b = await git(repoRoot, ["branch", "-D", branch]);
  if (b.code === 0) notes.push("로컬 브랜치 삭제");
  if (deleteRemote) {
    const p = await git(repoRoot, ["push", "origin", "--delete", branch]);
    notes.push(p.code === 0 ? "원격 브랜치 삭제" : "원격 브랜치는 이미 없음");
  }
  return { ok: true, notes };
}
