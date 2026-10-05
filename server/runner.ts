// Sessions launched from the web UI ("managed"): each runs `claude -p` in its own git worktree on an
// office/<MMDD>-<slug>-<name> branch. Every turn ends with a commit; pushes happen after a quiet period
// or on demand, and drive the shipping truck (docs/SPEC.md 4.6).
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SessionView } from "../shared/types.ts";
import type { Accounts } from "./accounts.ts";
import type { Floors } from "./floors.ts";
import type { AlertInput } from "./notify.ts";
import { branchName, commitAll, createWorktree, gitInfo, push, slugify, unpushedCount } from "./gitops.ts";
import { branchCommits, createPr, defaultBranch, dirtyFiles, findPr, mergePr, removeWorktree } from "./pr.ts";
import type { Sessions } from "./sessions.ts";
import type { Store } from "./store.ts";

export type PermissionMode = "auto" | "acceptEdits" | "bypassPermissions";
export const PERMISSION_MODES: PermissionMode[] = ["auto", "acceptEdits", "bypassPermissions"];

export interface ManagedMeta {
  id: string;
  floor: string;
  project: string;
  /** where claude runs (the worktree, or the project folder when it is not a git repo) */
  cwd: string;
  branch: string | null;
  mode: PermissionMode;
  /** first prompt (shown as the task title) */
  title: string;
  /** prompt of the current turn, used for its commit message */
  lastPrompt?: string;
  /** Claude account (config dir) the session runs on */
  account?: string;
  /** worktree + local branch removed */
  cleaned?: boolean;
}

const CONTINUE_PROMPT = "사용량 한도 때문에 Claude 계정을 바꿨어요. 하던 작업을 이어서 진행해 주세요.";

const AUTO_PUSH_MS = Number(process.env.AI_OFFICE_AUTO_PUSH_MS ?? 10 * 60_000);
const CLAUDE = process.env.AI_OFFICE_CLAUDE ?? "claude";
const SHIPPED_SHOW_MS = 8_000;
/** tool caches that must never land in a session commit (extend with AI_OFFICE_COMMIT_EXCLUDE="a/,b.log") */
const COMMIT_EXCLUDE = ["graft/", ".ignore", ".playwright-mcp/", ".claude/settings.local.json", ".DS_Store", "Thumbs.db",
  ...(process.env.AI_OFFICE_COMMIT_EXCLUDE ?? "").split(",").map((x) => x.trim()).filter(Boolean)];

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, windowsHide: true }, (err, out) => resolve(err ? "" : String(out)));
  });
}

export class Runner {
  private metas = new Map<string, ManagedMeta>();
  private procs = new Map<string, ChildProcess>();
  private pushTimers = new Map<string, NodeJS.Timeout>();
  private floors: Floors;
  private sessions: Sessions;
  private store: Store;
  private accounts: Accounts;
  private worktreeBase: string;
  /** a limit was already handled for this run (stdout result and StopFailure hook both report it) */
  private limitHandled = new Set<string>();

  /** e-mail / browser alerts (server/notify.ts) */
  alert?: (a: AlertInput) => void;
  resolveAlert?: (key: string) => void;

  /** command (+ leading args) used to run claude; tests pass a fake */
  private claude: string[];

  constructor(deps: { floors: Floors; sessions: Sessions; store: Store; accounts: Accounts; home: string; claude?: string[] }) {
    this.claude = deps.claude ?? [CLAUDE];
    this.floors = deps.floors;
    this.sessions = deps.sessions;
    this.store = deps.store;
    this.accounts = deps.accounts;
    this.worktreeBase = path.join(deps.home, "worktrees");
    for (const m of this.store.loadManaged()) this.metas.set(m.id, m as ManagedMeta);
  }

  meta(id: string): ManagedMeta | undefined {
    return this.metas.get(id);
  }

  running(id: string): boolean {
    return this.procs.has(id);
  }

  /** Fields a managed session always carries (applied when its hooks create / update it). */
  view(id: string): Partial<SessionView> | null {
    const m = this.metas.get(id);
    return m ? { managed: true, floor: m.floor, project: m.project, branch: m.branch, account: m.account ?? null } : null;
  }

  async launch(opts: { floor: string; prompt: string; mode: PermissionMode }): Promise<ManagedMeta> {
    const floor = this.floors.get(opts.floor);
    if (!floor) throw new Error("unknown floor");
    const prompt = opts.prompt.trim();
    if (!prompt) throw new Error("빈 지시는 보낼 수 없어요");
    if (!PERMISSION_MODES.includes(opts.mode)) throw new Error("unknown permission mode");

    const account = this.accounts.pickAvailable();
    if (!account) throw new Error(this.allLimitedMessage());
    const id = crypto.randomUUID();
    const s = this.sessions.ensure(id, floor.cwd);
    let cwd = floor.cwd;
    let branch: string | null = null;
    const info = await gitInfo(floor.cwd);
    if (info) {
      const existing = new Set((await git(info.root, ["branch", "--list", "--format=%(refname:short)", "office/*"]))
        .split(/\r?\n/).filter(Boolean));
      branch = branchName(new Date(), slugify(prompt), s.roman, existing);
      cwd = await createWorktree(info.root, branch, this.worktreeBase);
      await this.excludeToolCaches(cwd);
    }
    const meta: ManagedMeta = { id, floor: floor.key, project: floor.name, cwd, branch, mode: opts.mode, account,
      title: prompt.split("\n")[0].slice(0, 72) };
    this.metas.set(id, meta);
    this.store.saveManaged(meta);
    this.sessions.patch(id, { ...this.view(id)!, cwd, lastError: null });
    this.run(meta, ["--session-id", id], prompt);
    return meta;
  }

  /** Add COMMIT_EXCLUDE to the repo's local exclude file (.git/info/exclude, shared by its worktrees). */
  private async excludeToolCaches(cwd: string) {
    const common = (await git(cwd, ["rev-parse", "--git-common-dir"])).trim();
    if (!common) return;
    const file = path.join(path.resolve(cwd, common), "info", "exclude");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const lines = current.split(/\r?\n/);
    const missing = COMMIT_EXCLUDE.filter((p) => !lines.includes(p));
    if (missing.length) {
      const sep = current && !current.endsWith("\n") ? "\n" : "";
      fs.appendFileSync(file, `${sep}# AI Office: tool caches\n${missing.join("\n")}\n`);
    }
  }

  async send(id: string, text: string) {
    const m = this.metas.get(id);
    if (!m) throw new Error("웹에서 시작한 세션만 메시지를 보낼 수 있어요");
    if (m.cleaned) throw new Error("작업 폴더를 정리한 세션이에요. 새 작업으로 시작해 주세요");
    if (this.procs.has(id)) throw new Error("아직 작업 중이에요. 끝나면 다시 보내 주세요");
    if (!text.trim()) throw new Error("빈 메시지는 보낼 수 없어요");
    this.clearPushTimer(id);
    m.lastPrompt = text.trim();
    if (!m.account || this.accounts.limitedUntil(m.account)) {
      // the session's account is limited: continue on another one (or tell the user)
      const next = this.accounts.pickAvailable();
      if (!next) throw new Error(this.allLimitedMessage());
      m.account = next;
      this.sessions.patch(id, { account: next });
    }
    this.store.saveManaged(m);
    this.run(m, ["--resume", id], text.trim());
  }

  allLimitedMessage(): string {
    const t = this.accounts.nextFree();
    const at = t ? new Date(t).toTimeString().slice(0, 5) : null;
    return `쓸 수 있는 Claude 계정이 없어요 (모두 한도${at ? `, ${at}부터 가능` : ""}). 계정 추가: ai-office account add <이름>`;
  }

  /**
   * The session's account hit its usage limit. Auto mode: resume the same session on the next free
   * account. Manual mode (or nothing free): rest in the lounge until the user picks an account.
   */
  handleLimit(id: string, message?: string | null) {
    const m = this.metas.get(id);
    const s = this.sessions.get(id);
    const account = m?.account ?? s?.account ?? "default";
    const until = this.accounts.markLimited(account, message);
    if (!m || this.limitHandled.has(id)) return;
    this.limitHandled.add(id);
    const at = new Date(until).toTimeString().slice(0, 5);
    const next = this.accounts.mode === "auto" ? this.accounts.pickAvailable([account]) : null;
    const where = [`세션: ${s?.name ?? id} · ${m.project}`, `리셋 예정: ${at}`];
    if (next) this.alert?.({ kind: "limit", key: `limit:${account}`, title: `${account} 계정 한도 → ${next} 계정으로 자동 교대`, lines: where, floor: m.floor, sessionId: id });
    else if (this.accounts.mode === "manual" && this.accounts.pickAvailable([account])) {
      this.alert?.({ kind: "limit", key: `limit:${account}`, title: `${account} 계정 한도 — 수동 전환 대기`, lines: [...where, "오피스 패널에서 다른 계정을 골라 이어가세요."], floor: m.floor, sessionId: id });
    } else {
      this.alert?.({ kind: "no-account", key: "no-account", title: "사용 가능한 Claude 계정이 없어요", lines: [...where, this.allLimitedMessage()], floor: m.floor, sessionId: id });
    }
    if (next && !this.procs.has(id)) {
      m.account = next;
      this.store.saveManaged(m);
      this.sessions.patch(id, { account: next, bubble: `한도 → ${next} 계정으로 교대`, lastError: null });
      this.run(m, ["--resume", id], CONTINUE_PROMPT);
      return;
    }
    if (next) {
      // the limited run is still shutting down: switch as soon as it exits
      this.pendingSwitch.set(id, next);
      return;
    }
    this.sessions.patch(id, {
      state: "resting", zone: "lounge", bubble: "사용량 한도 도달",
      lastError: this.accounts.mode === "manual"
        ? `${account} 계정이 ${at}까지 한도예요. 패널에서 다른 계정을 골라 이어가세요.`
        : this.allLimitedMessage(),
    });
  }

  private pendingSwitch = new Map<string, string>();

  /** Continue a session on another account: managed sessions resume in place, terminal sessions are adopted. */
  /**
   * 웹에서 이어가기: take a terminal session over so the panel can send it messages. Same folder, the
   * user's own branch (no worktree), same Claude conversation (`--resume`). Nothing runs until the
   * first message. The terminal's claude should be closed first (both would write the same session).
   */
  adopt(id: string, mode: PermissionMode = "acceptEdits") {
    if (!PERMISSION_MODES.includes(mode)) throw new Error("unknown permission mode");
    if (this.metas.has(id)) throw new Error("이미 웹에서 이어가는 세션이에요");
    const s = this.sessions.get(id);
    if (!s?.cwd) throw new Error("세션을 찾을 수 없어요");
    if (s.state === "working" || s.state === "thinking" || s.state === "waiting") {
      throw new Error("터미널에서 아직 작업 중이에요. 터미널의 claude를 끝낸 뒤에 이어가 주세요");
    }
    const account = s.account && !this.accounts.limitedUntil(s.account) ? s.account : this.accounts.pickAvailable() ?? s.account ?? undefined;
    const m: ManagedMeta = { id, floor: s.floor, project: s.project, cwd: s.cwd, branch: null, mode, title: s.title ?? "터미널 세션 이어가기", account: account ?? undefined };
    this.metas.set(id, m);
    this.store.saveManaged(m);
    this.sessions.patch(id, { ...this.view(id)!, lastError: null, bubble: "웹에서 이어가요" });
    return m;
  }

  switchAccount(id: string, account: string) {
    if (this.accounts.limitedUntil(account)) throw new Error(`${account} 계정은 지금 한도예요`);
    if (!this.accounts.dirs().some((a) => a.name === account)) throw new Error("없는 계정이에요");
    if (this.procs.has(id)) throw new Error("아직 작업 중이에요. 중단한 뒤에 바꿔 주세요");
    let m = this.metas.get(id);
    if (!m) {
      const s = this.sessions.get(id);
      if (!s?.cwd) throw new Error("세션을 찾을 수 없어요");
      // adopt a terminal session: same folder, no session branch (it works on the user's branch)
      m = { id, floor: s.floor, project: s.project, cwd: s.cwd, branch: null, mode: "auto", title: "터미널 세션 인수인계" };
      this.metas.set(id, m);
    }
    m.account = account;
    this.store.saveManaged(m);
    this.sessions.patch(id, { ...this.view(id)!, lastError: null, bubble: `${account} 계정으로 이어가기` });
    this.run(m, ["--resume", id], CONTINUE_PROMPT);
  }

  stop(id: string) {
    const p = this.procs.get(id);
    if (!p?.pid) throw new Error("실행 중인 작업이 없어요");
    this.kill(p);
  }

  private kill(p: ChildProcess) {
    if (!p.pid) return;
    if (process.platform === "win32") execFile("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true }, () => {});
    else {
      try {
        process.kill(-p.pid, "SIGTERM");
      } catch {
        p.kill("SIGTERM");
      }
    }
  }

  /**
   * Clock-out: stop the running claude (if any) and wait for it to exit, and cancel the pending auto push
   * and account switch. Unlike stop() it does not mind when nothing runs. true = a process was stopped.
   */
  async halt(id: string, waitMs = 5_000): Promise<boolean> {
    this.clearPushTimer(id);
    this.pendingSwitch.delete(id);
    const p = this.procs.get(id);
    if (!p) return false;
    let timer: NodeJS.Timeout | undefined;
    const exited = new Promise<void>((resolve) => {
      p.once("exit", () => resolve());
      timer = setTimeout(resolve, waitMs);
    });
    this.kill(p);
    await exited;
    clearTimeout(timer);
    this.pendingSwitch.delete(id);
    return true;
  }

  /** commit message of a session checkpoint (Stop hook and clock-out) */
  private commitMessage(m: ManagedMeta): string {
    const s = this.sessions.get(m.id);
    const subject = (m.lastPrompt ?? m.title).split("\n")[0].slice(0, 72);
    return `${subject}\n\nAI-Office-Session: ${s?.name ?? ""} (${m.id})\nAI-Office-Task: ${m.title}`;
  }

  /** Commit what is left in the session worktree now (clock-out fix). Same secret scan as every turn. */
  async commitNow(id: string): Promise<{ committed: boolean; blocked?: string[]; error?: string }> {
    const m = this.gitMeta(id);
    const r = await commitAll(m.cwd, this.commitMessage(m));
    this.sessions.patch(id, { unpushed: await unpushedCount(m.cwd) });
    return r;
  }

  private run(m: ManagedMeta, sessionArgs: string[], prompt: string) {
    const args = ["-p", ...sessionArgs, "--output-format", "stream-json", "--verbose", "--permission-mode", m.mode];
    if (m.mode === "bypassPermissions") args.push("--dangerously-skip-permissions");
    args.push(prompt);
    const env = { ...process.env };
    const configDir = m.account ? this.accounts.configDir(m.account) : undefined;
    if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
    else delete env.CLAUDE_CONFIG_DIR;
    const [cmd, ...pre] = this.claude;
    const child = spawn(cmd, [...pre, ...args], {
      cwd: m.cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
    });
    this.procs.set(m.id, child);
    this.limitHandled.delete(m.id);
    let buf = "";
    let err = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line) as { type?: string; is_error?: boolean; result?: string; subtype?: string };
          if (ev.type === "result" && ev.is_error) {
            const text = String(ev.result ?? ev.subtype ?? "error");
            if (/usage limit|rate limit|quota|limit reached|resets?\s/i.test(text)) this.handleLimit(m.id, text);
            else this.sessions.patch(m.id, { lastError: text.slice(0, 200) });
          }
        } catch {
          // not JSON (progress noise) - ignore
        }
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (c: string) => (err = (err + c).slice(-2000)));
    child.on("error", (e) => {
      this.procs.delete(m.id);
      this.sessions.patch(m.id, { lastError: `claude 실행 실패: ${e.message}` });
    });
    child.on("exit", (code) => {
      this.procs.delete(m.id);
      const next = this.pendingSwitch.get(m.id);
      if (next) {
        this.pendingSwitch.delete(m.id);
        m.account = next;
        this.store.saveManaged(m);
        this.sessions.patch(m.id, { account: next, bubble: `한도 → ${next} 계정으로 교대`, lastError: null });
        this.run(m, ["--resume", m.id], CONTINUE_PROMPT);
        return;
      }
      if (code && err.trim()) this.sessions.patch(m.id, { lastError: err.trim().split("\n").pop()!.slice(0, 200) });
    });
  }

  /** Turn finished (Stop hook): commit the work on the session branch and arm the auto push. */
  async afterTurn(id: string) {
    const m = this.metas.get(id);
    if (!m?.branch) return;
    const s = this.sessions.get(id);
    const r = await commitAll(m.cwd, this.commitMessage(m));
    const unpushed = await unpushedCount(m.cwd);
    if (r.blocked?.length) {
      this.sessions.patch(id, { unpushed, lastError: `비밀정보가 감지돼 커밋을 멈췄어요: ${r.blocked.join(", ")}`.slice(0, 300) });
      this.alert?.({
        kind: "secret", key: `secret:${id}`, title: `비밀정보가 감지돼 커밋을 멈췄어요 (${m.project})`,
        lines: [`세션: ${s?.name ?? id} · 브랜치 ${m.branch}`, ...r.blocked.map((b) => `발견: ${b}`), "값 자체는 메일에 넣지 않았어요."], floor: m.floor, sessionId: id,
      });
      return;
    }
    if (!r.error) this.resolveAlert?.(`secret:${id}`);
    if (r.error) this.sessions.patch(id, { unpushed, lastError: `커밋 실패: ${r.error}`.slice(0, 300) });
    else this.sessions.patch(id, { unpushed });
    if (unpushed > 0) this.armPush(id);
  }

  private clearPushTimer(id: string) {
    const t = this.pushTimers.get(id);
    if (t) clearTimeout(t);
    this.pushTimers.delete(id);
  }

  /** After a restart: web sessions are not running any more; re-arm the auto push for unpushed work. */
  async restore() {
    for (const m of this.metas.values()) {
      if (!m.branch || !fs.existsSync(m.cwd)) continue;
      const unpushed = await unpushedCount(m.cwd);
      if (this.sessions.get(m.id)) this.sessions.patch(m.id, { unpushed });
      if (unpushed > 0) this.armPush(m.id);
    }
  }

  private armPush(id: string) {
    this.clearPushTimer(id);
    this.pushTimers.set(id, setTimeout(() => void this.pushNow(id).catch(() => {}), AUTO_PUSH_MS));
  }

  /** Push the session branch now (panel button or after the quiet period). */
  async pushNow(id: string) {
    const m = this.metas.get(id);
    if (!m?.branch) throw new Error("push할 세션 브랜치가 없어요");
    this.clearPushTimer(id);
    this.sessions.patch(id, { shipping: "shipping", lastError: null });
    const r = await push(m.cwd, m.branch);
    const unpushed = await unpushedCount(m.cwd);
    const s = this.sessions.get(id);
    if (r.ok) {
      this.resolveAlert?.(`push:${id}`);
      this.sessions.patch(id, { shipping: "shipped", unpushed });
      setTimeout(() => {
        if (this.sessions.get(id)?.shipping === "shipped") this.sessions.patch(id, { shipping: "idle" });
      }, SHIPPED_SHOW_MS).unref();
    } else {
      this.sessions.patch(id, {
        shipping: "stuck", unpushed,
        lastError: `${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"}: ${r.error ?? ""}`.slice(0, 300),
      });
      this.alert?.({
        kind: "push", key: `push:${id}`, title: `${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"} (${m.project})`,
        lines: [`세션: ${s?.name ?? id} · 브랜치 ${m.branch}`, `원인: ${(r.error ?? "").slice(0, 300)}`, `미push 커밋 ${unpushed}개`], floor: m.floor, sessionId: id,
      });
    }
    return r;
  }

  /** a session branch that is safe to touch: web session, git branch, not running, not cleaned */
  private gitMeta(id: string): ManagedMeta & { branch: string } {
    const m = this.metas.get(id);
    if (!m?.branch) throw new Error("세션 브랜치가 없어요");
    if (m.cleaned) throw new Error("이미 정리한 세션이에요");
    if (this.procs.has(id)) throw new Error("아직 작업 중이에요. 끝난 뒤에 해 주세요");
    return m as ManagedMeta & { branch: string };
  }

  /** re-read the PR state from GitHub (panel open, after actions) */
  async refreshPr(id: string) {
    const m = this.metas.get(id);
    if (!m?.branch || m.cleaned) return this.sessions.get(id)?.pr ?? null;
    const pr = await findPr(m.cwd, m.branch);
    this.sessions.patch(id, { pr });
    return pr;
  }

  /** push what is left, then open a PR to the default branch (title = the Korean task title) */
  async openPr(id: string) {
    const m = this.gitMeta(id);
    const existing = await findPr(m.cwd, m.branch);
    if (existing?.state === "open") {
      this.sessions.patch(id, { pr: existing });
      return existing;
    }
    if ((await unpushedCount(m.cwd)) > 0 || !(await findPr(m.cwd, m.branch))) {
      const r = await this.pushNow(id);
      if (!r.ok) throw new Error(`push가 안 돼서 PR을 만들 수 없어요: ${r.error ?? ""}`);
    }
    const base = await defaultBranch(m.cwd);
    const commits = await branchCommits(m.cwd, base);
    if (!commits.length) throw new Error(`${base}와 다른 커밋이 없어요`);
    const s = this.sessions.get(id);
    const summary = this.store.summaries(m.floor, 50).find((x) => x.sessionId === id);
    const list = (title: string, items: string[]) => (items.length ? [`### ${title}`, ...items.map((x) => `- ${x}`), ""] : []);
    const body = [
      `AI Office 세션 **${s?.name ?? ""}**의 작업입니다.`,
      "",
      `> ${m.title.split("\n")[0]}`,
      "",
      ...(summary ? [...list("한 일", summary.progress), ...list("결정사항", summary.decisions), ...list("남은 일", summary.todo)] : []),
      "### 커밋",
      ...commits.slice(0, 50).map((c) => `- ${c}`),
      "",
      `AI-Office-Session: ${s?.name ?? ""} (${id})`,
    ].join("\n");
    const title = m.title.split("\n")[0].trim().slice(0, 72) || m.branch;
    const r = await createPr(m.cwd, { branch: m.branch, base, title, body });
    if (!r.pr) throw new Error(`PR 생성 실패: ${r.error}`);
    this.sessions.patch(id, { pr: r.pr, bubble: `PR #${r.pr.number} 올림` });
    return r.pr;
  }

  /** merge the open PR (user's click), then remove the worktree and both branches */
  async merge(id: string) {
    const m = this.gitMeta(id);
    const pr = await findPr(m.cwd, m.branch);
    if (!pr || pr.state !== "open") throw new Error("열려 있는 PR이 없어요");
    if (pr.draft) throw new Error("초안(draft) PR은 병합할 수 없어요");
    if (pr.mergeable === false) throw new Error("충돌이 있어서 병합할 수 없어요. 충돌을 먼저 풀어 주세요");
    if ((await unpushedCount(m.cwd)) > 0) throw new Error("push 안 된 커밋이 있어요. 먼저 push해 주세요");
    const r = await mergePr(m.cwd, pr.number);
    if (!r.ok) {
      this.alert?.({ kind: "push", key: `merge:${id}`, title: `PR #${pr.number} 병합 실패 (${m.project})`, lines: [`원인: ${r.error ?? ""}`], floor: m.floor, sessionId: id });
      throw new Error(`병합 실패: ${r.error}`);
    }
    this.resolveAlert?.(`merge:${id}`);
    const merged = (await findPr(m.cwd, m.branch)) ?? { ...pr, state: "merged" as const };
    this.sessions.patch(id, { pr: merged, bubble: `PR #${pr.number} 병합 완료 (${r.method})` });
    const c = await this.cleanup(id, true);
    return { pr: merged, method: r.method, notes: c.notes };
  }

  /**
   * Remove the session's worktree and local branch (and the remote branch after a merge).
   * Refuses when something would be lost: uncommitted changes or commits that are not pushed.
   */
  async cleanup(id: string, merged = false) {
    const m = this.gitMeta(id);
    const floor = this.floors.get(m.floor);
    if (!floor) throw new Error("이 세션의 층(프로젝트)을 찾을 수 없어요");
    if (path.resolve(m.cwd) === path.resolve(floor.cwd)) throw new Error("프로젝트 폴더 자체는 정리하지 않아요");
    if (fs.existsSync(m.cwd)) {
      const dirty = await dirtyFiles(m.cwd);
      if (dirty.length) throw new Error(`커밋 안 된 변경이 ${dirty.length}개 있어요 (${dirty.slice(0, 3).join(", ")})`);
      if ((await unpushedCount(m.cwd)) > 0) throw new Error("push 안 된 커밋이 있어요. 먼저 push해 주세요");
    }
    const pr = merged ? null : await findPr(m.cwd, m.branch).catch(() => null);
    const deleteRemote = merged || pr?.state === "merged";
    const r = await removeWorktree(floor.cwd, m.cwd, m.branch, deleteRemote);
    if (!r.ok) throw new Error(r.error);
    this.clearPushTimer(id);
    m.cleaned = true;
    this.store.saveManaged(m);
    this.sessions.patch(id, { cleaned: true, unpushed: 0, shipping: "idle", lastError: null, bubble: `정리 완료: ${r.notes.join(", ")}` });
    return r;
  }

}
