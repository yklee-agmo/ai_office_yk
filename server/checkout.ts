// "퇴근하기" (clock out): before a farmer leaves, check that its work is committed, pushed and written to
// Notion. Web sessions get those fixed on request (commit with the secret scan, push, send the Notion
// entry); terminal sessions work in the user's own checkout, so they are only reported, never touched.
// Clocking out ends the session in the office (the farmer leaves by the elevator); its record stays,
// so `claude --resume` brings it back later.
import fs from "node:fs";
import type { CheckoutItem, CheckoutResult, NotionEntry } from "../shared/types.ts";
import { gitInfo, unpushedCount } from "./gitops.ts";
import type { Memory } from "./memory.ts";
import type { Notion } from "./notion.ts";
import { dirtyFiles } from "./pr.ts";
import type { Runner } from "./runner.ts";
import type { Sessions } from "./sessions.ts";
import type { Store } from "./store.ts";

const OPEN: NotionEntry["status"][] = ["pending", "sending", "fallback"];
const TERMINAL_NOTE = "터미널 세션은 오피스에서 끌 수 없어요. 터미널 창의 claude는 직접 종료해 주세요.";
const list = (files: string[]) => files.slice(0, 3).map((f) => f.slice(3).trim() || f.trim()).join(", ") + (files.length > 3 ? " …" : "");

/** where the session works and whether the office may commit / push there */
interface Place { cwd: string | null; managed: boolean; cleaned: boolean }

export class Checkout {
  private runner: Runner;
  private sessions: Sessions;
  private memory: Pick<Memory, "summarize" | "cancel">;
  private notion: Pick<Notion, "projectOf" | "entries" | "send" | "mode">;
  private store: Pick<Store, "summaries">;
  private busy = new Set<string>();

  constructor(deps: {
    runner: Runner; sessions: Sessions; store: Pick<Store, "summaries">;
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
  async run(id: string, opts: { fix?: boolean; force?: boolean } = {}): Promise<CheckoutResult> {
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
        const r = await this.fix(id, items);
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

  private async items(id: string, summarize: boolean): Promise<CheckoutItem[]> {
    const p = this.place(id);
    const git = await this.gitItems(p);
    return [...git, await this.notionItem(id, summarize)];
  }

  private async gitItems(p: Place): Promise<CheckoutItem[]> {
    const na = (detail: string): CheckoutItem[] => [
      { key: "commit", ok: true, na: true, detail, fixable: false },
      { key: "push", ok: true, na: true, detail, fixable: false },
    ];
    if (p.cleaned) return na("작업 폴더를 정리한 세션이에요 (해당 없음)");
    if (!p.cwd || !fs.existsSync(p.cwd) || !(await gitInfo(p.cwd))) return na("git 저장소가 아니에요 (해당 없음)");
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
  private async fix(id: string, items: CheckoutItem[]): Promise<{ done: string[]; problems: Partial<Record<CheckoutItem["key"], string>> }> {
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
    if (failing("notion")) {
      const s = this.session(id);
      const ids = this.openEntries(id, s.floor).filter((e) => e.status !== "sending").map((e) => e.id);
      const r = await this.notion.send(ids);
      if (r.sent) done.push(`노션 ${r.sent}건`);
    }
    return { done, problems };
  }
}
