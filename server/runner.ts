// Sessions launched from the web UI ("managed"): each runs `claude -p` in its own git worktree on an
// office/<MMDD>-<slug>-<name> branch. Every turn ends with a commit; pushes happen after a quiet period
// or on demand, and drive the shipping truck (docs/SPEC.md 4.6).
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SessionView } from "../shared/types.ts";
import type { Floors } from "./floors.ts";
import { branchName, commitAll, createWorktree, gitInfo, push, slugify, unpushedCount } from "./gitops.ts";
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
}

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
  private worktreeBase: string;

  constructor(deps: { floors: Floors; sessions: Sessions; store: Store; home: string }) {
    this.floors = deps.floors;
    this.sessions = deps.sessions;
    this.store = deps.store;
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
    return m ? { managed: true, floor: m.floor, project: m.project, branch: m.branch } : null;
  }

  async launch(opts: { floor: string; prompt: string; mode: PermissionMode }): Promise<ManagedMeta> {
    const floor = this.floors.get(opts.floor);
    if (!floor) throw new Error("unknown floor");
    const prompt = opts.prompt.trim();
    if (!prompt) throw new Error("빈 지시는 보낼 수 없어요");
    if (!PERMISSION_MODES.includes(opts.mode)) throw new Error("unknown permission mode");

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
    const meta: ManagedMeta = { id, floor: floor.key, project: floor.name, cwd, branch, mode: opts.mode, title: prompt.split("\n")[0].slice(0, 72) };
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
    if (this.procs.has(id)) throw new Error("아직 작업 중이에요. 끝나면 다시 보내 주세요");
    if (!text.trim()) throw new Error("빈 메시지는 보낼 수 없어요");
    this.clearPushTimer(id);
    m.lastPrompt = text.trim();
    this.store.saveManaged(m);
    this.run(m, ["--resume", id], text.trim());
  }

  stop(id: string) {
    const p = this.procs.get(id);
    if (!p?.pid) throw new Error("실행 중인 작업이 없어요");
    if (process.platform === "win32") execFile("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true }, () => {});
    else {
      try {
        process.kill(-p.pid, "SIGTERM");
      } catch {
        p.kill("SIGTERM");
      }
    }
  }

  private run(m: ManagedMeta, sessionArgs: string[], prompt: string) {
    const args = ["-p", ...sessionArgs, "--output-format", "stream-json", "--verbose", "--permission-mode", m.mode];
    if (m.mode === "bypassPermissions") args.push("--dangerously-skip-permissions");
    args.push(prompt);
    const child = spawn(CLAUDE, args, {
      cwd: m.cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
    });
    this.procs.set(m.id, child);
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
            this.sessions.patch(m.id, { lastError: String(ev.result ?? ev.subtype ?? "error").slice(0, 200) });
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
      if (code && err.trim()) this.sessions.patch(m.id, { lastError: err.trim().split("\n").pop()!.slice(0, 200) });
    });
  }

  /** Turn finished (Stop hook): commit the work on the session branch and arm the auto push. */
  async afterTurn(id: string) {
    const m = this.metas.get(id);
    if (!m?.branch) return;
    const s = this.sessions.get(id);
    const subject = (m.lastPrompt ?? m.title).split("\n")[0].slice(0, 72);
    const message = `${subject}\n\nAI-Office-Session: ${s?.name ?? ""} (${id})\nAI-Office-Task: ${m.title}`;
    const r = await commitAll(m.cwd, message);
    const unpushed = await unpushedCount(m.cwd);
    if (r.blocked?.length) {
      this.sessions.patch(id, { unpushed, lastError: `비밀정보가 감지돼 커밋을 멈췄어요: ${r.blocked.join(", ")}`.slice(0, 300) });
      return;
    }
    if (r.error) this.sessions.patch(id, { unpushed, lastError: `커밋 실패: ${r.error}`.slice(0, 300) });
    else this.sessions.patch(id, { unpushed });
    if (unpushed > 0) this.armPush(id);
  }

  private clearPushTimer(id: string) {
    const t = this.pushTimers.get(id);
    if (t) clearTimeout(t);
    this.pushTimers.delete(id);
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
    if (r.ok) {
      this.sessions.patch(id, { shipping: "shipped", unpushed });
      setTimeout(() => {
        if (this.sessions.get(id)?.shipping === "shipped") this.sessions.patch(id, { shipping: "idle" });
      }, SHIPPED_SHOW_MS).unref();
    } else {
      this.sessions.patch(id, {
        shipping: "stuck", unpushed,
        lastError: `${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"}: ${r.error ?? ""}`.slice(0, 300),
      });
    }
    return r;
  }
}
