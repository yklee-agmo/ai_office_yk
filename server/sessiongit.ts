// Commit / push of a session's folder from the web panel, for every session (web-launched ones in their
// worktree, terminal ones in the user's own checkout). The user picks the files and edits the message.
import type { ChangesView, SessionView } from "../shared/types.ts";
import { changedFiles, commitFiles, currentBranch, pushCurrent, unpushedCount } from "./gitops.ts";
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
}
