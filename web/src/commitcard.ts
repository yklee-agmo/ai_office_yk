// "변경 저장" card of the detail panel: look at the changed files, tick what to commit, edit the message,
// commit, push. Works for terminal sessions too (the user's own folder; nothing happens without a click).
// Built outside the panel's re-rendered body so typing in the message is not lost on live updates.
import type { ChangesView, SessionView } from "../../shared/types.ts";
import { notice } from "./modal.ts";

export interface CommitApi {
  changes(sessionId: string): Promise<ChangesView>;
  commit(sessionId: string, files: string[], message: string): Promise<{ sha?: string; unpushed: number }>;
  push(sessionId: string): Promise<{ unpushed: number }>;
}

type Wide = SessionView & { unpushed?: number; managed?: boolean; cleaned?: boolean };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class CommitCard {
  readonly el = el("section", "dp-sec dp-cm");
  private api: CommitApi;
  private id: string | null = null;
  private count = el("span", "dp-muted");
  private openBtn = el("button", "dp-btn", "변경 확인·커밋");
  private pushBtn = el("button", "dp-btn", "push");
  private box = el("div", "dp-cm-box");
  private note = el("div", "dp-cm-note");
  private busy = false;
  private unpushed = 0;

  constructor(api: CommitApi) {
    this.api = api;
    this.openBtn.type = this.pushBtn.type = "button";
    const row = el("div", "dp-git-row");
    const acts = el("span", "dp-git-acts");
    acts.append(this.openBtn, this.pushBtn);
    row.append(this.count, acts);
    this.el.append(el("h3", undefined, "변경 저장 (커밋·push)"), row, this.note, this.box);
    this.openBtn.addEventListener("click", () => void this.load());
    this.pushBtn.addEventListener("click", () => void this.push());
    this.el.hidden = true;
  }

  /** called on every panel render: a new session resets the card, the same one only refreshes counts */
  setSession(s: Wide | null) {
    const show = !!s && !!s.cwd && s.state !== "ended" && !s.cleaned;
    this.el.hidden = !show;
    if (!s || !show) return;
    if (s.id !== this.id) {
      this.id = s.id;
      this.box.replaceChildren();
      this.note.textContent = "";
      this.busy = false;
    }
    this.unpushed = s.unpushed ?? 0;
    this.sync();
  }

  private sync() {
    this.count.textContent = `미push 커밋 ${this.unpushed}개`;
    this.pushBtn.disabled = this.busy || this.unpushed === 0;
    this.openBtn.disabled = this.busy;
  }

  private setBusy(on: boolean, text = "") {
    this.busy = on;
    if (text) this.note.textContent = text;
    this.sync();
    for (const b of this.box.querySelectorAll("button, input, textarea")) (b as HTMLInputElement).disabled = on;
  }

  private async load(keepNote = false) {
    const id = this.id;
    if (!id) return;
    this.setBusy(true, keepNote ? this.note.textContent ?? "" : "바뀐 파일을 읽는 중…");
    try {
      const v = await this.api.changes(id);
      if (this.id !== id) return;
      this.unpushed = v.unpushed;
      if (!keepNote) this.note.textContent = v.branch ? `브랜치 ${v.branch}` : "";
      this.renderBox(v);
    } catch (e) {
      this.note.textContent = `읽지 못했어요: ${(e as Error).message}`;
    } finally {
      this.setBusy(false);
    }
  }

  private renderBox(v: ChangesView) {
    this.box.replaceChildren();
    if (!v.files.length) {
      this.box.append(el("div", "dp-muted", "커밋할 변경이 없어요."));
      return;
    }
    const all = el("label", "dp-cm-all");
    const allCb = el("input");
    allCb.type = "checkbox";
    allCb.checked = true;
    all.append(allCb, document.createTextNode(` 전체 (${v.files.length}개)`));
    const list = el("ul", "dp-cm-files");
    const boxes: HTMLInputElement[] = [];
    for (const f of v.files) {
      const li = el("li");
      const lab = el("label");
      const cb = el("input");
      cb.type = "checkbox";
      cb.value = f.path;
      cb.checked = f.kind !== "충돌";
      boxes.push(cb);
      lab.append(cb, el("span", `dp-cm-kind k-${f.kind}`, f.kind), el("span", "dp-cm-path", f.path));
      li.append(lab);
      list.append(li);
    }
    allCb.addEventListener("change", () => boxes.forEach((b) => (b.checked = allCb.checked)));
    const msg = el("textarea", "dp-cm-msg");
    msg.value = v.message;
    msg.rows = 4;
    const commit = el("button", "dp-btn primary", "고른 파일 커밋");
    commit.type = "button";
    const close = el("button", "dp-btn", "닫기");
    close.type = "button";
    const acts = el("div", "dp-out-acts");
    acts.append(close, commit);
    close.addEventListener("click", () => {
      this.box.replaceChildren();
      this.note.textContent = "";
    });
    commit.addEventListener("click", () => void this.commit(boxes.filter((b) => b.checked).map((b) => b.value), msg.value));
    this.box.append(all, list, el("div", "dp-muted", "커밋 메시지 (첫 줄이 제목)"), msg, acts);
    if (!v.managed) {
      this.box.append(el("div", "dp-muted", "터미널 세션은 내 작업 폴더에서 바로 커밋해요. 같은 폴더의 다른 세션이 바꾼 파일은 빼고 고르세요."));
    }
  }

  private async commit(files: string[], message: string) {
    const id = this.id;
    if (!id) return;
    this.setBusy(true, "커밋하는 중… (비밀정보 검사 포함)");
    try {
      const r = await this.api.commit(id, files, message);
      this.unpushed = r.unpushed;
      this.note.textContent = `커밋 ${r.sha ?? ""} 완료. push하면 원격에도 올라가요.`;
      this.setBusy(false);
      void notice(`커밋했어요 ${r.sha ?? ""}`.trim(), "ok", "push하면 원격 저장소에도 올라가요.", [
        { icon: "📝", label: "파일", text: `${files.length}개` },
        { icon: "🚚", label: "미push", text: `커밋 ${r.unpushed}개` },
        { icon: "✏️", label: "메시지", text: message.split("\n")[0] },
      ]);
      await this.load(true);
    } catch (e) {
      this.note.textContent = `커밋하지 않았어요: ${(e as Error).message}`;
      this.setBusy(false);
      void notice("커밋하지 않았어요", "bad", (e as Error).message);
    }
  }

  private async push() {
    const id = this.id;
    if (!id) return;
    this.setBusy(true, "push하는 중…");
    try {
      const r = await this.api.push(id);
      this.unpushed = r.unpushed;
      this.note.textContent = "push 완료";
      void notice("push했어요", r.unpushed ? "warn" : "ok",
        r.unpushed ? `아직 push 안 된 커밋이 ${r.unpushed}개 있어요.` : "원격 저장소에 모두 올라갔어요.");
    } catch (e) {
      this.note.textContent = `push하지 못했어요: ${(e as Error).message}`;
      void notice("push하지 못했어요", "bad", (e as Error).message);
    } finally {
      this.setBusy(false);
    }
  }
}
