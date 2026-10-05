// "퇴근하기" (clock out): before a farmer leaves, check that its work is committed, pushed and written to
// Notion. Web sessions get those fixed on request (commit with the secret scan, push, send the Notion
// entry); terminal sessions work in the user's own checkout, so they are only reported, never touched.
// Clocking out ends the session in the office (the farmer leaves by the elevator); its record stays,
// so `claude --resume` brings it back later.
//
// The same checks feed the "next things to do" over a farmer whose turn finished (todos): read the answer,
// commit, push, write to Notion, each with a one-click button where the office may do it.
import fs from "node:fs";
import path from "node:path";
import type { CheckoutItem, CheckoutResult, NotionEntry, SessionState, TodoItem } from "../shared/types.ts";
import { changedFiles, gitInfo, unpushedCount, unpushedShas } from "./gitops.ts";
import type { Memory } from "./memory.ts";
import type { Notion } from "./notion.ts";
import { dirtyFiles } from "./pr.ts";
import type { Runner } from "./runner.ts";
import type { Sessions } from "./sessions.ts";
import type { Store } from "./store.ts";
import { readTranscript } from "./transcripts.ts";

const OPEN: NotionEntry["status"][] = ["pending", "sending", "fallback"];
const TERMINAL_NOTE = "터미널 세션은 오피스에서 끌 수 없어요. 터미널 창의 claude는 직접 종료해 주세요.";
/** porcelain lines ("?? path") or plain paths -> "a, b, c …" */
const list = (files: string[], porcelain = true) =>
  files.slice(0, 3).map((f) => (porcelain ? f.slice(3).trim() || f.trim() : f)).join(", ") + (files.length > 3 ? " …" : "");

/** no to-dos while the farmer is busy (or gone) */
const NO_TODOS = new Set<SessionState>(["thinking", "working", "waiting", "ended"]);
/** terminal sessions: the office never touches their checkout, so the user hands this to claude */
const ASK: Partial<Record<TodoItem["key"], string>> = {
  commit: "지금까지 바뀐 파일을 확인하고, 비밀정보가 없으면 알맞은 메시지로 커밋해줘.",
  push: "커밋한 내용을 원격 저장소로 push해줘.",
};
const ACTION: Record<CheckoutItem["key"], string> = { commit: "커밋하기", push: "push하기", notion: "노션에 기록" };
const TAIL_BYTES = 256 * 1024;

/** Preview of the newest answer in a transcript (only the tail of the file is read). */
export function lastAnswer(file: string | null | undefined, max = 280): string | null {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const size = fs.statSync(file).size;
    // starting mid-file: the cut first line is not valid JSON and is skipped
    const { messages } = readTranscript(file, Math.max(0, size - TAIL_BYTES));
    const m = [...messages].reverse().find((x) => x.role === "assistant" && x.text);
    if (!m) return null;
    const t = m.text.replace(/\s+/g, " ").trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  } catch {
    return null;
  }
}

/** where the session works and whether the office may commit / push there */
interface Place { cwd: string | null; managed: boolean; cleaned: boolean }

export class Checkout {
  private runner: Runner;
  private sessions: Sessions;
  private memory: Pick<Memory, "summarize" | "cancel">;
  private notion: Pick<Notion, "projectOf" | "entries" | "send" | "mode">;
  private store: Pick<Store, "summaries" | "getSetting" | "setSetting">;
  private busy = new Set<string>();
  /** sessions whose last turn finished and whose answer was not acknowledged yet */
  private unread = new Set<string>();
  /** newest refreshTodos call per session (an older, slower one must not overwrite it) */
  private todoSeq = new Map<string, number>();

  constructor(deps: {
    runner: Runner; sessions: Sessions; store: Pick<Store, "summaries" | "getSetting" | "setSetting">;
    memory: Pick<Memory, "summarize" | "cancel">; notion: Pick<Notion, "projectOf" | "entries" | "send" | "mode">;
  }) {
    this.runner = deps.runner;
    this.sessions = deps.sessions;
    this.memory = deps.memory;
    this.notion = deps.notion;
    this.store = deps.store;
  }

  private place(id: string): Place {
    const m = this.runner.meta(id);
    // a branch of its own = a worktree the office made; otherwise (adopted terminal session, plain folder) report only
    if (m) return { cwd: m.cwd, managed: !!m.branch, cleaned: !!m.cleaned };
    return { cwd: this.sessions.get(id)?.cwd || null, managed: false, cleaned: false };
  }

  private session(id: string) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("세션을 찾을 수 없어요");
    return s;
  }

  /** The checklist only (GET). Makes a summary of the newest work first so the Notion item is up to date. */
  async check(id: string): Promise<CheckoutResult> {
    this.session(id);
    return { items: await this.items(id, true), clockedOut: false };
  }

  /** Check, fix when asked, and clock out when everything passes (or `force`). */
  async run(id: string, opts: { fix?: boolean; force?: boolean; notion?: boolean } = {}): Promise<CheckoutResult> {
    this.session(id);
    if (this.busy.has(id)) throw new Error("이미 퇴근 준비 중이에요");
    this.busy.add(id);
    try {
      const p = this.place(id);
      // leaving anyway / fixing: stop the running turn first so nothing changes under the commit
      if (p.managed && (opts.fix || opts.force)) await this.runner.halt(id);
      let items = await this.items(id, true);
      const fixed: string[] = [];
      if (opts.fix && items.some((i) => !i.ok && i.fixable)) {
        const r = await this.fix(id, items, opts.notion !== false);
        fixed.push(...r.done);
        items = (await this.items(id, false)).map((i) => {
          const problem = r.problems[i.key];
          return problem && !i.ok ? { ...i, detail: problem, fixable: false } : i;
        });
      }
      const passed = items.every((i) => i.ok || i.na);
      if (!passed && !opts.force) return { items, clockedOut: false, fixed };
      const note = await this.clockOut(id);
      return { items, clockedOut: true, fixed, ...(note ? { note } : {}) };
    } finally {
      this.busy.delete(id);
    }
  }

  /** End the session in the office. Web sessions: the running claude is stopped, the auto push cancelled. */
  async clockOut(id: string): Promise<string | undefined> {
    const managed = !!this.runner.meta(id);
    if (managed) await this.runner.halt(id);
    this.sessions.end(id);
    return managed ? undefined : TERMINAL_NOTE;
  }

  // ---- next things to do (shown over the farmer) ----

  /** a turn finished (Stop): its answer waits to be read */
  turnEnded(id: string) {
    this.unread.add(id);
  }

  /** a new prompt: the previous answer was read */
  turnStarted(id: string) {
    this.unread.delete(id);
  }

  /** What the user should do next for this session. Empty while it works (no git calls then). */
  async todos(id: string): Promise<TodoItem[]> {
    const s = this.sessions.get(id);
    if (!s || NO_TODOS.has(s.state)) return [];
    const out: TodoItem[] = [];
    if (this.unread.has(id) && s.state === "done") {
      out.push({ key: "reply", detail: lastAnswer(s.transcript) ?? "답변이 끝났어요. 확인해 주세요.", action: null });
    }
    const checks = [...(await this.gitItems(this.place(id), id)), await this.notionItem(id, false)];
    for (const i of checks) {
      if (i.ok || i.na) continue;
      const ask = i.fixable ? undefined : ASK[i.key];
      out.push({ key: i.key, detail: i.detail, action: i.fixable ? ACTION[i.key] : null, ...(ask ? { ask } : {}) });
    }
    return out;
  }

  /** Recompute the to-dos and put them on the session when they changed. */
  async refreshTodos(id: string): Promise<void> {
    const seq = (this.todoSeq.get(id) ?? 0) + 1;
    this.todoSeq.set(id, seq);
    let todos: TodoItem[] = [];
    try {
      todos = await this.todos(id);
    } catch (e) {
      console.warn(`[ai-office] to-dos of ${id} failed: ${e}`);
    }
    const s = this.sessions.get(id);
    if (!s || this.todoSeq.get(id) !== seq) return;
    if (JSON.stringify(s.todos ?? []) !== JSON.stringify(todos)) this.sessions.patch(id, { todos });
  }

  /** The one-click button of a to-do. Terminal sessions' git is never touched (they get a request to copy). */
  async doTodo(id: string, key: TodoItem["key"]): Promise<{ message: string }> {
    const s = this.session(id);
    if (this.busy.has(id)) throw new Error("퇴근 준비 중이에요. 잠시 뒤에 다시 해 주세요");
    this.busy.add(id);
    let message: string;
    try {
      if (key === "reply") {
        this.unread.delete(id);
        message = "확인했어요";
      } else if (key === "notion") {
        const ids = this.openEntries(id, s.floor).filter((e) => e.status !== "sending").map((e) => e.id);
        if (!ids.length) message = "보낼 기록이 없어요";
        else {
          const r = await this.notion.send(ids);
          message = r.sent ? `노션에 ${r.sent}건 기록했어요` : r.fallback ? `노션 전송 실패: ${r.fallback}건은 주간업무_전달.md에 남겼어요` : "기록하지 못했어요";
        }
      } else {
        if (!this.place(id).managed) throw new Error("터미널 세션의 git은 오피스가 건드리지 않아요. 요청문을 복사해 claude에게 맡겨 주세요");
        if (NO_TODOS.has(s.state)) throw new Error("작업이 끝난 뒤에 할 수 있어요");
        if (key === "commit") {
          const r = await this.runner.commitNow(id);
          if (r.blocked?.length) throw new Error(`비밀정보가 감지돼 커밋하지 않았어요: ${r.blocked.join(", ")}`.slice(0, 400));
          if (r.error) throw new Error(`커밋 실패: ${r.error}`.slice(0, 400));
          message = r.committed ? "커밋했어요" : "커밋할 변경이 없어요";
        } else {
          const r = await this.runner.pushNow(id);
          if (!r.ok) throw new Error(`${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"}: ${r.error ?? ""}`.slice(0, 400));
          message = "push했어요";
        }
      }
    } finally {
      this.busy.delete(id);
      await this.refreshTodos(id);
    }
    return { message };
  }

  private async items(id: string, summarize: boolean): Promise<CheckoutItem[]> {
    const p = this.place(id);
    const git = await this.gitItems(p, id);
    return [...git, await this.notionItem(id, summarize)];
  }

  // ---- what a terminal session did itself (several sessions may share one folder) ----

  private own(id: string): { files: string[]; commits: string[] } {
    try {
      return JSON.parse(this.store.getSetting(`own:${id}`) ?? "") as { files: string[]; commits: string[] };
    } catch {
      return { files: [], commits: [] };
    }
  }

  private saveOwn(id: string, o: { files: string[]; commits: string[] }) {
    this.store.setSetting(`own:${id}`, JSON.stringify({ files: o.files.slice(-500), commits: o.commits.slice(-200) }));
  }

  /** a file the session edited (Edit / Write / NotebookEdit) */
  touch(id: string, file: string) {
    const o = this.own(id);
    const k = normPath(file);
    if (o.files.includes(k)) return;
    o.files.push(k);
    this.saveOwn(id, o);
  }

  /** a commit the session made (its own `git commit`, or the panel's commit card) */
  ownCommit(id: string, sha: string) {
    const o = this.own(id);
    if (o.commits.some((c) => c.startsWith(sha) || sha.startsWith(c))) return;
    o.commits.push(sha);
    this.saveOwn(id, o);
  }

  /**
   * Commit / push items. A web session owns its worktree: everything there counts. A terminal session
   * shares the user's folder with others: only the files it edited and the commits it made count, and
   * the office's own memory files (.office/) never do.
   */
  private async gitItems(p: Place, id: string): Promise<CheckoutItem[]> {
    const na = (detail: string): CheckoutItem[] => [
      { key: "commit", ok: true, na: true, detail, fixable: false },
      { key: "push", ok: true, na: true, detail, fixable: false },
    ];
    if (p.cleaned) return na("작업 폴더를 정리한 세션이에요 (해당 없음)");
    const info = p.cwd && fs.existsSync(p.cwd) ? await gitInfo(p.cwd) : null;
    if (!p.cwd || !info) return na("git 저장소가 아니에요 (해당 없음)");
    if (!p.managed) return this.ownGitItems(p.cwd, info.root, id);
    const dirty = await dirtyFiles(p.cwd);
    const unpushed = await unpushedCount(p.cwd);
    const commit: CheckoutItem = dirty.length
      ? { key: "commit", ok: false, fixable: p.managed,
        detail: `커밋 안 된 변경 ${dirty.length}개 (${list(dirty)})${p.managed ? "" : " · 터미널 세션이라 직접 커밋해 주세요"}` }
      : { key: "commit", ok: true, fixable: false, detail: "커밋 안 된 변경 없음" };
    const push: CheckoutItem = unpushed
      ? { key: "push", ok: false, fixable: p.managed,
        detail: `push 안 된 커밋 ${unpushed}개${p.managed ? "" : " · 터미널 세션이라 직접 push해 주세요"}` }
      : { key: "push", ok: true, fixable: false, detail: "모두 push됨" };
    return [commit, push];
  }

  private async ownGitItems(cwd: string, root: string, id: string): Promise<CheckoutItem[]> {
    const own = this.own(id);
    const touched = new Set(own.files);
    const changed = (await changedFiles(cwd)).filter((f) => !f.path.startsWith(".office/"));
    const mine = changed.filter((f) => touched.has(normPath(path.join(root, f.path)))).map((f) => f.path);
    const others = changed.length - mine.length;
    const note = others ? ` · 다른 세션·직접 바꾼 파일 ${others}개는 빼고 셌어요` : "";
    const commit: CheckoutItem = mine.length
      ? { key: "commit", ok: false, fixable: false, detail: `이 세션이 바꾸고 커밋 안 한 파일 ${mine.length}개 (${list(mine, false)}) · 터미널 세션이라 직접 커밋해 주세요${note}` }
      : { key: "commit", ok: true, fixable: false, detail: `이 세션이 바꾼 파일은 모두 커밋됨${note}` };
    const unpushed = (await unpushedShas(cwd)).filter((sha) => own.commits.some((c) => sha.startsWith(c) || c.startsWith(sha)));
    const push: CheckoutItem = unpushed.length
      ? { key: "push", ok: false, fixable: false, detail: `이 세션이 만든 커밋 중 push 안 된 것 ${unpushed.length}개 · 터미널 세션이라 직접 push해 주세요` }
      : { key: "push", ok: true, fixable: false, detail: "이 세션의 커밋은 모두 push됨" };
    return [commit, push];
  }

  /** ids of this session's Notion entries waiting to be sent (for the approval pop-up) */
  openNotion(id: string): string[] {
    const s = this.sessions.get(id);
    return s ? this.openEntries(id, s.floor).filter((e) => e.status !== "sending").map((e) => e.id) : [];
  }

  /** "전체 퇴근 준비": the checklist of every session in the office (summaries are made first, a few at a time) */
  async checkAll(): Promise<{ id: string; name: string; project: string; title: string | null; managed: boolean; items: CheckoutItem[] }[]> {
    const list = this.sessions.list().filter((s) => s.state !== "ended");
    const out: { id: string; name: string; project: string; title: string | null; managed: boolean; items: CheckoutItem[] }[] = [];
    for (let i = 0; i < list.length; i += 3) {
      const rows = await Promise.all(list.slice(i, i + 3).map(async (s) => {
        let items: CheckoutItem[];
        try {
          items = await this.items(s.id, true);
        } catch (e) {
          items = [{ key: "commit", ok: false, fixable: false, detail: `확인 실패: ${e instanceof Error ? e.message : e}` }];
        }
        return { id: s.id, name: s.name, project: s.project, title: s.title ?? null, managed: this.place(s.id).managed, items };
      }));
      out.push(...rows);
    }
    return out;
  }

  /** this session's Notion entries that have not reached Notion yet */
  private openEntries(id: string, floor: string): NotionEntry[] {
    const mine = new Set(this.store.summaries(floor, 200).filter((x) => x.sessionId === id).map((x) => x.id));
    return this.notion.entries(200).filter((e) => (e.sessionId === id || mine.has(e.id)) && OPEN.includes(e.status));
  }

  private async notionItem(id: string, summarize: boolean): Promise<CheckoutItem> {
    const s = this.session(id);
    const na = (detail: string): CheckoutItem => ({ key: "notion", ok: true, na: true, detail, fixable: false });
    if (this.notion.mode === "off") return na("노션 기록이 꺼져 있어요 (해당 없음)");
    if (!this.notion.projectOf(s.floor)) return na("이 층은 노션 프로젝트와 연결되지 않았어요 (해당 없음)");
    if (summarize) {
      this.memory.cancel(id); // summarize now instead of after the quiet period
      try {
        await this.memory.summarize(id);
      } catch (e) {
        console.warn(`[ai-office] clock-out summary failed for ${id}: ${e}`);
      }
    }
    const open = this.openEntries(id, s.floor);
    if (!open.length) return { key: "notion", ok: true, fixable: false, detail: "노션에 남길 기록을 모두 보냈어요" };
    const sending = open.filter((e) => e.status === "sending").length;
    const fallback = open.filter((e) => e.status === "fallback").length;
    const detail = [
      `노션에 안 보낸 기록 ${open.length}건`,
      sending ? `${sending}건 보내는 중` : "",
      fallback ? `${fallback}건은 전송 실패로 주간업무_전달.md에 남김` : "",
    ].filter(Boolean).join(" · ");
    return { key: "notion", ok: false, fixable: open.length > sending, detail };
  }

  /**
   * Apply the fixes the office may make: commit → push → Notion. Returns what was done and, per item,
   * why a fix did not work (shown instead of the plain check result).
   */
  private async fix(id: string, items: CheckoutItem[], notion = true): Promise<{ done: string[]; problems: Partial<Record<CheckoutItem["key"], string>> }> {
    const done: string[] = [];
    const problems: Partial<Record<CheckoutItem["key"], string>> = {};
    const failing = (key: CheckoutItem["key"]) => items.some((i) => i.key === key && !i.ok && i.fixable);
    let committed = false;
    if (failing("commit")) {
      const r = await this.runner.commitNow(id);
      // never commit a secret: report the findings (file:line and kind, not the value)
      if (r.blocked?.length) problems.commit = `비밀정보가 감지돼 커밋하지 않았어요: ${r.blocked.join(", ")}`.slice(0, 400);
      else if (r.error) problems.commit = `커밋 실패: ${r.error}`.slice(0, 400);
      else if (r.committed) {
        committed = true;
        done.push("커밋");
      }
    }
    if (failing("push") || committed) {
      const r = await this.runner.pushNow(id);
      if (r.ok) done.push("push");
      else problems.push = `${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"}: ${r.error ?? ""}`.slice(0, 400);
    }
    if (notion && failing("notion")) {
      const s = this.session(id);
      const ids = this.openEntries(id, s.floor).filter((e) => e.status !== "sending").map((e) => e.id);
      const r = await this.notion.send(ids);
      if (r.sent) done.push(`노션 ${r.sent}건`);
    }
    return { done, problems };
  }
}

/** absolute path, forward slashes, case-insensitive on Windows (files from hooks and from git compared) */
function normPath(file: string): string {
  const p = path.resolve(file).replaceAll("\\", "/");
  return process.platform === "win32" ? p.toLowerCase() : p;
}
