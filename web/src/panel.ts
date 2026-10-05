// Session detail panel: slides in from the right (bottom sheet on narrow screens).
import "./panel.css";
import { LEVEL_RULES } from "../../shared/types.ts";
import type { ApprenticeKind, PrView, SessionView } from "../../shared/types.ts";

export interface EventRow { event: string; tool: string | null; ts: number }

export interface PanelApi {
  fetchEvents(sessionId: string): Promise<EventRow[]>;
  sendMessage?(sessionId: string, text: string): Promise<void>;
  stop?(sessionId: string): Promise<void>;
  push?(sessionId: string): Promise<void>;
  /** PR / merge / worktree clean-up of a web session branch */
  git?(sessionId: string, action: "pr" | "merge" | "cleanup"): Promise<void>;
  refreshPr?(sessionId: string): Promise<void>;
  /** continue the session on another Claude account */
  switchAccount?(sessionId: string, account: string): Promise<void>;
  /** account choices for the picker (see accounts.ts accountOptions) */
  accountOptions?(current: string | null): { name: string; label: string; disabled: boolean }[];
}

/** Fields the server may add later; read defensively. */
type WideSession = SessionView & { branch?: string; unpushed?: number; managed?: boolean; shipping?: string;
  account?: string | null; lastError?: string | null; pr?: PrView | null; cleaned?: boolean };

const PR_STATE: Record<PrView["state"], string> = { open: "열림", merged: "병합됨", closed: "닫힘" };
const GIT_CONFIRM: Record<"pr" | "merge" | "cleanup", string | null> = {
  pr: null,
  merge: "PR을 기본 브랜치에 병합하고, 작업 폴더와 세션 브랜치(로컬·원격)를 정리할까요?",
  cleanup: "작업 폴더(worktree)와 로컬 브랜치를 지울까요? 원격 브랜치와 PR은 남아요. 이 세션은 더 이어갈 수 없어요.",
};
const GIT_BUSY: Record<"pr" | "merge" | "cleanup", string> = { pr: "PR 만드는 중…", merge: "병합 중…", cleanup: "정리 중…" };

const STATE_LABEL: Record<string, string> = {
  idle: "대기", thinking: "계획/대화", working: "작업 중", waiting: "확인 필요", done: "완료 후 대기",
  resting: "휴식", ended: "종료",
};
const EVENT_LABEL: Record<string, string> = {
  SessionStart: "시작", UserPromptSubmit: "지시 받음", PreToolUse: "도구 실행", PostToolUse: "도구 완료",
  PostToolUseFailure: "도구 실패", PermissionRequest: "승인 요청", Notification: "알림",
  SubagentStart: "견습생 투입", SubagentStop: "견습생 복귀", Stop: "턴 완료", StopFailure: "오류", SessionEnd: "종료",
};
const EVENT_TONE: Record<string, string> = {
  PostToolUseFailure: "bad", StopFailure: "bad", PermissionRequest: "warn", Notification: "warn",
};
const KIND_EMOJI: Record<ApprenticeKind, string> = { scout: "🔭", surveyor: "📐", worker: "🧺" };
const LEVEL_COLOR = ["", "#8ccb8a", "#8fb3e8", "#f2c14e"];
const ACTIVE_STATES = new Set(["thinking", "working", "waiting"]);
const EVENT_REFETCH_MS = 3000;
const MAX_EVENTS = 30;

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;");
}
function hex(color: number): string {
  return "#" + (color >>> 0 & 0xffffff).toString(16).padStart(6, "0");
}
function hms(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export class DetailPanel {
  onClose?: () => void;

  private api: PanelApi;
  private el: HTMLElement;
  private dot: HTMLElement;
  private nameEl: HTMLElement;
  private projectEl: HTMLElement;
  private body: HTMLElement;
  private eventsEl: HTMLElement;
  private foot: HTMLElement;

  private current: WideSession | null = null;
  private events: EventRow[] = [];
  private eventsLoaded = false;
  private lastFetch = 0;
  private fetchSeq = 0;
  /** footer mode the footer DOM was built for, so typing is not lost on live updates */
  private footMode = "";
  private stopBtn: HTMLButtonElement | null = null;
  private sending = false;

  constructor(host: HTMLElement, api: PanelApi) {
    this.api = api;
    this.el = document.createElement("aside");
    this.el.className = "dp";
    this.el.setAttribute("aria-hidden", "true");
    this.el.innerHTML = `
      <div class="dp-head">
        <span class="dp-dot"></span>
        <div class="dp-title"><div class="dp-name"></div><div class="dp-project"></div></div>
        <button class="dp-close" type="button" aria-label="닫기">×</button>
      </div>
      <div class="dp-body">
        <div class="dp-main"></div>
        <section class="dp-sec"><h3>최근 기록</h3><ul class="dp-list dp-events"></ul></section>
      </div>
      <div class="dp-foot"></div>`;
    this.dot = this.el.querySelector(".dp-dot")!;
    this.nameEl = this.el.querySelector(".dp-name")!;
    this.projectEl = this.el.querySelector(".dp-project")!;
    this.body = this.el.querySelector(".dp-main")!;
    this.eventsEl = this.el.querySelector(".dp-events")!;
    this.foot = this.el.querySelector(".dp-foot")!;

    this.el.querySelector(".dp-close")!.addEventListener("click", () => this.close());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.current) this.close();
    });
    // push / switch buttons live in the re-rendered body; delegate
    this.body.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest(".dp-push")) void this.doPush(t.closest(".dp-push") as HTMLButtonElement);
      if (t.closest(".dp-switch")) void this.doSwitch(t.closest(".dp-switch") as HTMLButtonElement);
      const g = t.closest<HTMLButtonElement>(".dp-gitact");
      if (g) void this.doGit(g, g.dataset.act as "pr" | "merge" | "cleanup");
    });
    host.appendChild(this.el);
  }

  get sessionId(): string | null {
    return this.current ? this.current.id : null;
  }

  show(s: SessionView): void {
    const switched = this.current?.id !== s.id;
    this.current = s as WideSession;
    if (switched) {
      this.events = [];
      this.eventsLoaded = false;
      this.footMode = "";
      this.sending = false;
      this.renderEvents();
    }
    this.render();
    this.el.classList.add("open");
    this.el.setAttribute("aria-hidden", "false");
    void this.loadEvents();
    const w = s as WideSession;
    if (switched && w.managed && w.branch && !w.cleaned) void this.api.refreshPr?.(s.id).catch(() => {});
  }

  update(s: SessionView): void {
    if (!this.current || this.current.id !== s.id) return;
    this.current = s as WideSession;
    this.render();
    if (Date.now() - this.lastFetch >= EVENT_REFETCH_MS) void this.loadEvents();
  }

  hide(): void {
    this.current = null;
    this.fetchSeq++;
    this.el.classList.remove("open");
    this.el.setAttribute("aria-hidden", "true");
  }

  private close(): void {
    this.hide();
    this.onClose?.();
  }

  // ---- rendering ----

  private render(): void {
    const s = this.current;
    if (!s) return;
    this.dot.style.background = hex(s.color);
    this.nameEl.textContent = s.name;
    this.projectEl.textContent = s.project;
    this.projectEl.title = s.cwd;

    const parts: string[] = [];
    parts.push(`<section class="dp-sec"><span class="dp-chip ${esc(s.state)}">${esc(STATE_LABEL[s.state] ?? s.state)}</span></section>`);
    parts.push(this.levelHtml(s));

    const lines: string[] = [];
    if (s.tool) lines.push(`<div class="dp-tool">🛠 ${esc(s.tool)}</div>`);
    if (s.bubble && s.bubble !== s.tool) lines.push(`<div class="dp-tool">💬 ${esc(s.bubble)}</div>`);
    parts.push(`<section class="dp-sec"><h3>지금 하는 일</h3>${lines.join("") || `<div class="dp-muted">없음</div>`}</section>`);

    if (s.apprentices.length) {
      const items = s.apprentices.map((a) =>
        `<li><span>${KIND_EMOJI[a.kind] ?? "🧑‍🌾"}</span><span class="dp-grow">${esc(a.agentType)}</span>` +
        `<span class="dp-muted">${a.state === "delivering" ? "결과 전달" : "작업 중"}</span></li>`).join("");
      parts.push(`<section class="dp-sec"><h3>견습생 ${s.apprentices.length}명</h3><ul class="dp-list">${items}</ul></section>`);
    }

    if (s.lastError) parts.push(`<section class="dp-sec"><div class="dp-alert">⚠ ${esc(s.lastError)}</div></section>`);
    parts.push(this.accountHtml(s));

    if (s.branch) parts.push(this.gitHtml(s));

    this.body.innerHTML = parts.join("");
    this.renderFoot(s);
  }

  private accountHtml(s: WideSession): string {
    const current = s.account ?? "default";
    let html = `<section class="dp-sec dp-acct"><h3>Claude 계정</h3><div>${esc(current)}</div>`;
    const canSwitch = this.api.switchAccount && this.api.accountOptions && !ACTIVE_STATES.has(s.state)
      && (s.state === "resting" || s.managed === true);
    if (canSwitch) {
      const opts = this.api.accountOptions!(current)
        .filter((o) => o.name !== current)
        .map((o) => `<option value="${esc(o.name)}"${o.disabled ? " disabled" : ""}>${esc(o.label)}</option>`).join("");
      if (opts) {
        const warn = s.managed === true ? "" :
          `<div class="dp-muted">터미널 세션을 웹으로 넘겨받아 이어가요. 터미널의 claude는 먼저 종료해 주세요.</div>`;
        html += `<div class="dp-switch-row"><select class="dp-acct-sel">${opts}</select>` +
          `<button class="dp-btn dp-switch" type="button">이 계정으로 이어하기</button></div>${warn}` +
          `<span class="dp-err dp-switch-err"></span>`;
      }
    }
    return html + `</section>`;
  }

  private async doSwitch(btn: HTMLButtonElement): Promise<void> {
    const id = this.sessionId;
    const sel = this.body.querySelector<HTMLSelectElement>(".dp-acct-sel");
    const err = this.body.querySelector<HTMLElement>(".dp-switch-err");
    if (!id || !sel?.value || !this.api.switchAccount) return;
    btn.disabled = true;
    try {
      await this.api.switchAccount(id, sel.value);
    } catch (e) {
      if (err) err.textContent = `전환 실패: ${errMsg(e)}`;
      btn.disabled = false;
    }
  }

  private levelHtml(s: WideSession): string {
    const color = LEVEL_COLOR[s.level] ?? LEVEL_COLOR[1];
    const next = s.level === 1 ? LEVEL_RULES.lv2 : s.level === 2 ? LEVEL_RULES.lv3 : null;
    const progress = next ? Math.min(1, Math.max(s.activeMs / next.activeMs, s.toolCalls / next.toolCalls)) : 1;
    const mins = Math.round(s.activeMs / 60000);
    const hint = next ? `다음 레벨까지 ${Math.round(progress * 100)}%` : "최고 숙련도";
    return `<section class="dp-sec"><h3>숙련도</h3><div class="dp-level">` +
      `<span class="dp-lv" style="background:${color}">Lv ${s.level}</span>` +
      `<div class="dp-bar" title="${esc(hint)}"><i style="width:${(progress * 100).toFixed(1)}%;background:${color}"></i></div>` +
      `</div><div class="dp-level-text">누적 ${mins}분 · 도구 ${s.toolCalls}회 · ${esc(hint)}</div></section>`;
  }

  private renderFoot(s: WideSession): void {
    const canSend = !!this.api.sendMessage && s.managed === true;
    const canStop = !!this.api.stop && s.managed === true;
    const mode = `${s.id}|${canSend}|${canStop}|${s.managed === true}`;
    if (mode !== this.footMode) {
      this.footMode = mode;
      this.buildFoot(s, canSend, canStop);
    }
    if (this.stopBtn) this.stopBtn.hidden = !ACTIVE_STATES.has(s.state);
  }

  private buildFoot(s: WideSession, canSend: boolean, canStop: boolean): void {
    this.foot.textContent = "";
    this.stopBtn = null;
    if (s.managed !== true) {
      const note = document.createElement("div");
      note.className = "dp-note";
      note.textContent = "터미널에서 실행 중인 세션이에요. 메시지는 터미널에서 보내 주세요.";
      this.foot.appendChild(note);
      return;
    }
    if (!canSend && !canStop) return;

    let ta: HTMLTextAreaElement | null = null;
    let sendBtn: HTMLButtonElement | null = null;
    const err = document.createElement("span");
    err.className = "dp-err";
    const row = document.createElement("div");
    row.className = "dp-foot-row";
    row.appendChild(err);

    if (canStop) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dp-btn danger";
      b.textContent = "중단";
      b.addEventListener("click", async () => {
        const id = this.sessionId;
        if (!id || !this.api.stop) return;
        b.disabled = true;
        err.textContent = "";
        try { await this.api.stop(id); } catch (e) { err.textContent = `중단 실패: ${errMsg(e)}`; }
        b.disabled = false;
      });
      this.stopBtn = b;
      row.appendChild(b);
    }

    if (canSend) {
      ta = document.createElement("textarea");
      ta.placeholder = "농부에게 지시하기 (Enter 보내기, Shift+Enter 줄바꿈)";
      sendBtn = document.createElement("button");
      sendBtn.type = "button";
      sendBtn.className = "dp-btn primary";
      sendBtn.textContent = "보내기";
      const textarea = ta;
      const btn = sendBtn;
      const send = async () => {
        const id = this.sessionId;
        const text = textarea.value.trim();
        if (!id || !text || this.sending || !this.api.sendMessage) return;
        this.sending = true;
        textarea.disabled = btn.disabled = true;
        err.textContent = "";
        try {
          await this.api.sendMessage(id, text);
          if (this.sessionId === id) textarea.value = "";
        } catch (e) {
          err.textContent = `보내지 못했어요: ${errMsg(e)}`;
        } finally {
          this.sending = false;
          textarea.disabled = btn.disabled = false;
          if (this.sessionId === id) textarea.focus();
        }
      };
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          void send();
        }
      });
      btn.addEventListener("click", () => void send());
      row.appendChild(btn);
      this.foot.appendChild(ta);
    }
    this.foot.appendChild(row);
  }

  private renderEvents(): void {
    const ul = this.eventsEl;
    ul.textContent = "";
    if (!this.events.length) {
      const li = document.createElement("li");
      li.className = "dp-muted";
      li.textContent = this.eventsLoaded ? "기록이 없어요." : "불러오는 중…";
      ul.appendChild(li);
      return;
    }
    const rows = [...this.events].sort((a, b) => b.ts - a.ts).slice(0, MAX_EVENTS);
    for (const r of rows) {
      const li = document.createElement("li");
      const ts = document.createElement("span");
      ts.className = "dp-ts";
      ts.textContent = hms(r.ts);
      const ev = document.createElement("span");
      ev.className = "dp-ev " + (EVENT_TONE[r.event] ?? "");
      ev.textContent = EVENT_LABEL[r.event] ?? r.event;
      const tool = document.createElement("span");
      tool.className = "dp-grow dp-muted";
      tool.textContent = r.tool ?? "";
      if (r.tool) tool.title = r.tool;
      li.append(ts, ev, tool);
      ul.appendChild(li);
    }
  }

  // ---- data ----

  private async loadEvents(): Promise<void> {
    const id = this.sessionId;
    if (!id) return;
    this.lastFetch = Date.now();
    const seq = ++this.fetchSeq;
    try {
      const rows = await this.api.fetchEvents(id);
      if (seq !== this.fetchSeq || this.sessionId !== id) return;
      this.events = Array.isArray(rows) ? rows : [];
    } catch {
      if (seq !== this.fetchSeq || this.sessionId !== id) return;
      // keep previous rows on transient failure
    }
    this.eventsLoaded = true;
    this.renderEvents();
  }

  private gitHtml(s: WideSession): string {
    const n = typeof s.unpushed === "number" ? s.unpushed : 0;
    const head = `<section class="dp-sec dp-git"><h3>Git</h3><span class="dp-branch">${esc(s.branch ?? "")}</span>`;
    if (s.cleaned) {
      const pr = s.pr ? ` · <a href="${esc(s.pr.url)}" target="_blank" rel="noopener">PR #${s.pr.number} ${PR_STATE[s.pr.state]}</a>` : "";
      return `${head}<div class="dp-git-row"><span class="dp-muted">작업 폴더 정리 완료${pr}</span></div></section>`;
    }
    const busy = ACTIVE_STATES.has(s.state);
    const pushBtn = this.api.push
      ? `<button class="dp-btn dp-push" type="button"${n > 0 ? "" : " disabled"}>push</button>` : "";
    const rows = [`<div class="dp-git-row"><span>미push 커밋 ${n}개</span>${pushBtn}</div>`];
    if (this.api.git && s.managed) {
      const pr = s.pr ?? null;
      const btn = (act: string, label: string, cls = "") =>
        `<button class="dp-btn dp-gitact ${cls}" type="button" data-act="${act}"${busy ? " disabled" : ""}>${label}</button>`;
      const prLine = pr
        ? `<a href="${esc(pr.url)}" target="_blank" rel="noopener">PR #${pr.number}</a> ${PR_STATE[pr.state]}` +
          (pr.state === "open" ? (pr.mergeable === false ? " · ⚠ 충돌" : pr.draft ? " · 초안" : pr.mergeable ? " · 병합 가능" : " · 확인 중") : "")
        : "PR 없음";
      const acts: string[] = [];
      if (!pr || pr.state === "closed") acts.push(btn("pr", "PR 만들기"));
      if (pr?.state === "open") acts.push(btn("merge", "병합", "primary"));
      if (pr?.state !== "open" && n === 0) acts.push(btn("cleanup", "작업 정리", pr?.state === "merged" ? "" : "danger"));
      rows.push(`<div class="dp-git-row"><span>${prLine}</span><span class="dp-git-acts">${acts.join("")}</span></div>`);
      if (busy) rows.push(`<div class="dp-muted">작업이 끝나면 PR·병합·정리를 할 수 있어요</div>`);
    }
    return `${head}${rows.join("")}</section>`;
  }

  private async doGit(btn: HTMLButtonElement, act: "pr" | "merge" | "cleanup"): Promise<void> {
    const id = this.sessionId;
    if (!id || !this.api.git || btn.disabled) return;
    const ask = GIT_CONFIRM[act];
    if (ask && !confirm(ask)) return;
    btn.disabled = true;
    btn.textContent = GIT_BUSY[act];
    try {
      await this.api.git(id, act);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "실패";
      alert(errMsg(e));
      this.render();
    }
  }

  private async doPush(btn: HTMLButtonElement): Promise<void> {
    const id = this.sessionId;
    if (!id || !this.api.push || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "push 중…";
    try {
      await this.api.push(id);
      btn.textContent = "완료";
    } catch (e) {
      btn.textContent = "실패";
      btn.title = errMsg(e);
      btn.disabled = false;
    }
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
