// 왼쪽 레일: 지금 돌아가는 세션마다 "어디까지 왔는지"를 진행바 한 줄로 보여 줍니다.
// 단계와 진행률 계산은 progress.ts에 있고, 여기서는 그리기만 합니다.
import "./rail.css";
import type { FloorView, SessionView } from "../../shared/types.ts";
import { PHASES, STATE_LABEL, ago, levelRatio, progressOf, rank } from "./progress.ts";

export interface RailApi {
  /** 카드를 누름: 오른쪽 터미널을 이 세션으로 (다른 층이면 그 층으로 이동) */
  select(s: SessionView): void;
  /** ⋯ : 세션 상세 패널 열기 */
  detail(s: SessionView): void;
}

const FOLD_KEY = "aio.rail";
/** 경과 표시("3분 전")만 바뀌어도 되게 가끔 다시 그림 */
const TICK_MS = 30_000;
const LEVEL_COLOR = ["", "#8ccb8a", "#8fb3e8", "#f2c14e"];

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
const hex = (c: number) => "#" + ((c >>> 0) & 0xffffff).toString(16).padStart(6, "0");

interface Card { el: HTMLElement; sig: string }

export class Rail {
  private api: RailApi;
  private el: HTMLElement;
  private countEl: HTMLElement;
  private body: HTMLElement;
  private sections: { sec: HTMLElement; list: HTMLElement }[] = [];
  private emptyEl: HTMLElement;
  private cards = new Map<string, Card>();
  private sessions = new Map<string, SessionView>();
  private selected: string | null = null;
  /** 웹 터미널이 돌고 있는 세션 id */
  private webTerms = new Set<string>();
  private last: { list: SessionView[]; floors: FloorView[]; floor: string | null } | null = null;

  constructor(host: HTMLElement, api: RailApi) {
    this.api = api;
    this.el = host;
    this.el.innerHTML = `
      <div class="rl-head">
        <b>진행 상황</b><span class="rl-count"></span><span class="rl-tab">진행</span>
        <button class="rl-fold" type="button" title="접기/펼치기" aria-label="진행 패널 접기">‹</button>
      </div>
      <div class="rl-body">
        <div class="rl-sec" data-sec="here"><h4>이 층</h4><div class="rl-list"></div></div>
        <div class="rl-sec" data-sec="other" hidden><h4>다른 층</h4><div class="rl-list"></div></div>
        <div class="rl-empty">아직 세션이 없어요. 터미널에서 <code>claude</code>를 실행하면 여기에 진행바가 생깁니다.</div>
      </div>`;
    this.countEl = this.el.querySelector(".rl-count")!;
    this.body = this.el.querySelector(".rl-body")!;
    this.emptyEl = this.el.querySelector(".rl-empty")!;
    for (const sec of this.el.querySelectorAll<HTMLElement>(".rl-sec")) {
      this.sections.push({ sec, list: sec.querySelector(".rl-list")! });
    }
    const fold = this.el.querySelector<HTMLButtonElement>(".rl-fold")!;
    fold.addEventListener("click", () => this.setFolded(!document.body.classList.contains("rail-off")));
    this.body.addEventListener("click", (e) => this.onClick(e));
    this.body.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") this.onClick(e);
    });
    setInterval(() => this.redraw(), TICK_MS);
  }

  /** 접힘 상태 (localStorage에 기억). 패널 폭이 바뀌면 캔버스도 다시 맞춰야 해서 알려 줍니다. */
  onFold?: () => void;

  setFolded(off: boolean): void {
    document.body.classList.toggle("rail-off", off);
    this.el.querySelector(".rl-fold")!.textContent = off ? "›" : "‹";
    try {
      localStorage.setItem(FOLD_KEY, off ? "0" : "1");
    } catch {
      // 시크릿 창: 기억만 안 됨
    }
    this.onFold?.();
  }

  private onClick(e: Event): void {
    const card = (e.target as HTMLElement).closest<HTMLElement>(".rl-card");
    const id = card?.dataset.id;
    if (!id) return;
    const s = this.sessions.get(id);
    if (!s) return;
    e.preventDefault();
    if ((e.target as HTMLElement).closest(".rl-more")) this.api.detail(s);
    else this.api.select(s);
  }

  /** 오른쪽 창에서 돌고 있는 터미널의 세션 id (카드에 🖥 표시) */
  setTerminals(ids: string[]): void {
    const next = new Set(ids);
    if (next.size === this.webTerms.size && [...next].every((id) => this.webTerms.has(id))) return;
    this.webTerms = next;
    this.redraw();
  }

  setSelected(id: string | null): void {
    this.selected = id;
    for (const [sid, c] of this.cards) c.el.classList.toggle("on", sid === id);
  }

  /** 서버 상태가 바뀔 때마다 (main.ts refresh) */
  render(list: SessionView[], floors: FloorView[], floor: string | null): void {
    this.last = { list, floors, floor };
    this.sessions = new Map(list.map((s) => [s.id, s]));
    const live = list.filter((s) => s.state !== "ended");
    const working = live.filter((s) => s.state === "working" || s.state === "thinking").length;
    const waiting = live.filter((s) => s.state === "waiting").length;
    const todos = live.reduce((n, s) => n + (s.todos?.length ?? 0), 0);
    this.countEl.textContent = live.length
      ? [`${live.length}명`, working ? `작업 ${working}` : "", waiting ? `확인 ${waiting}` : "", todos ? `할 일 ${todos}` : ""]
        .filter(Boolean).join(" · ")
      : "";
    this.emptyEl.hidden = live.length > 0;

    const nums = new Map(floors.map((f) => [f.key, f.number]));
    const sort = (a: SessionView, b: SessionView) => rank(a) - rank(b) || b.updatedAt - a.updatedAt;
    const here = live.filter((s) => s.floor === floor).sort(sort);
    const other = live.filter((s) => s.floor !== floor).sort(sort);
    const groups = [here, other];
    const keep = new Set<string>();
    groups.forEach((group, i) => {
      const { sec, list: ul } = this.sections[i];
      sec.hidden = group.length === 0;
      const frag = document.createDocumentFragment();
      for (const s of group) {
        keep.add(s.id);
        frag.appendChild(this.card(s, i === 1 ? nums.get(s.floor) ?? null : null));
      }
      ul.replaceChildren(frag);
    });
    for (const [id, c] of this.cards) {
      if (!keep.has(id)) {
        c.el.remove();
        this.cards.delete(id);
      }
    }
  }

  private redraw(): void {
    if (this.last) this.render(this.last.list, this.last.floors, this.last.floor);
  }

  /** 카드 하나. 내용이 그대로면 DOM을 다시 만들지 않습니다 (매 이벤트마다 깜빡이지 않게). */
  private card(s: SessionView, floorNum: number | null): HTMLElement {
    const p = progressOf(s);
    const phase = p.step >= PHASES.length ? "정리 끝" : PHASES[p.step].label;
    const agoText = ago(s.updatedAt);
    const web = this.webTerms.has(s.id);
    const sig = [s.state, s.level, p.step, p.live, p.blocked, p.todos, p.note, agoText, s.apprentices.length,
      floorNum, web, Math.round(levelRatio(s) * 20)].join("|");
    let c = this.cards.get(s.id);
    if (!c) {
      const el = document.createElement("div");
      el.className = "rl-card";
      el.dataset.id = s.id;
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      c = { el, sig: "" };
      this.cards.set(s.id, c);
    }
    if (c.sig !== sig) {
      c.sig = sig;
      const badges: string[] = [];
      if (floorNum) badges.push(`<span class="rl-badge">${floorNum}F</span>`);
      if (web) badges.push(`<span class="rl-badge web">🖥 웹 터미널</span>`);
      if (s.apprentices.length) badges.push(`<span class="rl-badge">견습 ${s.apprentices.length}</span>`);
      if (p.todos) badges.push(`<span class="rl-badge warn">할 일 ${p.todos}</span>`);
      c.el.innerHTML =
        `<div class="rl-top">` +
          `<span class="rl-dot" style="background:${hex(s.color)}"></span>` +
          `<span class="rl-name" title="${esc(s.title ?? s.project)}">${esc(s.name)}</span>` +
          `<span class="rl-lv" style="background:${LEVEL_COLOR[s.level] ?? LEVEL_COLOR[1]}">Lv${s.level}</span>` +
          `<span class="rl-chip ${esc(s.state)}">${esc(STATE_LABEL[s.state] ?? s.state)}</span>` +
          `<button class="rl-more" type="button" title="자세히" aria-label="세션 자세히">⋯</button>` +
        `</div>` +
        `<div class="rl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" ` +
          `aria-valuenow="${Math.round(p.ratio * 100)}" title="${esc(phase)} · ${Math.round(p.ratio * 100)}%">` +
          p.phases.map((f) => `<span class="rl-seg${f.done ? " done" : ""}${f.active ? " active" : ""}" title="${esc(f.label)}"></span>`).join("") +
        `</div>` +
        `<div class="rl-line"><span class="rl-phase">${esc(phase)}</span>` +
          `<span class="rl-note">${esc(p.note)}</span><span class="rl-ago">${esc(agoText)}</span></div>` +
        (badges.length ? `<div class="rl-badges">${badges.join("")}</div>` : "");
      c.el.classList.toggle("live", p.live);
      c.el.classList.toggle("blocked", p.blocked);
      c.el.classList.toggle("todo", !p.blocked && p.todos > 0);
      c.el.classList.toggle("done-all", p.step >= PHASES.length);
      c.el.classList.toggle("ended", s.state === "ended");
      c.el.classList.toggle("on", s.id === this.selected);
    }
    return c.el;
  }

  /** 시작할 때 창이 좁으면 접은 상태로 (사용자가 한 번 접었다 펴면 그 선택을 기억) */
  restoreFold(narrowBelow: number): void {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(FOLD_KEY);
    } catch {
      saved = null;
    }
    const off = saved === null ? window.innerWidth < narrowBelow : saved === "0";
    document.body.classList.toggle("rail-off", off);
    this.el.querySelector(".rl-fold")!.textContent = off ? "›" : "‹";
  }
}
