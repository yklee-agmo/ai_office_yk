// Commit / push of a session's folder from the web panel, for every session (web-launched ones in their
// worktree, terminal ones in the user's own checkout). The user picks the files and edits the message.
import type { ChangesView, SaveAllResult, SaveAllRow, SessionView } from "../shared/types.ts";
import { changedFiles, commitFiles, currentBranch, pushCurrent, unpushedCount } from "./gitops.ts";

const BUSY = new Set(["thinking", "working", "waiting"]);
import type { Runner } from "./runner.ts";
import type { Sessions } from "./sessions.ts";
import type { Store } from "./store.ts";

export class SessionGit {
  private sessions: Sessions;
  private runner: Runner;
  private store: Store;

  constructor(deps: { sessions: Sessions; runner: Runner; store: Store }) {
    this.sessions = deps.sessions;
    this.runner = deps.runner;
    this.store = deps.store;
  }

  private target(id: string): { s: SessionView; cwd: string; managed: boolean } {
    const s = this.sessions.get(id);
    if (!s) throw new Error("세션을 찾을 수 없어요");
    const m = this.runner.meta(id);
    if (m?.cleaned) throw new Error("작업 폴더를 정리한 세션이에요");
    const cwd = m?.cwd ?? s.cwd;
    if (!cwd) throw new Error("이 세션의 작업 폴더를 몰라요");
    return { s, cwd, managed: !!m?.branch };
  }

  /** suggested commit message: the session title, the latest summary's progress as the body */
  private message(s: SessionView): string {
    const summary = this.store.summaries(s.floor, 50).find((x) => x.sessionId === s.id);
    const subject = (s.title ?? summary?.title ?? this.runner.meta(s.id)?.title ?? "작업 저장").split("\n")[0].slice(0, 72);
    const body = summary?.progress.length ? `\n\n${summary.progress.map((p) => `- ${p}`).join("\n")}` : "";
    return `${subject}${body}\n\nAI-Office-Session: ${s.name} (${s.id})`;
  }

  async changes(id: string): Promise<ChangesView> {
    const t = this.target(id);
    const [files, branch, unpushed] = await Promise.all([changedFiles(t.cwd), currentBranch(t.cwd), unpushedCount(t.cwd)]);
    return { branch, files, unpushed, message: this.message(t.s), managed: t.managed };
  }

  async commit(id: string, files: string[], message: string) {
    const t = this.target(id);
    if (this.runner.running(id)) throw new Error("Claude가 작업 중이에요. 턴이 끝난 뒤에 커밋해 주세요");
    const r = await commitFiles(t.cwd, files, message);
    if (r.blocked?.length) throw new Error(`비밀정보가 보여서 커밋하지 않았어요: ${r.blocked.join(", ")}`);
    if (!r.committed) throw new Error(r.error ?? "커밋할 변경이 없어요");
    const unpushed = await unpushedCount(t.cwd);
    this.sessions.patch(id, { unpushed, bubble: `커밋 ${r.sha}` });
    return { sha: r.sha, unpushed };
  }

  async push(id: string) {
    const t = this.target(id);
    if (t.managed) {
      const r = await this.runner.pushNow(id);
      if (!r.ok) throw new Error(`${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"}: ${r.error ?? ""}`);
    } else {
      const r = await pushCurrent(t.cwd);
      if (!r.ok) throw new Error(r.error ?? "push 실패");
    }
    const unpushed = await unpushedCount(t.cwd);
    this.sessions.patch(id, { unpushed, bubble: "push 완료" });
    return { unpushed };
  }

  /**
   * "모두 저장": commit everything changed and push, for every live session's folder at once. Sessions sharing
   * a folder (terminals in the same checkout) are one row. Busy folders are skipped; conflicts are left out.
   * `dryRun` only reports what would happen. `onCommit` hears each new commit (session id, sha).
   */
  async saveAll(dryRun: boolean, onCommit?: (id: string, sha: string) => void): Promise<SaveAllResult> {
    const groups = new Map<string, { ids: string[]; names: string[]; project: string; managed: boolean; busy: boolean }>();
    for (const s of this.sessions.list()) {
      if (s.state === "ended") continue;
      let t: { cwd: string; managed: boolean };
      try { t = this.target(s.id); } catch { continue; }
      const key = t.cwd.replace(/\\/g, "/").toLowerCase();
      const g = groups.get(key) ?? { ids: [], names: [], project: s.project, managed: t.managed, busy: false };
      g.ids.push(s.id);
      g.names.push(s.name);
      g.busy ||= BUSY.has(s.state) || this.runner.running(s.id);
      groups.set(key, g);
    }
    const rows: SaveAllRow[] = [];
    for (const g of groups.values()) {
      const { cwd } = this.target(g.ids[0]);
      const row: SaveAllRow = { cwd, project: g.project, names: g.names, files: 0, unpushed: 0, issues: [] };
      rows.push(row);
      const [all, branch, unpushed] = await Promise.all([changedFiles(cwd), currentBranch(cwd), unpushedCount(cwd)]);
      const files = all.filter((f) => f.kind !== "충돌").map((f) => f.path);
      const conflicts = all.length - files.length;
      row.files = files.length;
      row.unpushed = unpushed + (files.length ? 1 : 0);
      if (conflicts) row.issues.push(`충돌 파일 ${conflicts}개는 빼고 저장해요`);
      if (g.busy) { row.skipped = "작업 중이라 건너뛰어요"; continue; }
      if (!branch) { row.skipped = "브랜치가 아닌 상태(detached HEAD)예요"; continue; }
      if (!files.length && !unpushed) { row.skipped = "저장할 것이 없어요"; continue; }
      if (dryRun) continue;
      if (files.length) {
        const r = await commitFiles(cwd, files, this.groupMessage(g.ids));
        if (r.blocked?.length) row.issues.push(`비밀정보가 보여서 커밋하지 않았어요: ${r.blocked.join(", ")}`);
        else if (!r.committed) row.issues.push(`커밋 실패: ${r.error ?? ""}`);
        else if (r.sha) {
          row.sha = r.sha;
          onCommit?.(g.ids[0], r.sha);
        }
      }
      if (await unpushedCount(cwd)) {
        let err: string | undefined;
        if (g.managed) {
          const r = await this.runner.pushNow(g.ids[0]);
          if (!r.ok) err = `${r.conflict ? "충돌로 push를 멈췄어요" : "push 실패"}: ${r.error ?? ""}`;
        } else {
          const r = await pushCurrent(cwd);
          if (!r.ok) err = r.error ?? "push 실패";
        }
        row.pushed = !err;
        if (err) row.issues.push(err);
      }
      row.unpushed = await unpushedCount(cwd);
      for (const id of g.ids) this.sessions.patch(id, { unpushed: row.unpushed });
    }
    return { dryRun, rows };
  }

  /** one session: its own message; several in one folder: a combined one */
  private groupMessage(ids: string[]): string {
    const list = ids.map((id) => this.sessions.get(id)).filter((s): s is SessionView => !!s);
    if (list.length === 1) return this.message(list[0]);
    const lines = list.map((s) => `- ${s.name}: ${(s.title ?? "작업").split("\n")[0]}`);
    const trailer = `AI-Office-Session: ${list.map((s) => `${s.name} (${s.id})`).join(", ")}`;
    return `작업 저장: ${list.map((s) => s.name).join("·")}\n\n${lines.join("\n")}\n\n${trailer}`;
  }
}
