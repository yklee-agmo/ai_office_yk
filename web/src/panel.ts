// Session detail panel: slides in from the right (bottom sheet on narrow screens).
import "./panel.css";
import { CommitCard } from "./commitcard.ts";
import { ask, modal, notice } from "./modal.ts";
import { approveNotion } from "./notionapprove.ts";
import { renderMarkdown } from "./markdown.ts";
import type { NotionApproveApi } from "./notionapprove.ts";
import type { ModalRow } from "./modal.ts";
import type { CommitApi } from "./commitcard.ts";
import { LEVEL_RULES } from "../../shared/types.ts";
import type { ApprenticeKind, CheckoutItem, CheckoutResult, PrView, SessionView } from "../../shared/types.ts";

/** one question of the session and its answer (GET /api/sessions/:id/turns) */
export interface TurnRow { q: string; a: string; steps?: string[]; ts: number; tools: string[] }

export interface PanelApi {
  fetchTurns(sessionId: string): Promise<TurnRow[]>;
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
  /** display name of an account (its label, else the folder name) */
  accountLabel?(name: string): string;
  /** 퇴근하기: no body = checklist only (GET), with a body = check, fix / force and clock out (POST) */
  checkout?(sessionId: string, body?: { fix?: boolean; force?: boolean; notion?: boolean }): Promise<CheckoutResult>;
  /** Notion daily log: preview (markdown) and send after approval */
  notion?: NotionApproveApi;
  /** commit / push card (all sessions) */
  commitCard?: CommitApi;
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

const CHECK_LABEL: Record<CheckoutItem["key"], string> = { commit: "커밋", push: "push", notion: "노션 기록" };
const CHECK_BUSY = "퇴근 전 확인 중… (작업 요약·노션 확인에 30~60초 걸릴 수 있어요)";

const STATE_LABEL: Record<string, string> = {
  idle: "대기", thinking: "계획/대화", working: "작업 중", waiting: "확인 필요", done: "완료 후 대기",
  resting: "휴식", ended: "종료",
};
const KIND_EMOJI: Record<ApprenticeKind, string> = { scout: "🔭", surveyor: "📐", worker: "🧺" };
const LEVEL_COLOR = ["", "#8ccb8a", "#8fb3e8", "#f2c14e"];
const ACTIVE_STATES = new Set(["thinking", "working", "waiting"]);
const EVENT_REFETCH_MS = 5000;

/** 퇴근하기 progress shown in the panel */
interface CheckoutState { busy: string | null; result: CheckoutResult | null; error: string | null }

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;");
}
function hex(color: number): string {
  return "#" + (color >>> 0 & 0xffffff).toString(16).padStart(6, "0");
}
function hm(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  const today = new Date().toDateString() === d.toDateString();
  return `${today ? "" : `${d.getMonth() + 1}/${d.getDate()} `}${p(d.getHours())}:${p(d.getMinutes())}`;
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
  private events: TurnRow[] = [];
  private eventsLoaded = false;
  private lastFetch = 0;
  private fetchSeq = 0;
  /** footer mode the footer DOM was built for, so typing is not lost on live updates */
  private footMode = "";
  private stopBtn: HTMLButtonElement | null = null;
  private sending = false;
  /** 퇴근하기 in progress for the shown session (kept across live re-renders) */
  private out: CheckoutState | null = null;
  private commitCard: CommitCard | null = null;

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
        <section class="dp-sec"><h3>최근 기록 <span class="dp-muted">· 질문을 누르면 답변이 보여요</span></h3><ul class="dp-list dp-events"></ul></section>
      </div>
      <div class="dp-foot"></div>`;
    this.dot = this.el.querySelector(".dp-dot")!;
    this.nameEl = this.el.querySelector(".dp-name")!;
    this.projectEl = this.el.querySelector(".dp-project")!;
    this.body = this.el.querySelector(".dp-main")!;
    this.eventsEl = this.el.querySelector(".dp-events")!;
    this.foot = this.el.querySelector(".dp-foot")!;
    if (api.commitCard) {
      this.commitCard = new CommitCard(api.commitCard);
      this.commitCard.onLeave = () => void this.doCheckout("start");
      this.body.after(this.commitCard.el);
    }

    this.el.querySelector(".dp-close")!.addEventListener("click", () => this.close());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.current) this.close();
    });
    // push / switch buttons live in the re-rendered body; delegate
    this.body.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest(".dp-push")) void this.doPush(t.closest(".dp-push") as HTMLButtonElement);
      if (t.closest(".dp-switch")) void this.doSwitch(t.closest(".dp-switch") as HTMLButtonElement);
      const o = t.closest<HTMLButtonElement>(".dp-out-act");
      if (o && !o.disabled) void this.doCheckout(o.dataset.act as "start" | "fix" | "force" | "cancel");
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
      this.out = null;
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
    this.projectEl.textContent = s.title ? `${s.title} · ${s.project}` : s.project;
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
    // 퇴근하기 lives in the header; once started, its checklist card goes on top
    this.commitCard?.setLeave(!!this.api.checkout && s.state !== "ended" && this.out === null);
    if (this.api.checkout && this.out) parts.unshift(this.checkoutHtml(s));

    this.body.innerHTML = parts.join("");
    this.commitCard?.setSession(s);
    this.renderFoot(s);
  }

  private accountHtml(s: WideSession): string {
    const current = s.account ?? "default";
    let html = `<section class="dp-sec dp-acct"><h3>Claude 계정</h3><div>${esc(this.api.accountLabel?.(current) ?? current)}</div>`;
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
      li.textContent = this.eventsLoaded ? "아직 질문이 없어요." : "불러오는 중…";
      ul.appendChild(li);
      return;
    }
    for (const r of this.events) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dp-q";
      b.title = r.q;
      const ts = document.createElement("span");
      ts.className = "dp-ts";
      ts.textContent = hm(r.ts);
      const q = document.createElement("span");
      q.className = "dp-grow";
      q.textContent = `Q. ${r.q.replace(/\s+/g, " ")}`;
      const st = document.createElement("span");
      st.className = "dp-qstate";
      st.textContent = r.a ? "💬" : "⏳";
      st.title = r.a ? "답변 있음" : "답변 대기 중";
      b.append(ts, q, st);
      b.addEventListener("click", () => void showTurn(this.current?.name ?? "", r));
      li.append(b);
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
      const rows = await this.api.fetchTurns(id);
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

  // ---- 퇴근하기 ----

  private checkoutHtml(s: WideSession): string {
    const o = this.out!;
    const btn = (act: string, label: string, cls = "") =>
      `<button class="dp-btn dp-out-act ${cls}" type="button" data-act="${act}"${o.busy ? " disabled" : ""}>${label}</button>`;
    const hint = s.managed === true ? "확인이 끝나면 세션을 끝내요" : "확인이 끝나면 오피스에서 내보내요 (터미널은 그대로)";
    let html = `<section class="dp-sec dp-out"><div class="dp-out-head"><b>🏠 퇴근 준비</b><span class="dp-muted">${hint}</span></div>`;
    const r = o.result;
    if (r) {
      const icon = (i: CheckoutItem) => (i.na ? "➖" : i.ok ? "✅" : "❌");
      html += `<ul class="dp-list dp-out-list">` + r.items.map((i) =>
        `<li><span>${icon(i)}</span><span class="dp-out-key">${CHECK_LABEL[i.key] ?? esc(i.key)}</span>` +
        `<span class="dp-out-detail${i.ok ? " dp-muted" : ""}">${esc(i.detail)}</span></li>`).join("") + `</ul>`;
      if (r.fixed?.length) html += `<div class="dp-muted">고친 것: ${esc(r.fixed.join(", "))}</div>`;
    }
    if (o.busy) html += `<div class="dp-muted">⏳ ${esc(o.busy)}</div>`;
    if (o.error) html += `<div class="dp-err">${esc(o.error)}</div>`;
    if (r?.clockedOut) return `${html}<div>퇴근했어요. 엘리베이터로 나가요.</div>${r.note ? `<div class="dp-muted">${esc(r.note)}</div>` : ""}</section>`;
    if (r && !o.busy) {
      const acts: string[] = [];
      if (r.items.some((i) => !i.ok && i.fixable)) acts.push(btn("fix", "고쳐서 퇴근", "primary"));
      acts.push(btn("force", "그래도 퇴근", "danger"), btn("cancel", "취소"));
      html += `<div class="dp-out-acts">${acts.join("")}</div>`;
    } else if (!r && !o.busy) html += `<div class="dp-out-acts">${btn("start", "다시 확인")}${btn("cancel", "취소")}</div>`;
    return `${html}</section>`;
  }

  private async doCheckout(act: "start" | "fix" | "force" | "cancel"): Promise<void> {
    const id = this.sessionId;
    if (!id || !this.api.checkout) return;
    if (act === "cancel") {
      this.out = null;
      return this.render();
    }
    const name = this.current?.name ?? "";
    const prev = this.out?.result ?? null;
    if (act === "force" && !(await ask(`${name} 그래도 퇴근할까요?`, "확인이 안 된 항목이 있어요.\n커밋·push 안 된 작업은 작업 폴더에 그대로 남아요.",
      "그래도 퇴근", { tone: "warn", rows: prev ? checkRows(prev) : undefined, danger: true }))) return;
    const set = (out: CheckoutState) => {
      if (this.sessionId !== id) return; // the panel moved on to another farmer
      this.out = out;
      this.render();
    };
    const busy = (a: "start" | "fix" | "force" | "leave") =>
      a === "fix" ? "고치는 중… (커밋·push·노션 전송)" : a === "start" ? CHECK_BUSY : "퇴근하는 중…";
    // the Notion lines are approved in their own pop-up, so the server never sends them on its own here
    const body = (a: "start" | "fix" | "force" | "leave") =>
      a === "start" ? undefined : a === "fix" ? { fix: true, notion: false } : a === "force" ? { force: true } : {};
    const notionFirst = async (r: CheckoutResult | null) => {
      if (this.api.notion && r?.items.some((i) => i.key === "notion" && !i.ok && !i.na)) await approveNotion(this.api.notion, { sessions: [id] }, name);
    };
    if (act === "fix") await notionFirst(prev);
    set({ busy: busy(act), result: prev, error: null });
    try {
      let r = await this.api.checkout(id, body(act));
      set({ busy: null, result: r, error: null });
      if (act === "start" && !r.clockedOut) {
        // the checklist in the middle of the screen: leave / fix and leave / leave anyway
        const next = await askCheckout(name, r);
        if (!next) return;
        if (next === "fix") await notionFirst(r);
        set({ busy: busy(next), result: r, error: null });
        r = await this.api.checkout(id, body(next));
      }
      set({ busy: null, result: r, error: r.clockedOut ? null : "아직 안 된 항목이 있어요" });
      await reportCheckout(name, r);
    } catch (e) {
      set({ busy: null, result: prev, error: `퇴근 실패: ${errMsg(e)}` });
      void notice(`${name} 퇴근하지 못했어요`, "bad", errMsg(e));
    }
  }
}

/** 최근 기록: one question and its whole answer in the middle of the screen */
function showTurn(name: string, t: TurnRow): Promise<unknown> {
  const body = document.createElement("div");
  body.className = "dp-turn";
  const q = document.createElement("div");
  q.className = "dp-turn-q";
  q.textContent = t.q;
  const a = document.createElement("div");
  a.className = "dp-turn-a md-view";
  a.innerHTML = t.a ? renderMarkdown(t.a) : `<p class="dp-muted">아직 답변이 없어요 (작업 중이거나 중단됨).</p>`;
  const qh = document.createElement("div");
  qh.className = "dp-turn-h";
  qh.textContent = "🙋 질문";
  const ah = document.createElement("div");
  ah.className = "dp-turn-h";
  ah.textContent = `🧑‍🌾 ${name || "Claude"}의 답변`;
  body.append(qh, q, ah, a);
  if (t.steps?.length) {
    // what was said on the way (progress notes), folded under the answer
    const d = document.createElement("details");
    d.className = "dp-turn-steps";
    const sm = document.createElement("summary");
    sm.textContent = `작업 중 남긴 메시지 ${t.steps.length}개`;
    const v = document.createElement("div");
    v.className = "md-view";
    v.innerHTML = t.steps.map((x) => renderMarkdown(x)).join("<hr>");
    d.append(sm, v);
    body.append(d);
  }
  return modal({
    title: t.q.replace(/\s+/g, " ").slice(0, 60) + (t.q.length > 60 ? "…" : ""), tone: "info", icon: "💬", wide: true,
    lead: `${hm(t.ts)}${t.tools.length ? ` · 사용한 도구: ${t.tools.slice(0, 8).join(", ")}${t.tools.length > 8 ? " …" : ""}` : ""}`,
    body, actions: [{ value: "ok", label: "닫기", kind: "primary" }],
  });
}

const CHECK_ICON = (i: CheckoutItem) => (i.na ? "➖" : i.ok ? "✅" : "❌");

/** checklist rows, what still needs a look first */
function checkRows(r: CheckoutResult): ModalRow[] {
  return [...r.items].sort((a, b) => Number(a.ok || !!a.na) - Number(b.ok || !!b.na)).map((i) => ({
    icon: CHECK_ICON(i), label: CHECK_LABEL[i.key] ?? i.key, text: i.detail, muted: i.ok || !!i.na,
  }));
}

async function askCheckout(name: string, r: CheckoutResult): Promise<"leave" | "fix" | "force" | null> {
  const open = r.items.filter((i) => !i.ok && !i.na);
  if (!open.length) {
    const ok = await ask(`${name} 퇴근할까요?`, "커밋·push·노션 기록이 모두 확인됐어요.", "퇴근하기", { tone: "ok", rows: checkRows(r) });
    return ok ? "leave" : null;
  }
  const fixable = open.some((i) => i.fixable);
  return modal<"fix" | "force">({
    title: `${name} 퇴근 전에 확인할 게 ${open.length}개 있어요`, tone: "warn",
    lead: fixable ? "[고쳐서 퇴근]을 누르면 오피스가 커밋·push를 대신 하고, 노션 기록은 미리보기로 확인받은 뒤 올려요."
      : "오피스가 대신 할 수 없는 항목이에요. 직접 처리하거나 그래도 퇴근할 수 있어요.",
    rows: checkRows(r),
    actions: [
      { value: "force", label: "그래도 퇴근", kind: "danger" },
      ...(fixable ? [{ value: "fix" as const, label: "고쳐서 퇴근", kind: "primary" as const }] : []),
    ],
  });
}

function reportCheckout(name: string, r: CheckoutResult): Promise<unknown> {
  const fixed = r.fixed?.length ? [{ icon: "🛠", label: "고친 것", text: r.fixed.join(", ") }] : [];
  if (r.clockedOut) {
    return notice(`${name} 퇴근했어요`, r.note ? "warn" : "ok", r.note ?? "엘리베이터로 나가요. claude --resume으로 언제든 이어갈 수 있어요.",
      [...fixed, ...checkRows(r)]);
  }
  return notice(`${name} 아직 퇴근하지 못했어요`, "warn", "안 된 항목을 확인해 주세요.", [...fixed, ...checkRows(r)]);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
