// 오른쪽 "커맨드 센터": 고른 세션에 대해 할 수 있는 일을 탭으로 모아 둔 창.
//  [터미널] 진짜 pty에서 도는 claude (server/pty.ts + ptyview.ts) - 터미널에서 쓰는 것과 똑같습니다.
//  [기록]   그 세션이 주고받은 질문·도구·답변 (Claude Code transcript)
//  [할 일] [기억] [계정] [층]  - ccpanes.ts (오피스가 하던 일을 이 창에서 바로)
// 맨 아래 입력줄은 지금 보는 대상에게 그대로 갑니다 (웹 터미널이면 pty에, -p 세션이면 메시지로).
// 웹에서 연 터미널은 --session-id로 띄우므로 터미널 id = 세션 id이고, 그래서 오피스의 농부와 바로 이어집니다.
// 다른 터미널에서 돌던 세션은 "이어받기"(claude --resume)로 이 창에서 계속할 수 있어요.
import "./terminal.css";
import type { AccountView, FloorView, SessionView, TerminalView } from "../../shared/types.ts";
import type { CcApi, CcCtx } from "./ccpanes.ts";
import { AccountPane, CommandsPane, RecordPane, TasksPane, TodoPane } from "./ccpanes.ts";
import { DepGraphPane } from "./depgraphpane.ts";
import { GraphPane } from "./graphpane.ts";
import { TreePane } from "./treepane.ts";
import type { Pane } from "./ccpanes.ts";
import type { TurnRow } from "./panel.ts";
import { PtyView } from "./ptyview.ts";
import { STATE_LABEL } from "./progress.ts";

export interface TermApi {
  /** GET /api/sessions/:id/turns (최신 턴이 앞) */
  turns(sessionId: string): Promise<TurnRow[]>;
  /** 웹에서 -p로 띄운 세션에만: 지시 보내기 */
  send?(sessionId: string, text: string): Promise<void>;
  /** 웹에서 -p로 띄운 세션에만: 중단 */
  stop?(sessionId: string): Promise<void>;
  /** 머리말의 "자세히" (세션 상세 패널) */
  detail?(s: SessionView): void;
  /** 진짜 터미널 열기: resume이 있으면 그 세션 이어받기, 없으면 이 층에서 새로 */
  openTerminal(opts: { floor?: string | null; resume?: string | null; account?: string | null }): Promise<TerminalView>;
  /** 터미널 닫기 (claude 종료) */
  killTerminal(id: string): Promise<void>;
  /** WebSocket에 쓸 토큰 */
  token(): Promise<string>;
  /** 새 터미널을 열 층 */
  currentFloor(): string | null;
  /** 파일을 이 PC에 올리고 저장된 경로를 돌려줍니다 (경로를 터미널에 넣어 주려고) */
  upload(file: File): Promise<{ path: string }>;
  /** 할 일·기억·계정·층 탭이 쓰는 것들 (ccpanes.ts) */
  cc: CcApi;
}

type Kind = "ask" | "tool" | "step" | "answer" | "note";
interface Line { kind: Kind; text: string; ts: number }
type Tab = "pty" | "log" | "tasks" | "todo" | "tree" | "dep" | "act" | "account" | "cmd";

/** 아이콘 + 이름 버튼 (참고 화면처럼 여러 줄로) */
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: "pty", label: "터미널", icon: "▸" },
  { key: "log", label: "기록", icon: "⌕" },
  { key: "tasks", label: "목표", icon: "◎" },
  { key: "todo", label: "할 일", icon: "✓" },
  { key: "tree", label: "폴더", icon: "▦" },
  { key: "dep", label: "그래프", icon: "◈" },
  { key: "act", label: "활동", icon: "∿" },
  { key: "account", label: "계정", icon: "☺" },
  { key: "cmd", label: "명령어", icon: "⌘" },
];

const MARK: Record<Kind, string> = { ask: "❯", tool: "⚙", step: "·", answer: "✦", note: "!" };
const FOLD_KEY = "aio.term";
const WIDE_KEY = "aio.term.wide";
const HUGE_KEY = "aio.term.huge";
const REFETCH_MS = 3000;
const POLL_MS = 10_000;
const MAX_LINES = 400;
const ACTIVE = new Set<SessionView["state"]>(["thinking", "working", "waiting"]);

const hex = (c: number) => "#" + ((c >>> 0) & 0xffffff).toString(16).padStart(6, "0");
function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
function hm(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Terminal {
  /** 패널 폭이 바뀜 (가운데 캔버스 다시 맞추기) */
  onFold?: () => void;
  /** 이 id를 고른 것으로 쳐 달라고 알림 (새 터미널을 열었을 때) */
  onSelect?: (id: string) => void;

  private api: TermApi;
  private el: HTMLElement;
  private dot: HTMLElement;
  private nameEl: HTMLElement;
  private subEl: HTMLElement;
  private stateEl: HTMLElement;
  private tabsEl: HTMLElement;
  private actsEl: HTMLElement;
  private pickEl: HTMLSelectElement;
  private fontEl: HTMLElement;
  private fileEl: HTMLInputElement;
  /** 지금 떠 있는 입력줄 (파일 경로를 여기에 넣어 줍니다) */
  private input: HTMLTextAreaElement | null = null;
  private noteEl: HTMLElement;
  private ptyEl: HTMLElement;
  private bodyEl: HTMLElement;
  private footEl: HTMLElement;
  private pty: PtyView;
  /** 탭별 내용 (터미널·기록은 직접, 나머지는 ccpanes.ts) */
  private panes: Partial<Record<Tab, Pane>> = {};
  private ctx: CcCtx = { session: null, sessions: [], floors: [], accounts: [], mode: "auto", floor: null };

  /** 보고 있는 대상: 세션 id이자 터미널 id */
  private id: string | null = null;
  private s: SessionView | null = null;
  private terms = new Map<string, TerminalView>();
  private tab: Tab = "pty";
  /** 사용자가 직접 고른 탭인지 (자동 전환을 멈춤) */
  private pinned = false;
  private busy = "";
  private error = "";
  /** 한 줄 안내 (대화를 복제해서 열었을 때 등) */
  private notice = "";
  private accounts: AccountView[] = [];
  /** 터미널 화면을 못 띄운 이유 (붙기를 무한히 다시 시도하지 않게 들고 있음) */
  private ptyFail: string | null = null;
  /** 여러 개가 열려 있을 때 사용자가 고른 터미널 */
  private picked: string | null = null;
  /** 터미널을 자동으로 여는 중 / 못 연 이유 (층마다 한 번만 시도) */
  private opening = false;
  private openFail = "";
  private triedFloor: string | null = null;

  /** transcript에서 읽은 기록 */
  private history: Line[] = [];
  /** 그 뒤로 SSE에서 받아 붙인 줄 */
  private live: Line[] = [];
  private lastTool: string | null = null;
  private lastState: SessionView["state"] | null = null;
  private lastFetch = 0;
  private seq = 0;
  private footMode = "";
  private sending = false;

  constructor(host: HTMLElement, api: TermApi) {
    this.api = api;
    this.el = host;
    this.el.innerHTML = `
      <div class="tm-head">
        <span class="tm-dot"></span>
        <div class="tm-title"><div class="tm-name">터미널</div><div class="tm-sub">세션을 고르세요</div></div>
        <span class="tm-state"></span>
        <button class="tm-btn tm-wide" type="button" title="넓게 / 좁게">⇔</button>
        <button class="tm-btn tm-huge" type="button" title="가운데 오피스까지 덮기 / 되돌리기">⛶</button>
        <span class="tm-tab">터미널</span>
        <button class="tm-btn tm-fold" type="button" title="접기/펼치기" aria-label="터미널 접기">›</button>
      </div>
      <div class="tm-bar">
        <div class="tm-tabs">` +
          TABS.map((t) => `<button class="tm-tb${t.key === "pty" ? " on" : ""}" type="button" data-tab="${t.key}">` +
            `<span class="tm-ti">${t.icon}</span>${t.label}</button>`).join("") +
        `</div>
        <div class="tm-barrow">
        <span class="tm-font" title="터미널 글자 크기">
          <button class="tm-fb" type="button" data-act="font-" aria-label="글자 작게">−</button>
          <b class="tm-fsz">12px</b>
          <button class="tm-fb" type="button" data-act="font+" aria-label="글자 크게">+</button>
        </span>
        <input class="tm-file" type="file" multiple hidden>
        <select class="tm-pick" title="열려 있는 터미널"></select>
        <div class="tm-acts"></div>
        </div>
      </div>
      <div class="tm-note" hidden></div>
      <div class="tm-panes">
        <div class="tm-pty"></div>
      </div>
      <div class="tm-foot"></div>`;
    this.dot = this.el.querySelector(".tm-dot")!;
    this.nameEl = this.el.querySelector(".tm-name")!;
    this.subEl = this.el.querySelector(".tm-sub")!;
    this.stateEl = this.el.querySelector(".tm-state")!;
    this.tabsEl = this.el.querySelector(".tm-tabs")!;
    this.actsEl = this.el.querySelector(".tm-acts")!;
    this.pickEl = this.el.querySelector(".tm-pick")!;
    this.fontEl = this.el.querySelector(".tm-fsz")!;
    this.fileEl = this.el.querySelector(".tm-file")!;
    this.fileEl.addEventListener("change", () => {
      void this.sendFiles([...(this.fileEl.files ?? [])]);
      this.fileEl.value = "";
    });
    this.el.querySelector(".tm-font")!.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (!act) return;
      this.pty.setFontSize(this.pty.fontSize + (act === "font+" ? 1 : -1));
      this.fontEl.textContent = `${this.pty.fontSize}px`;
    });
    this.pickEl.addEventListener("change", () => {
      this.picked = this.pickEl.value || null;
      this.tab = "pty";
      this.pinned = true;
      this.render();
    });
    this.noteEl = this.el.querySelector(".tm-note")!;
    this.ptyEl = this.el.querySelector(".tm-pty")!;
    this.footEl = this.el.querySelector(".tm-foot")!;
    // 터미널 위로 끌어다 놓아도 됩니다
    for (const ev of ["dragover", "dragenter"]) {
      this.ptyEl.addEventListener(ev, (e) => {
        e.preventDefault();
        this.ptyEl.classList.add("drop");
      });
    }
    for (const ev of ["dragleave", "drop"]) {
      this.ptyEl.addEventListener(ev, () => this.ptyEl.classList.remove("drop"));
    }
    this.ptyEl.addEventListener("drop", (e) => {
      const dt = (e as DragEvent).dataTransfer;
      // 명령어 탭에서 끌어온 카드 → 바로 실행
      const cmd = dt?.getData("application/x-office-command");
      if (cmd) {
        e.preventDefault();
        this.notice = `명령 실행: ${cmd}`;
        return this.sendToTerminal(cmd, true);
      }
      // [폴더] 탭에서 끌어온 파일·폴더 → 경로만 입력줄에 (실행하지 않습니다)
      const p = dt?.getData("application/x-office-path");
      if (p) {
        e.preventDefault();
        return this.sendToTerminal(/[\s'"]/.test(p) ? `'${p.replace(/'/g, `'\\''`)}'` : p, false);
      }
      const files = [...(dt?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      void this.sendFiles(files);
    });
    this.pty = new PtyView(this.ptyEl);
    this.pty.onExit = () => this.render();
    this.pty.onReady = () => this.flushPending(); // 터미널이 붙으면 기다리던 입력을 보냅니다
    const panesEl = this.el.querySelector(".tm-panes")!;
    // [기록] 탭은 "그 세션의 기록 + 지난 대화 검색"을 한 칸에 담습니다 (ccpanes.ts RecordPane)
    const record = new RecordPane(api.cc);
    this.bodyEl = record.logEl;
    this.panes = {
      log: record, tasks: new TasksPane(api.cc), todo: new TodoPane(api.cc),
      account: new AccountPane(api.cc), tree: new TreePane(api.cc), cmd: new CommandsPane(api.cc),
      act: new GraphPane(api.cc), dep: new DepGraphPane(api.cc),
    };
    for (const pane of Object.values(this.panes)) panesEl.appendChild(pane.el);

    this.el.querySelector(".tm-fold")!.addEventListener("click", () =>
      this.setFolded(!document.body.classList.contains("term-off")));
    this.el.querySelector(".tm-wide")!.addEventListener("click", () => this.setWide(!document.body.classList.contains("term-wide")));
    this.el.querySelector(".tm-huge")!.addEventListener("click", () => this.setHuge(!document.body.classList.contains("term-huge")));
    this.tabsEl.addEventListener("click", (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab as Tab | undefined;
      if (!tab || tab === this.tab) return;
      this.tab = tab;
      this.pinned = true;
      this.render();
    });
    this.actsEl.addEventListener("click", (e) => void this.onAction(e));
    this.ptyEl.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".tm-act")) void this.onAction(e);
      else this.pty.focus();
    });
    // 긴 답변 펼치기
    this.bodyEl.addEventListener("click", (e) => {
      (e.target as HTMLElement).closest<HTMLElement>(".tm-answer, .tm-step")?.classList.toggle("open");
    });
    new ResizeObserver(() => this.pty.resize()).observe(this.ptyEl);
    setInterval(() => {
      if (this.s && ACTIVE.has(this.s.state)) void this.load(this.s.id);
    }, POLL_MS);
  }

  get sessionId(): string | null {
    return this.id;
  }

  /**
   * 밖에서 터미널에 글을 넣습니다 (명령어 탭의 [실행]·끌어다 놓기).
   * run이면 Enter까지 눌러 바로 실행하고, 아니면 아래 입력줄에 넣어만 둡니다.
   */
  sendToTerminal(text: string, run: boolean): void {
    this.tab = "pty";
    this.pinned = true;
    this.render(); // 터미널이 없으면 여기서 자동으로 열립니다
    if (!this.shown() || !this.pty.ready) {
      // 아직 붙는 중: 화면이 붙으면(onReady) 그때 보냅니다
      this.pending = { text, run };
      return;
    }
    if (run) this.pty.type(`${text}\r`);
    else this.insert(`${text} `);
  }

  /** 터미널이 열리기를 기다리는 입력 */
  private pending: { text: string; run: boolean } | null = null;

  private flushPending(): void {
    const p = this.pending;
    if (!p || !this.shown() || !this.pty.ready) return;
    this.pending = null;
    if (p.run) this.pty.type(`${p.text}\r`);
    else this.insert(`${p.text} `);
  }

  /** 밖에서 탭을 바꿔 줍니다 (그래프 → 기록) */
  openTab(tab: Tab): void {
    this.tab = tab;
    this.pinned = true;
    this.render();
  }

  /** 다른 탭(계정 탭)에서 연 터미널을 이 창에 띄웁니다 */
  openedFromPane(t: TerminalView): void {
    this.open(t, `${this.accountName(t.account)} 계정으로 터미널을 열었어요. 여기서 claude를 실행하면 그 계정으로 돕니다.`);
  }

  /** 쓸 수 있는 Claude 계정 (서버 SSE) */
  setAccounts(list: AccountView[], mode: CcCtx["mode"] = this.ctx.mode): void {
    this.accounts = list;
    this.ctx = { ...this.ctx, accounts: list, mode };
    if (this.tab === "account") this.panes.account?.update({ ...this.ctx, session: this.s });
  }

  /** 탭들이 쓰는 바깥 상태 (층 목록, 세션 전체, 보고 있는 층) */
  setContext(ctx: { sessions: SessionView[]; floors: FloorView[]; floor: string | null }): void {
    const moved = ctx.floor !== this.ctx.floor;
    this.ctx = { ...this.ctx, ...ctx };
    if (moved) {
      this.picked = null;
      this.triedFloor = null;
      this.openFail = "";
      this.render();
    }
    if (!this.el.querySelector(".tm-panes")) return;
    this.panes[this.tab]?.update({ ...this.ctx, session: this.s });
  }

  /** 지금 살아 있는 터미널들 (서버 SSE) */
  setTerminals(list: TerminalView[]): void {
    this.terms = new Map(list.map((t) => [t.id, t]));
    this.render();
  }

  /** 이 id의 터미널이 돌고 있나 */
  private liveTerm(id: string | null): TerminalView | null {
    const t = id ? this.terms.get(id) : null;
    return t && t.exitCode === null ? t : null;
  }

  private liveList(): TerminalView[] {
    return [...this.terms.values()].filter((t) => t.exitCode === null);
  }

  /**
   * 지금 화면에 띄울 터미널.
   * 고른 세션이 웹에서 띄운 claude면 그 창, 아니면 이 층에서 열려 있는 터미널(셸)입니다.
   */
  private shown(): TerminalView | null {
    const own = this.liveTerm(this.id);
    if (own) return own;
    const picked = this.liveTerm(this.picked);
    if (picked && picked.floor === this.ctx.floor) return picked;
    const here = this.liveList().filter((t) => t.floor === this.ctx.floor);
    return here.length ? here[here.length - 1] : null;
  }

  /** 세션(또는 방금 연 터미널)을 보여 줍니다 */
  select(id: string | null, s: SessionView | null): void {
    const same = this.id === id;
    this.id = id;
    this.s = s;
    if (!same) {
      this.history = [];
      this.live = [];
      this.lastTool = s?.tool ?? null;
      this.lastFetch = 0;
      this.pinned = false;
      this.error = "";
      this.notice = "";
      this.ptyFail = null;
      this.tab = "pty"; // 오른쪽 창은 늘 터미널이 먼저 (기록은 탭으로)
    }
    this.lastState = s?.state ?? null;
    this.render();
    if (id && s) void this.load(id, !same);
  }

  clear(): void {
    this.pty.detach();
    this.select(null, null);
  }

  /** 서버에서 세션 소식이 올 때마다 (보고 있는 세션만 반영) */
  update(s: SessionView): void {
    if (this.id !== s.id) return;
    const prev = this.lastState;
    this.s = s;
    this.lastState = s.state;
    if (s.tool && s.tool !== this.lastTool) {
      this.lastTool = s.tool;
      this.push({ kind: "tool", text: s.tool, ts: Date.now() });
    }
    this.render();
    if (prev !== s.state) void this.load(s.id);
  }

  setFolded(off: boolean): void {
    if (off) document.body.classList.remove("term-huge"); // 접을 땐 덮기도 풉니다
    document.body.classList.toggle("term-off", off);
    this.el.querySelector(".tm-fold")!.textContent = off ? "‹" : "›";
    try {
      localStorage.setItem(FOLD_KEY, off ? "0" : "1");
    } catch {
      // 시크릿 창: 기억만 안 됨
    }
    this.onFold?.();
    this.render();
  }

  private setWide(on: boolean): void {
    // ⇔ 는 정해진 너비로 맞춥니다 (분할선으로 끌어 둔 너비는 지웁니다)
    document.documentElement.style.removeProperty("--term-user");
    document.body.classList.toggle("term-wide", on);
    try {
      localStorage.setItem(WIDE_KEY, on ? "1" : "0");
    } catch {
      // 기억만 안 됨
    }
    this.onFold?.();
    this.pty.resize();
  }

  /** 터미널로 가운데 오피스까지 덮기 (오피스는 그대로 돌고, 자리만 내줍니다) */
  private setHuge(on: boolean): void {
    document.body.classList.toggle("term-huge", on);
    if (on) document.body.classList.remove("term-off");
    this.el.querySelector(".tm-huge")!.textContent = on ? "⛶" : "⛶";
    this.el.querySelector(".tm-huge")!.classList.toggle("on", on);
    try {
      localStorage.setItem(HUGE_KEY, on ? "1" : "0");
    } catch {
      // 기억만 안 됨
    }
    this.onFold?.();
    this.pty.resize();
  }

  /** 시작할 때: 접힘·넓게 상태 되살리기 (처음이면 창 너비로 정함) */
  restoreFold(narrowBelow: number): void {
    let saved: string | null = null;
    let wide: string | null = null;
    let huge: string | null = null;
    try {
      saved = localStorage.getItem(FOLD_KEY);
      wide = localStorage.getItem(WIDE_KEY);
      huge = localStorage.getItem(HUGE_KEY);
    } catch {
      saved = null;
    }
    const off = saved === null ? window.innerWidth < narrowBelow : saved === "0";
    document.body.classList.toggle("term-off", off && huge !== "1");
    document.body.classList.toggle("term-wide", wide === "1");
    document.body.classList.toggle("term-huge", huge === "1");
    this.el.querySelector(".tm-huge")!.classList.toggle("on", huge === "1");
    this.el.querySelector(".tm-fold")!.textContent = off ? "‹" : "›";
  }

  // ---- 버튼 ----

  private async onAction(e: Event): Promise<void> {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (!act || this.busy) return;
    e.preventDefault();
    this.error = "";
    try {
      if (act === "new") {
        this.busy = "터미널 여는 중…";
        this.openFail = "";
        this.render();
        const t = await this.api.openTerminal({ floor: this.api.currentFloor() });
        this.open(t, "");
      } else if (act === "resume" && this.id) {
        // 터미널답게: 명령을 창에 넣어 줍니다. 사람이 Enter만 누르면 돼요.
        const alive = this.s?.state !== "ended";
        const cmd = `claude --resume ${this.id}${alive ? " --fork-session" : ""}`;
        const term = this.shown();
        if (term && term.kind === "shell") {
          this.pty.type(cmd);
          this.tab = "pty";
          this.pinned = true;
          this.notice = alive
            ? "원본이 아직 돌고 있어서 --fork-session(대화 복제)을 붙였어요. Enter를 누르면 시작합니다."
            : "Enter를 누르면 이 대화를 그대로 이어갑니다.";
        } else {
          this.busy = "이어받는 중…";
          this.render();
          const t = await this.api.openTerminal({ resume: this.id, account: this.s?.account ?? null });
          this.open(t, t.forkedFrom
            ? "원본이 다른 창에서 돌고 있어서, 대화를 복제해 새 세션으로 열었어요. (원본은 그대로 돕니다)"
            : "같은 세션을 이 창에서 이어갑니다.");
        }
      } else if (act === "kill") {
        const term = this.shown();
        if (!term) return;
        if (!confirm(term.kind === "shell" ? "이 터미널을 닫을까요?" : "이 터미널의 claude를 끝낼까요? 대화 기록은 남습니다.")) return;
        this.busy = "닫는 중…";
        this.render();
        await this.api.killTerminal(term.id);
        this.pty.detach();
        this.terms.delete(term.id);
        if (this.picked === term.id) this.picked = null;
        this.triedFloor = null; // 닫았으면 다음에 다시 열 수 있게
      }
    } catch (err) {
      this.error = errMsg(err);
    } finally {
      this.busy = "";
      this.render();
    }
  }

  /** 새로 연 터미널을 이 창에 띄우고, 고른 것으로도 표시합니다 */
  private open(t: TerminalView, note: string): void {
    this.terms.set(t.id, t);
    this.picked = t.id;
    this.openFail = "";
    if (t.kind === "claude") {
      // claude 터미널은 그 자체가 세션이라 오피스에서도 그 농부를 고릅니다
      this.onSelect?.(t.id);
      this.select(t.id, null);
    }
    this.tab = "pty";
    this.pinned = true;
    this.notice = note;
    this.render();
  }

  private accountName(name: string | null): string {
    if (!name) return "기본";
    const a = this.accounts.find((x) => x.name === name);
    return a?.label ?? a?.name ?? name;
  }

  /**
   * 고른(또는 끌어다 놓은) 파일을 이 PC에 올리고, 저장된 경로를 아래 입력줄에 넣어 줍니다.
   * 브라우저는 파일의 진짜 경로를 알려 주지 않아서 이렇게 돌아갑니다.
   */
  private async sendFiles(files: File[]): Promise<void> {
    if (!files.length || this.busy) return;
    if (!this.shown()) {
      this.error = "터미널이 열려 있어야 파일을 넣을 수 있어요.";
      return this.render();
    }
    this.busy = files.length > 1 ? `파일 ${files.length}개 올리는 중…` : "파일 올리는 중…";
    this.error = "";
    this.render();
    const paths: string[] = [];
    try {
      for (const f of files) paths.push((await this.api.upload(f)).path);
    } catch (e) {
      this.error = `올리지 못했어요: ${errMsg(e)}`;
    }
    this.busy = "";
    if (paths.length) {
      const quoted = paths.map((p) => (/[\s'"$`\\]/.test(p) ? `'${p.replace(/'/g, `'\\''`)}'` : p));
      this.tab = "pty";
      this.pinned = true;
      this.notice = `파일 ${paths.length}개를 올렸어요. 입력줄에 들어간 경로 뒤에 할 말을 덧붙여 보내세요.`;
      this.render(); // 입력줄을 먼저 그린 뒤 거기에 넣습니다
      this.insert(`${quoted.join(" ")} `);
      return;
    }
    this.render();
  }

  /** 입력줄의 커서 자리에 글을 넣습니다 (파일 경로) */
  private insert(text: string): void {
    const ta = this.input;
    if (!ta) {
      this.pty.type(text); // 입력줄이 없으면 터미널에 바로
      return;
    }
    const at = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? at;
    ta.value = `${ta.value.slice(0, at)}${text}${ta.value.slice(end)}`;
    const pos = at + text.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
  }

  /** 열려 있는 터미널이 여럿이면 고를 수 있게 */
  private renderPicker(shown: TerminalView | null): void {
    const list = this.liveList();
    this.pickEl.hidden = list.length < 2;
    if (list.length < 2) return;
    const name = (t: TerminalView) => {
      const floor = this.ctx.floors.find((f) => f.key === t.floor);
      const who = this.ctx.sessions.find((x) => x.id === t.id);
      return t.kind === "shell"
        ? `셸 · ${floor?.name ?? t.cwd.split("/").pop() ?? ""}`
        : `claude · ${who?.name ?? floor?.name ?? ""}`;
    };
    const sig = list.map((t) => t.id).join("|") + `>${shown?.id ?? ""}`;
    if (this.pickEl.dataset.sig === sig) return;
    this.pickEl.dataset.sig = sig;
    this.pickEl.innerHTML = list.map((t, i) =>
      `<option value="${esc(t.id)}"${t.id === shown?.id ? " selected" : ""}>${i + 1}. ${esc(name(t))}</option>`).join("");
  }

  // ---- 그리기 ----

  private render(): void {
    const s = this.s;
    const live = this.shown();
    if (!this.pinned && live && this.tab !== "pty") this.tab = "pty";

    // 머리말
    this.dot.style.background = s ? hex(s.color) : live ? "#9fd98f" : "#6b625a";
    if (s) {
      this.nameEl.textContent = `${s.name} — ${s.project}`;
      // 세션 이야기와 "지금 띄워 둔 터미널" 이야기를 섞지 않게 나눠 적습니다
      const bits = [s.title ?? "", s.branch ?? "",
        this.liveTerm(s.id) ? "웹 터미널" : s.managed ? "웹 세션(-p)" : "내 터미널 세션",
        `${this.accountName(s.account ?? null)} 계정`];
      if (live && live.id !== s.id) bits.push(`열린 터미널: ${this.accountName(live.account)} 계정`);
      this.subEl.textContent = bits.filter(Boolean).join(" · ");
      this.subEl.title = s.cwd;
      this.stateEl.textContent = STATE_LABEL[s.state] ?? s.state;
      this.stateEl.className = `tm-state ${s.state}`;
    } else if (live) {
      this.nameEl.textContent = live.kind === "shell" ? "터미널" : "새 터미널";
      this.subEl.textContent = live.cwd;
      this.subEl.title = live.cwd;
      this.stateEl.textContent = live.kind === "shell" ? "셸" : "시작 중";
      this.stateEl.className = "tm-state";
    } else {
      this.nameEl.textContent = "터미널";
      this.subEl.textContent = "세션을 고르세요";
      this.subEl.title = "";
      this.stateEl.textContent = "";
      this.stateEl.className = "tm-state";
    }

    this.noteEl.hidden = !this.notice;
    this.noteEl.textContent = this.notice;

    // 탭과 버튼
    for (const b of this.tabsEl.querySelectorAll<HTMLElement>("[data-tab]")) {
      b.classList.toggle("on", b.dataset.tab === this.tab);
    }
    this.tabsEl.querySelector<HTMLElement>('[data-tab="pty"]')!.classList.toggle("dot-on", !!live);
    this.renderPicker(live);
    this.fontEl.textContent = `${this.pty.fontSize}px`;
    const acts: string[] = [];
    if (s && !s.managed && !this.liveTerm(s.id)) {
      acts.push(`<button class="tm-btn tm-act" type="button" data-act="resume" title="claude --resume 명령을 터미널에 넣어 줍니다">이어받기</button>`);
    }
    if (live) acts.push(`<button class="tm-btn tm-act danger" type="button" data-act="kill" title="이 터미널 닫기">닫기</button>`);
    acts.push(`<button class="tm-btn tm-act go" type="button" data-act="new" title="이 층 폴더에서 터미널 새로 열기">＋ 터미널</button>`);
    this.actsEl.innerHTML = (this.busy ? `<span class="tm-busy">${esc(this.busy)}</span>` : "") +
      (this.error ? `<span class="tm-err">${esc(this.error)}</span>` : "") + acts.join("");

    // 본문: 탭 하나만 보이게
    const showPty = this.tab === "pty";
    this.ptyEl.hidden = !showPty;
    for (const [key, pane] of Object.entries(this.panes)) pane.el.hidden = key !== this.tab;
    if (showPty) this.renderPty(live);
    else this.pty.detach();
    if (this.tab === "log") this.drawLog();
    this.panes[this.tab]?.update({ ...this.ctx, session: this.s });
    this.foot();
  }

  /**
   * 터미널 탭은 늘 "진짜 터미널"입니다. 이 층에 열린 터미널이 없으면 바로 하나 띄웁니다
   * (내 로그인 셸 그대로라, claude1 / claude2 같은 별명도 터미널 창에서와 똑같이 먹힙니다).
   */
  private renderPty(shown: TerminalView | null): void {
    const folded = document.body.classList.contains("term-off");
    if (folded) {
      this.pty.detach();
      return;
    }
    if (shown && !this.ptyFail) {
      this.ptyEl.classList.add("on");
      this.ptyEl.querySelector(".tm-shell")?.remove();
      void this.api.token()
        .then((t) => this.pty.open(shown.id, t))
        .then(() => this.flushPending()) // 이미 붙어 있던 터미널이면 여기서 바로
        .catch((e) => {
          this.ptyFail = errMsg(e);
          this.render();
        });
      return;
    }
    this.pty.detach();
    this.ptyEl.classList.remove("on");
    if (!shown && !this.ptyFail) {
      void this.autoOpen();
      this.ptyEl.innerHTML = `<div class="tm-shell"><div class="tm-sline tm-dim">${esc(this.openFail || "터미널 여는 중…")}</div>` +
        (this.openFail ? `<div class="tm-sacts"><button class="tm-btn tm-act go" type="button" data-act="new">다시 열기</button></div>` : "") +
        `</div>`;
      return;
    }
    this.ptyEl.innerHTML = `<div class="tm-shell"><div class="tm-sline tm-dim">터미널 화면을 띄우지 못했어요: ${esc(this.ptyFail ?? "")}</div>` +
      `<div class="tm-sacts"><button class="tm-btn tm-act go" type="button" data-act="new">새 터미널</button></div></div>`;
  }

  /** 이 층에 터미널이 없으면 하나 띄웁니다 (층마다 한 번만 시도) */
  private async autoOpen(): Promise<void> {
    const floor = this.ctx.floor;
    if (this.opening || this.busy || this.triedFloor === floor) return;
    this.opening = true;
    this.triedFloor = floor;
    try {
      const t = await this.api.openTerminal({ floor });
      this.terms.set(t.id, t);
      this.picked = t.id;
      this.openFail = "";
    } catch (e) {
      this.openFail = `터미널을 열지 못했어요: ${errMsg(e)}`;
    } finally {
      this.opening = false;
      this.render();
    }
  }

  private push(l: Line): void {
    this.live.push(l);
    if (this.live.length > MAX_LINES) this.live.splice(0, this.live.length - MAX_LINES);
  }

  private async load(id: string, force = false): Promise<void> {
    if (!force && Date.now() - this.lastFetch < REFETCH_MS) return;
    this.lastFetch = Date.now();
    const seq = ++this.seq;
    let rows: TurnRow[] = [];
    try {
      rows = await this.api.turns(id);
    } catch {
      return;
    }
    if (seq !== this.seq || this.id !== id) return;
    this.history = linesOf(Array.isArray(rows) ? rows : []);
    // transcript에 이미 들어온 줄은 붙여 둔 live 줄에서 뺌 (같은 도구가 두 번 보이지 않게)
    const newest = this.history.length ? this.history[this.history.length - 1].ts : 0;
    this.live = this.live.filter((l) => l.ts > newest);
    if (this.tab === "log") this.drawLog();
  }

  private drawLog(): void {
    const s = this.s;
    const lines = [...this.history, ...this.live].slice(-MAX_LINES);
    const html = lines.map((l) =>
      `<div class="tm-l tm-${l.kind}"><span class="tm-ts">${hm(l.ts)}</span>` +
      `<span class="tm-mk">${MARK[l.kind]}</span><span class="tm-txt">${esc(l.text)}</span></div>`).join("");
    const live = s && ACTIVE.has(s.state)
      ? `<div class="tm-l tm-live"><span class="tm-ts">${hm(Date.now())}</span><span class="tm-mk">▸</span>` +
        `<span class="tm-txt">${esc(s.state === "waiting" ? (s.bubble ?? "확인을 기다리는 중") : `${STATE_LABEL[s.state]}${s.tool ? ` · ${s.tool}` : ""}`)}</span></div>`
      : "";
    const empty = !lines.length && !live
      ? `<div class="tm-empty">${s ? "아직 주고받은 기록이 없어요." : "왼쪽 진행바나 가운데 농부를 누르면 그 세션의 기록이 여기 나옵니다."}</div>`
      : "";
    const atBottom = this.bodyEl.scrollTop + this.bodyEl.clientHeight >= this.bodyEl.scrollHeight - 40;
    this.bodyEl.innerHTML = html + live + empty;
    if (atBottom) this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
  }

  /**
   * 맨 아래 입력줄. 터미널이 열려 있으면 그 터미널로, 웹에서 -p로 띄운 세션이면 메시지로 갑니다.
   * 📎로 고른 파일은 이 PC에 올린 뒤 그 경로가 이 입력줄에 들어옵니다 (할 말을 덧붙여 보내면 됨).
   */
  private foot(): void {
    const s = this.s;
    const target: "pty" | "msg" | "none" = this.shown()
      ? "pty"
      : this.api.send && s?.managed === true && s.state !== "ended" ? "msg" : "none";
    const canStop = !!this.api.stop && s?.managed === true;
    const mode = `${this.id}|${target}|${canStop}`;
    if (mode !== this.footMode) {
      this.footMode = mode;
      this.buildFoot(target, canStop);
    }
    const stop = this.footEl.querySelector<HTMLButtonElement>(".tm-btn.stop");
    if (stop) stop.hidden = !(s && ACTIVE.has(s.state));
  }

  private buildFoot(target: "pty" | "msg" | "none", canStop: boolean): void {
    this.footEl.textContent = "";
    this.input = null;
    if (target === "none" && !canStop) {
      const hint = document.createElement("div");
      hint.className = "tm-hint";
      hint.textContent = "터미널이 열리면 여기로 보낼 수 있어요.";
      this.footEl.appendChild(hint);
      return;
    }
    const canSend = target !== "none";
    const wrap = document.createElement("div");
    wrap.className = "tm-prompt";
    const mark = document.createElement("span");
    mark.textContent = "❯";
    const ta = document.createElement("textarea");
    ta.placeholder = target === "pty"
      ? "터미널에 보낼 말 (Enter 보내기, Shift+Enter 줄바꿈, 📎로 파일 첨부)"
      : "지시 입력 (Enter 보내기, Shift+Enter 줄바꿈)";
    ta.disabled = !canSend;
    wrap.append(mark, ta);
    this.footEl.appendChild(wrap);
    this.input = ta;

    const err = document.createElement("span");
    err.className = "tm-err";
    const row = document.createElement("div");
    row.className = "tm-row";
    row.appendChild(err);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tm-btn go";
    btn.textContent = "보내기";
    btn.disabled = !canSend;
    // 📎 파일 첨부: 올린 파일의 경로가 이 입력줄에 들어옵니다
    const clip = document.createElement("button");
    clip.type = "button";
    clip.className = "tm-btn tm-clip";
    clip.title = "파일 첨부 (경로를 입력줄에 넣어 줍니다)";
    clip.textContent = "📎";
    clip.disabled = !canSend;
    clip.addEventListener("click", () => this.fileEl.click());
    row.insertBefore(clip, err);

    const send = async () => {
      const id = this.id;
      const text = ta.value.trim();
      if (!text || this.sending) return;
      if (target === "pty") {
        this.pty.type(`${text}\r`);
        ta.value = "";
        if (this.tab !== "pty") {
          this.tab = "pty";
          this.pinned = true;
          this.render();
        }
        return;
      }
      if (!id || !this.api.send) return;
      this.sending = true;
      ta.disabled = btn.disabled = true;
      err.textContent = "";
      this.push({ kind: "ask", text, ts: Date.now() });
      if (this.tab === "log") this.drawLog();
      try {
        await this.api.send(id, text);
        if (this.id === id) ta.value = "";
      } catch (e) {
        err.textContent = `보내지 못했어요: ${errMsg(e)}`;
      } finally {
        this.sending = false;
        ta.disabled = btn.disabled = false;
        if (this.id === id) ta.focus();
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

    if (canStop) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tm-btn stop";
      b.textContent = "중단";
      b.addEventListener("click", async () => {
        const id = this.id;
        if (!id || !this.api.stop) return;
        b.disabled = true;
        err.textContent = "";
        try {
          await this.api.stop(id);
        } catch (e) {
          err.textContent = `중단 실패: ${errMsg(e)}`;
        }
        b.disabled = false;
      });
      row.appendChild(b);
    }
    this.footEl.appendChild(row);
  }
}

/** 턴 목록(최신 앞)을 기록 줄(오래된 것부터)로 */
export function linesOf(rows: TurnRow[]): Line[] {
  const out: Line[] = [];
  for (const t of [...rows].reverse()) {
    if (t.q) out.push({ kind: "ask", text: t.q, ts: t.ts });
    for (const step of t.steps ?? []) if (step.trim()) out.push({ kind: "step", text: step, ts: t.ts });
    if (t.tools?.length) out.push({ kind: "tool", text: t.tools.join(" · "), ts: t.ts });
    if (t.a) out.push({ kind: "answer", text: t.a, ts: t.ts });
  }
  return out.slice(-MAX_LINES);
}
