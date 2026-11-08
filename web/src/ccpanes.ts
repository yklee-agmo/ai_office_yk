// 오른쪽 커맨드 센터의 탭 내용들: 할 일 / 기억 / 계정 / 층.
// 오피스가 이미 하는 일을 오른쪽 창 안에서 바로 쓰게 모아 둔 것이라, 각 칸은 서버 API만 부릅니다.
import type {
  AccountView, CheckoutItem, CheckoutResult, CommandItem, CommandKind, FileView, FloorView, SearchHit, SessionView,
  DepGraph, GraphView, SwitchMode, TasksDoc, TasksView, TodoItem, TreeView,
} from "../../shared/types.ts";

export interface CcApi {
  /** 할 일 한 줄 실행 (POST /api/sessions/:id/todo) */
  runTodo(sessionId: string, key: TodoItem["key"]): Promise<{ message: string }>;
  /** 노션 기록은 미리보기·승인 팝업을 거칩니다 */
  notionTodo?(s: SessionView): Promise<"sent" | "skipped" | "none">;
  /** 퇴근 준비: 본문 없이 확인, { fix } 로 고쳐서 퇴근 */
  checkout(sessionId: string, body?: { fix?: boolean; force?: boolean }): Promise<CheckoutResult>;
  /** 지난 대화·요약 검색 */
  search(q: string, floor: string | null): Promise<SearchHit[]>;
  /** 한도에 걸렸을 때 계정을 자동으로 바꿀지 */
  setAccountMode(mode: SwitchMode): Promise<void>;
  /** 이 계정으로 터미널 열기 (그 계정의 설정 폴더로 claude가 돌아갑니다) */
  openTerminalAs(account: string): Promise<void>;
  /** 계정 표시 이름 바꾸기 (폴더 이름은 그대로) */
  renameAccount(name: string, label: string): Promise<void>;
  /**
   * 고른 세션을 이 계정으로 옮깁니다. 세션 종류마다 길이 달라서 서버/웹이 알아서 고릅니다.
   * 어떻게 됐는지 한 줄로 돌려줍니다.
   */
  assignAccount(session: SessionView, account: string): Promise<string>;
  /** 층 이동 */
  pickFloor(f: FloorView): void;
  /** 이 층에서 웹으로 새 작업 시작 (＋ 새 작업) */
  newTask(f: FloorView): void;
  /** 층의 목표 읽기 (그 프로젝트 CLAUDE.md) */
  tasks(floor: string): Promise<TasksView>;
  /** 층의 목표 쓰기 (CLAUDE.md의 해당 문단만 바뀝니다) */
  saveTasks(floor: string, doc: TasksDoc): Promise<TasksView>;
  /** 자주 쓰는 명령 (<프로젝트>/.claude/commands/) */
  commands(floor: string): Promise<{ dir: string; commands: CommandItem[] }>;
  saveCommand(floor: string, cmd: { name: string; kind: CommandKind; body: string }): Promise<{ dir: string; commands: CommandItem[] }>;
  removeCommand(floor: string, name: string, kind: CommandKind): Promise<{ dir: string; commands: CommandItem[] }>;
  /** 터미널에 글을 넣습니다. run이면 Enter까지 (끌어다 놓기·실행 버튼) */
  toTerminal(text: string, run: boolean): void;
  /** 프로젝트 폴더 한 겹 ([폴더] 탭) */
  tree(floor: string, rel: string): Promise<TreeView>;
  /** 파일 하나 읽기 (열어 보기 팝업) */
  file(floor: string, rel: string): Promise<FileView>;
  /** 그림 파일 주소 */
  fileUrl(floor: string, rel: string): string;
  /** 파일 고쳐 쓰기 (mtime을 같이 보내면 그 사이에 바뀐 경우를 막아 줍니다) */
  saveFile(floor: string, rel: string, text: string, mtime: number): Promise<FileView>;
  /** 파일 열어 보기 팝업 띄우기 */
  openFile(floor: string, rel: string): void;
  /** 지나간 활동 ([활동] 탭) */
  graph(range: "today" | "week", floor: string | null): Promise<GraphView>;
  /** 파일 관계 그래프 ([그래프] 탭) */
  depgraph(floor: string): Promise<DepGraph>;
  /** 이 세션을 고른 것으로 (그래프에서 기록으로 건너뛰기) */
  pickSession(id: string): void;
}

export interface CcCtx {
  session: SessionView | null;
  sessions: SessionView[];
  floors: FloorView[];
  accounts: AccountView[];
  mode: SwitchMode;
  floor: string | null;
}

export function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const TODO_META: Record<TodoItem["key"], { icon: string; title: string }> = {
  reply: { icon: "💬", title: "답변 읽기" },
  commit: { icon: "📝", title: "커밋할 변경" },
  push: { icon: "🚚", title: "push 대기" },
  notion: { icon: "📒", title: "노션 기록" },
};
const CHECK_LABEL: Record<CheckoutItem["key"], string> = { commit: "커밋", push: "push", notion: "노션 기록" };

/** 탭 하나 공통: 뿌리 element 하나와 update() */
export abstract class Pane {
  readonly el: HTMLElement;
  protected api: CcApi;
  protected ctx: CcCtx | null = null;

  constructor(api: CcApi, cls: string) {
    this.api = api;
    this.el = document.createElement("div");
    this.el.className = `cc-pane ${cls}`;
    this.el.hidden = true;
    this.el.addEventListener("click", (e) => void this.onClick(e));
  }

  update(ctx: CcCtx): void {
    this.ctx = ctx;
    this.draw();
  }

  protected abstract draw(): void;
  protected onClick(_e: Event): void | Promise<void> {}

  protected act(e: Event): string | undefined {
    return (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
  }
  protected empty(text: string): string {
    return `<div class="cc-empty">${esc(text)}</div>`;
  }
}

/** 할 일 / 퇴근 */
export class TodoPane extends Pane {
  private busy = "";
  private msg = "";
  private bad = false;
  private out: CheckoutResult | null = null;

  constructor(api: CcApi) {
    super(api, "cc-todo");
  }

  update(ctx: CcCtx): void {
    if (ctx.session?.id !== this.ctx?.session?.id) {
      this.out = null;
      this.msg = "";
      this.busy = "";
    }
    super.update(ctx);
  }

  protected draw(): void {
    const s = this.ctx?.session ?? null;
    if (!s) return void (this.el.innerHTML = this.empty("세션을 고르면 남은 할 일이 보입니다."));
    const todos = s.todos ?? [];
    const rows = todos.map((t) => {
      const m = TODO_META[t.key];
      const run = t.action
        ? `<button class="cc-btn go" type="button" data-act="todo:${t.key}"${this.busy ? " disabled" : ""}>${esc(t.action)}</button>`
        : t.ask
          ? `<button class="cc-btn" type="button" data-act="copy:${t.key}">요청문 복사</button>`
          : "";
      return `<li class="cc-row"><span class="cc-ic">${m.icon}</span>` +
        `<div class="cc-grow"><b>${esc(m.title)}</b><div class="cc-dim">${esc(t.detail)}</div></div>${run}</li>`;
    }).join("");
    const check = this.out
      ? `<ul class="cc-list cc-check">` + this.out.items.map((i) =>
          `<li class="cc-row"><span class="cc-ic">${i.na ? "➖" : i.ok ? "✅" : "❌"}</span>` +
          `<div class="cc-grow"><b>${CHECK_LABEL[i.key]}</b><div class="cc-dim">${esc(i.detail)}</div></div></li>`).join("") +
        `</ul>` +
        (this.out.clockedOut
          ? `<div class="cc-ok">퇴근했어요.</div>`
          : `<div class="cc-acts">` +
            (this.out.items.some((i) => !i.ok && !i.na && i.fixable)
              ? `<button class="cc-btn go" type="button" data-act="fix"${this.busy ? " disabled" : ""}>고쳐서 퇴근</button>` : "") +
            `<button class="cc-btn" type="button" data-act="force"${this.busy ? " disabled" : ""}>그래도 퇴근</button></div>`)
      : "";
    this.el.innerHTML =
      `<div class="cc-head">${esc(s.name)} · 남은 할 일 ${todos.length}개</div>` +
      (todos.length ? `<ul class="cc-list">${rows}</ul>` : this.empty("남은 할 일이 없어요.")) +
      `<div class="cc-acts"><button class="cc-btn" type="button" data-act="check"${this.busy ? " disabled" : ""}>퇴근 준비 확인</button></div>` +
      (this.busy ? `<div class="cc-busy">${esc(this.busy)}</div>` : "") +
      (this.msg ? `<div class="${this.bad ? "cc-bad" : "cc-ok"}">${esc(this.msg)}</div>` : "") +
      check;
  }

  protected async onClick(e: Event): Promise<void> {
    const act = this.act(e);
    const s = this.ctx?.session;
    if (!act || !s || this.busy) return;
    const [kind, key] = act.split(":") as [string, TodoItem["key"]];
    try {
      if (kind === "todo") {
        this.busy = "하는 중…";
        this.draw();
        if (key === "notion" && this.api.notionTodo) {
          const r = await this.api.notionTodo(s);
          this.msg = r === "sent" ? "노션에 올렸어요" : r === "none" ? "올릴 기록이 없어요" : "올리지 않았어요";
          this.bad = false;
        } else {
          this.msg = (await this.api.runTodo(s.id, key)).message;
          this.bad = false;
        }
      } else if (kind === "copy") {
        const ask = (s.todos ?? []).find((t) => t.key === key)?.ask ?? "";
        await navigator.clipboard.writeText(ask);
        this.msg = "요청문을 복사했어요. 터미널의 claude에 붙여넣어 주세요.";
        this.bad = false;
      } else if (kind === "check" || kind === "fix" || kind === "force") {
        this.busy = kind === "check" ? "확인 중… (30~60초)" : "정리하는 중…";
        this.draw();
        this.out = await this.api.checkout(s.id, kind === "check" ? undefined : { fix: kind === "fix", force: kind === "force" });
        this.msg = "";
      }
    } catch (err) {
      this.msg = errMsg(err);
      this.bad = true;
    } finally {
      this.busy = "";
      this.draw();
    }
  }
}

/**
 * [기록] 탭: 고른 세션이 주고받은 내용과, 지난 대화·작업 요약 검색을 한곳에.
 * 검색창이 비어 있으면 그 세션의 기록을, 뭔가 찾으면 찾은 결과를 보여 줍니다.
 */
export class RecordPane extends Pane {
  /** 세션 기록이 들어가는 칸 (terminal.ts가 채웁니다) */
  readonly logEl: HTMLElement;

  private hits: SearchHit[] = [];
  private q = "";
  private here = true;
  private state = "";
  private seq = 0;
  private timer: number | undefined;

  constructor(api: CcApi) {
    super(api, "cc-record");
    this.el.innerHTML =
      `<div class="cc-srch"><input type="search" placeholder="지난 대화·결정 검색 (비우면 이 세션 기록)" aria-label="기억 검색">` +
      `<label class="cc-chk"><input type="checkbox" checked> 이 층만</label></div>` +
      `<div class="cc-hits" hidden></div>`;
    this.logEl = document.createElement("div");
    this.logEl.className = "tm-body cc-log";
    this.el.appendChild(this.logEl);
    const input = this.el.querySelector<HTMLInputElement>("input[type=search]")!;
    const chk = this.el.querySelector<HTMLInputElement>(".cc-chk input")!;
    input.addEventListener("input", () => {
      this.q = input.value;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.run(), 250) as unknown as number;
    });
    chk.addEventListener("change", () => {
      this.here = chk.checked;
      void this.run();
    });
  }

  protected draw(): void {
    const box = this.el.querySelector<HTMLElement>(".cc-hits")!;
    const searching = this.q.trim().length > 0;
    box.hidden = !searching;
    this.logEl.hidden = searching;
    if (!searching) return;
    if (!this.hits.length) return void (box.innerHTML = this.empty(this.state || "찾는 중…"));
    box.innerHTML = this.hits.map((h) => {
      const d = new Date(h.ts);
      const p = (n: number) => String(n).padStart(2, "0");
      const when = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
      const text = esc(h.snippet).replace(/«/g, "<mark>").replace(/»/g, "</mark>");
      return `<div class="cc-hit"><div class="cc-dim">${esc(h.name)} · ${esc(h.role)} · ${when}` +
        `<span class="cc-kind ${esc(h.kind)}">${h.kind === "summary" ? "요약" : "대화"}</span></div>` +
        `<div class="cc-snip">${text}</div></div>`;
    }).join("");
  }

  private async run(): Promise<void> {
    const q = this.q.trim();
    const seq = ++this.seq;
    if (!q) {
      this.hits = [];
      return this.draw();
    }
    if (q.length < 2) {
      this.hits = [];
      this.state = "두 글자 이상 입력해 주세요.";
      return this.draw();
    }
    this.state = "찾는 중…";
    this.draw();
    try {
      const hits = await this.api.search(q, this.here ? this.ctx?.floor ?? null : null);
      if (seq !== this.seq) return;
      this.hits = hits;
      this.state = hits.length ? "" : "찾지 못했어요.";
    } catch (e) {
      this.hits = [];
      this.state = `검색 실패: ${errMsg(e)}`;
    }
    this.draw();
  }
}

/** 계정: 무엇이 있고, 어떻게 쓰는지 */
export class AccountPane extends Pane {
  private busy = "";
  private msg = "";
  private bad = false;

  constructor(api: CcApi) {
    super(api, "cc-account");
  }

  /** 계정 이름 (표시 이름이 있으면 그걸로) */
  private nameOf(name: string): string {
    const a = this.ctx?.accounts.find((x) => x.name === name);
    return a?.label ?? a?.name ?? name;
  }

  protected draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = Date.now();
    const cards = ctx.accounts.map((a) => {
      const limited = !!a.limitedUntil && a.limitedUntil > now;
      const reset = limited ? new Date(a.limitedUntil!).toTimeString().slice(0, 5) : "";
      const who = ctx.sessions.filter((s) => (s.account ?? "default") === a.name && s.state !== "ended")
        .map((s) => s.name);
      const state = !a.loggedIn ? `<span class="cc-bad">로그인 안 됨</span>`
        : limited ? `<span class="cc-warn">한도 · ${reset}에 풀려요</span>`
        : `<span class="cc-ok">쓸 수 있어요</span>`;
      const cmd = a.isDefault ? "claude" : `CLAUDE_CONFIG_DIR=${a.configDir} claude`;
      // 고른 세션을 이 계정으로 옮기기 (지금 그 계정이 아니고, 쓸 수 있는 계정일 때만)
      const pick = ctx.session;
      const move = pick && a.loggedIn && !limited && (pick.account ?? "default") !== a.name
        ? `<button class="cc-btn warn" type="button" data-act="move:${esc(a.name)}"${this.busy ? " disabled" : ""}>` +
          `${esc(pick.name)} 세션을 이 계정으로</button>`
        : "";
      return `<div class="cc-card${who.length ? " on" : ""}">` +
        `<div class="cc-crow"><b>${esc(a.label ?? a.name)}</b>` +
          (a.isDefault ? `<span class="cc-tag">기본</span>` : "") +
          `<span class="cc-grow"></span>${state}</div>` +
        `<div class="cc-dim">${esc([a.subscription?.toUpperCase(), a.email].filter(Boolean).join(" · "))}</div>` +
        `<div class="cc-dim cc-path" title="${esc(cmd)}">${esc(a.configDir)}</div>` +
        (who.length ? `<div class="cc-dim">지금 일하는 중: ${esc(who.join(", "))}</div>` : "") +
        `<div class="cc-acts">` +
          (a.loggedIn && !limited
            ? `<button class="cc-btn go" type="button" data-act="open:${esc(a.name)}"${this.busy ? " disabled" : ""}>이 계정으로 터미널 열기</button>`
            : a.loggedIn ? "" : `<button class="cc-btn" type="button" data-act="login:${esc(a.name)}">로그인 방법</button>`) +
          `<button class="cc-btn" type="button" data-act="rename:${esc(a.name)}">이름 바꾸기</button>` +
          `<button class="cc-btn" type="button" data-act="copy:${esc(a.name)}">명령 복사</button>` +
          move +
        `</div></div>`;
    }).join("");

    this.el.innerHTML =
      `<div class="cc-head">Claude 계정 ${ctx.accounts.length}개 · 터미널을 열면 그 계정으로 claude가 돕니다</div>` +
      (ctx.session
        ? `<div class="cc-dim cc-note">고른 세션: <b>${esc(ctx.session.name)}</b> · 지금 ` +
          `${esc(this.nameOf(ctx.session.account ?? "default"))} 계정으로 돌고 있어요.</div>`
        : "") +
      (cards || this.empty("계정이 없어요.")) +
      (this.busy ? `<div class="cc-busy">${esc(this.busy)}</div>` : "") +
      (this.msg ? `<div class="cc-msg ${this.bad ? "cc-bad" : "cc-ok"}">${esc(this.msg)}</div>` : "") +
      `<div class="cc-head">한도에 걸렸을 때</div>` +
      `<div class="cc-acts">` +
        `<button class="cc-btn${ctx.mode === "auto" ? " go" : ""}" type="button" data-act="mode:auto">자동으로 바꾸기</button>` +
        `<button class="cc-btn${ctx.mode === "manual" ? " go" : ""}" type="button" data-act="mode:manual">직접 고르기</button>` +
      `</div>` +
      `<div class="cc-dim cc-note">` +
        (ctx.mode === "auto"
          ? "지금: 웹에서 띄운 세션은 한도에 걸리면 남은 계정으로 알아서 옮겨 갑니다."
          : "지금: 자동으로 옮기지 않아요. 농부는 휴게실에서 쉬고, 계정은 직접 골라 주세요.") +
        "<br>터미널 세션은 어느 쪽이든 자동으로 옮겨 가지 않아요 — 위에서 다른 계정으로 터미널을 열고 [터미널] 탭의 [이어받기]로 대화를 이어가세요." +
        "<br>계정 추가: 터미널에서 <code>ai-office account add &lt;이름&gt;</code> → <code>ai-office account login &lt;이름&gt;</code>" +
      `</div>`;
  }

  protected async onClick(e: Event): Promise<void> {
    const act = this.act(e);
    if (!act || this.busy) return;
    const [kind, name] = act.split(":");
    const a = this.ctx?.accounts.find((x) => x.name === name);
    this.msg = "";
    this.bad = false;
    try {
      if (kind === "mode") {
        await this.api.setAccountMode(name as SwitchMode);
      } else if (kind === "open" && a) {
        this.busy = `${a.label ?? a.name} 계정으로 터미널 여는 중…`;
        this.draw();
        await this.api.openTerminalAs(a.name);
      } else if (kind === "rename" && a) {
        const next = prompt("이 계정을 뭐라고 부를까요? (폴더 이름은 그대로 둡니다)", a.label ?? a.name);
        if (next === null) return;
        await this.api.renameAccount(a.name, next.trim());
      } else if (kind === "copy" && a) {
        const cmd = a.isDefault ? "claude" : `CLAUDE_CONFIG_DIR=${a.configDir} claude`;
        await navigator.clipboard.writeText(cmd);
        this.msg = `복사했어요: ${cmd}`;
      } else if (kind === "move" && a) {
        const pick = this.ctx?.session;
        if (!pick) return;
        this.busy = `${pick.name} 세션을 ${a.label ?? a.name} 계정으로 옮기는 중…`;
        this.draw();
        this.msg = await this.api.assignAccount(pick, a.name);
      } else if (kind === "login" && a) {
        this.msg = a.isDefault
          ? "터미널에서 claude 를 실행하고 안내대로 로그인하세요."
          : `터미널에서 ai-office account login ${a.name} 를 실행하세요.`;
      }
    } catch (err) {
      this.msg = errMsg(err);
      this.bad = true;
    } finally {
      this.busy = "";
      this.draw();
    }
  }
}

/**
 * 목표 탭: 최종 목표 / 세부 목표 / 데이터 경로.
 * 값은 그 프로젝트의 CLAUDE.md 안에 그대로 들어 있어서, 손으로 고친 글도 여기 올라오고
 * 여기서 고치면 CLAUDE.md의 그 문단만 바뀝니다 (다른 글은 그대로).
 */
export class TasksPane extends Pane {
  private floor: string | null = null;
  private doc: TasksView | null = null;
  private busy = "";
  private msg = "";
  private bad = false;
  /** 사용자가 고치는 중 (바깥 변화로 덮어쓰지 않게) */
  private dirty = false;
  private seq = 0;

  constructor(api: CcApi) {
    super(api, "cc-tasks");
    this.el.addEventListener("input", () => {
      this.dirty = true;
      const save = this.el.querySelector<HTMLButtonElement>('[data-act="save"]');
      if (save) save.textContent = "저장 *";
    });
    // 손으로 CLAUDE.md를 고쳤을 때 알아채기 (보고 있고, 내가 고치는 중이 아닐 때만)
    setInterval(() => {
      if (!this.el.hidden && !this.dirty && !this.busy) void this.load(false);
    }, 10_000);
  }

  update(ctx: CcCtx): void {
    const moved = ctx.floor !== this.floor;
    this.ctx = ctx;
    if (!moved) return; // 입력 중에는 다시 그리지 않습니다
    this.floor = ctx.floor;
    this.doc = null;
    this.dirty = false;
    this.msg = "";
    this.draw();
    void this.load(true);
  }

  /** 서버에서 다시 읽기 */
  private async load(show: boolean): Promise<void> {
    const floor = this.floor;
    if (!floor) return;
    const seq = ++this.seq;
    if (show) this.busy = "CLAUDE.md 읽는 중…";
    this.draw();
    try {
      const next = await this.api.tasks(floor);
      if (seq !== this.seq || this.floor !== floor) return;
      const changed = this.doc && next.updatedAt !== this.doc.updatedAt;
      this.doc = next;
      if (changed && !show) this.msg = "CLAUDE.md가 바뀌어서 다시 읽었어요.";
    } catch (e) {
      if (show) {
        this.msg = errMsg(e);
        this.bad = true;
      }
    } finally {
      this.busy = "";
      this.draw();
    }
  }

  /** 화면의 입력값을 모읍니다 (다시 그리기 전에 꼭 부릅니다) */
  private collect(): TasksDoc {
    const goal = this.el.querySelector<HTMLTextAreaElement>(".cc-goal")?.value ?? this.doc?.goal ?? "";
    const subgoals = [...this.el.querySelectorAll<HTMLElement>(".cc-sub")].map((row) => ({
      text: row.querySelector<HTMLInputElement>("input[type=text]")?.value ?? "",
      done: !!row.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked,
    }));
    const data = [...this.el.querySelectorAll<HTMLElement>(".cc-data")].map((row) => {
      const inputs = row.querySelectorAll<HTMLInputElement>("input[type=text]");
      return { path: inputs[0]?.value ?? "", note: inputs[1]?.value ?? "" };
    });
    return { goal, subgoals, data };
  }

  protected draw(): void {
    const d = this.doc;
    if (!d) {
      this.el.innerHTML = this.empty(this.busy || (this.floor ? "목표를 읽는 중…" : "층을 고르면 그 프로젝트의 목표가 보입니다."));
      return;
    }
    const subs = d.subgoals.length ? d.subgoals : [{ text: "", done: false }];
    const data = d.data.length ? d.data : [{ path: "", note: "" }];
    this.el.innerHTML =
      `<div class="cc-head">최종 목표</div>` +
      `<textarea class="cc-goal" rows="4" placeholder="이 프로젝트로 끝내 이루려는 것">${esc(d.goal)}</textarea>` +
      `<div class="cc-head">세부 목표 <button class="cc-mini" type="button" data-act="add-sub">＋ 추가</button></div>` +
      `<div class="cc-rows">` + subs.map((x) =>
        `<div class="cc-sub cc-erow"><input type="checkbox"${x.done ? " checked" : ""}>` +
        `<input type="text" value="${esc(x.text)}" placeholder="해야 할 일">` +
        `<button class="cc-mini" type="button" data-act="del-sub">×</button></div>`).join("") +
      `</div>` +
      `<div class="cc-head">데이터 경로 <button class="cc-mini" type="button" data-act="add-data">＋ 추가</button></div>` +
      `<div class="cc-rows">` + data.map((x) =>
        `<div class="cc-data cc-erow"><input type="text" class="cc-wide" value="${esc(x.path)}" placeholder="/path/to/data">` +
        `<input type="text" value="${esc(x.note)}" placeholder="설명">` +
        `<button class="cc-mini" type="button" data-act="del-data">×</button></div>`).join("") +
      `</div>` +
      `<div class="cc-acts"><button class="cc-btn go" type="button" data-act="save"${this.busy ? " disabled" : ""}>저장</button>` +
        `<button class="cc-btn" type="button" data-act="reload">다시 읽기</button></div>` +
      (this.busy ? `<div class="cc-busy">${esc(this.busy)}</div>` : "") +
      (this.msg ? `<div class="cc-msg ${this.bad ? "cc-bad" : "cc-ok"}">${esc(this.msg)}</div>` : "") +
      `<div class="cc-dim cc-note">${d.exists ? "" : "아직 없어요 — 저장하면 새로 만듭니다.<br>"}` +
        `<span class="cc-path">${esc(d.file)}</span><br>` +
        `Claude Code가 읽는 바로 그 파일이에요. 저장하면 이 세 문단만 바뀌고` +
        `${d.hasOther ? " 나머지 글(규칙·메모 등)은 그대로 둡니다." : " 나머지 글은 그대로 둡니다."}</div>`;
  }

  protected async onClick(e: Event): Promise<void> {
    const act = this.act(e);
    if (!act || !this.doc || !this.floor) return;
    const now = this.collect();
    if (act === "add-sub") {
      this.doc = { ...this.doc, ...now, subgoals: [...now.subgoals, { text: "", done: false }] };
      return this.draw();
    }
    if (act === "add-data") {
      this.doc = { ...this.doc, ...now, data: [...now.data, { path: "", note: "" }] };
      return this.draw();
    }
    if (act === "del-sub" || act === "del-data") {
      const row = (e.target as HTMLElement).closest(".cc-erow")!;
      const rows = [...row.parentElement!.children];
      const i = rows.indexOf(row);
      this.doc = act === "del-sub"
        ? { ...this.doc, ...now, subgoals: now.subgoals.filter((_, k) => k !== i) }
        : { ...this.doc, ...now, data: now.data.filter((_, k) => k !== i) };
      return this.draw();
    }
    if (act === "reload") {
      this.dirty = false;
      return void this.load(true);
    }
    if (act !== "save" || this.busy) return;
    this.busy = "CLAUDE.md에 저장하는 중…";
    this.msg = "";
    this.bad = false;
    this.doc = { ...this.doc, ...now };
    this.draw();
    try {
      this.doc = await this.api.saveTasks(this.floor, now);
      this.dirty = false;
      this.msg = "CLAUDE.md에 저장했어요.";
    } catch (err) {
      this.msg = `저장하지 못했어요: ${errMsg(err)}`;
      this.bad = true;
    } finally {
      this.busy = "";
      this.draw();
    }
  }
}

/**
 * 명령어 탭: 프로젝트의 <.claude/commands> 폴더.
 *   이름.md → Claude Code 슬래시 명령 (/이름)
 *   이름.sh → 셸 명령
 * 카드를 터미널로 끌어다 놓으면 바로 실행됩니다.
 */
export class CommandsPane extends Pane {
  private floor: string | null = null;
  private dir = "";
  private items: CommandItem[] = [];
  private editing: { name: string; kind: CommandKind; body: string; isNew: boolean } | null = null;
  private busy = "";
  private msg = "";
  private bad = false;
  private seq = 0;

  constructor(api: CcApi) {
    super(api, "cc-commands");
    // 카드를 터미널로 끌어다 놓기
    this.el.addEventListener("dragstart", (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>(".cc-cmd");
      const run = card?.dataset.run;
      if (!run || !e.dataTransfer) return;
      e.dataTransfer.effectAllowed = "copy";
      e.dataTransfer.setData("text/plain", run);
      e.dataTransfer.setData("application/x-office-command", run);
    });
  }

  update(ctx: CcCtx): void {
    const moved = ctx.floor !== this.floor;
    this.ctx = ctx;
    if (!moved) return;
    this.floor = ctx.floor;
    this.items = [];
    this.editing = null;
    this.msg = "";
    this.draw();
    void this.load();
  }

  private async load(): Promise<void> {
    const floor = this.floor;
    if (!floor) return;
    const seq = ++this.seq;
    try {
      const r = await this.api.commands(floor);
      if (seq !== this.seq) return;
      this.dir = r.dir;
      this.items = r.commands;
    } catch (e) {
      this.msg = errMsg(e);
      this.bad = true;
    }
    this.draw();
  }

  protected draw(): void {
    if (!this.floor) return void (this.el.innerHTML = this.empty("층을 고르면 그 프로젝트의 명령이 보입니다."));
    if (this.editing) return this.drawForm();
    const cards = this.items.map((c) =>
      `<div class="cc-cmd cc-card" draggable="true" data-run="${esc(c.run)}" title="끌어서 터미널에 놓으면 실행돼요">` +
        `<div class="cc-crow"><span class="cc-kind ${c.kind === "md" ? "summary" : ""}">${c.kind === "md" ? "슬래시" : "셸"}</span>` +
          `<b>${esc(c.name)}</b><span class="cc-grow"></span>` +
          `<button class="cc-mini" type="button" data-act="edit:${esc(c.kind)}:${esc(c.name)}">✎</button>` +
          `<button class="cc-mini" type="button" data-act="del:${esc(c.kind)}:${esc(c.name)}">×</button></div>` +
        (c.description ? `<div class="cc-dim">${esc(c.description)}</div>` : "") +
        `<div class="cc-run">${esc(c.run)}</div>` +
        `<div class="cc-acts"><button class="cc-btn go" type="button" data-act="run:${esc(c.kind)}:${esc(c.name)}">실행</button>` +
          `<button class="cc-btn" type="button" data-act="put:${esc(c.kind)}:${esc(c.name)}">입력줄에 넣기</button></div>` +
      `</div>`).join("");
    this.el.innerHTML =
      `<div class="cc-head">자주 쓰는 명령 ${this.items.length}개 ` +
        `<button class="cc-mini" type="button" data-act="new">＋ 새 명령</button></div>` +
      (this.items.length ? cards : this.empty("아직 없어요. [＋ 새 명령]으로 만들거나, 폴더에 .md / .sh 파일을 넣으세요.")) +
      (this.busy ? `<div class="cc-busy">${esc(this.busy)}</div>` : "") +
      (this.msg ? `<div class="cc-msg ${this.bad ? "cc-bad" : "cc-ok"}">${esc(this.msg)}</div>` : "") +
      `<div class="cc-dim cc-note"><span class="cc-path">${esc(this.dir)}</span><br>` +
        `카드를 <b>터미널로 끌어다 놓으면 바로 실행</b>됩니다. ` +
        `<code>.md</code>는 Claude Code 슬래시 명령(<code>/이름</code>)이라 claude가 돌고 있을 때 쓰고, ` +
        `<code>.sh</code>는 셸 명령이라 아무 때나 됩니다.</div>`;
  }

  private drawForm(): void {
    const e = this.editing!;
    this.el.innerHTML =
      `<div class="cc-head">${e.isNew ? "새 명령" : `${esc(e.name)} 고치기`}</div>` +
      `<div class="cc-erow"><input type="text" class="cc-cname" value="${esc(e.name)}" placeholder="이름 (예: 테스트)"${e.isNew ? "" : " disabled"}>` +
        `<select class="cc-ckind"${e.isNew ? "" : " disabled"}>` +
          `<option value="sh"${e.kind === "sh" ? " selected" : ""}>셸 명령 (.sh)</option>` +
          `<option value="md"${e.kind === "md" ? " selected" : ""}>슬래시 명령 (.md)</option>` +
        `</select></div>` +
      `<textarea class="cc-goal cc-cbody" rows="7" placeholder="${e.kind === "md" ? "claude에게 시킬 말 (예: 바뀐 파일을 읽고 문제를 찾아 줘)" : "# 설명\nnpm run dev"}">${esc(e.body)}</textarea>` +
      `<div class="cc-acts"><button class="cc-btn go" type="button" data-act="save"${this.busy ? " disabled" : ""}>저장</button>` +
        `<button class="cc-btn" type="button" data-act="cancel">취소</button></div>` +
      (this.busy ? `<div class="cc-busy">${esc(this.busy)}</div>` : "") +
      (this.msg ? `<div class="cc-msg ${this.bad ? "cc-bad" : "cc-ok"}">${esc(this.msg)}</div>` : "") +
      `<div class="cc-dim cc-note">셸 명령이 한 줄이면 그 줄을 그대로 터미널에 넣고, 여러 줄이면 파일을 실행합니다.</div>`;
  }

  protected async onClick(ev: Event): Promise<void> {
    const act = this.act(ev);
    if (!act || !this.floor || this.busy) return;
    const [kind, k, ...rest] = act.split(":");
    const name = rest.join(":");
    const item = this.items.find((c) => c.name === name && c.kind === k);
    this.msg = "";
    this.bad = false;
    try {
      if (kind === "new") {
        this.editing = { name: "", kind: "sh", body: "", isNew: true };
        return this.draw();
      }
      if (kind === "cancel") {
        this.editing = null;
        return this.draw();
      }
      if (kind === "edit" && item) {
        this.editing = { name: item.name, kind: item.kind, body: item.body, isNew: false };
        return this.draw();
      }
      if (kind === "run" && item) {
        this.api.toTerminal(item.run, true);
        this.msg = `${item.name} 실행: ${item.run}`;
        return this.draw();
      }
      if (kind === "put" && item) {
        this.api.toTerminal(item.run, false);
        return;
      }
      if (kind === "del" && item) {
        if (!confirm(`${item.name} 명령을 지울까요? (${item.file})`)) return;
        this.busy = "지우는 중…";
        this.draw();
        const r = await this.api.removeCommand(this.floor, item.name, item.kind);
        this.dir = r.dir;
        this.items = r.commands;
      }
      if (kind === "save" && this.editing) {
        const name = (this.el.querySelector<HTMLInputElement>(".cc-cname")?.value ?? this.editing.name).trim();
        const cmdKind = (this.el.querySelector<HTMLSelectElement>(".cc-ckind")?.value ?? this.editing.kind) as CommandKind;
        const body = this.el.querySelector<HTMLTextAreaElement>(".cc-cbody")?.value ?? "";
        this.busy = "저장하는 중…";
        this.draw();
        const r = await this.api.saveCommand(this.floor, { name, kind: cmdKind, body });
        this.dir = r.dir;
        this.items = r.commands;
        this.editing = null;
        this.msg = `${name} 저장했어요.`;
      }
    } catch (err) {
      this.msg = errMsg(err);
      this.bad = true;
    } finally {
      this.busy = "";
      this.draw();
    }
  }
}
