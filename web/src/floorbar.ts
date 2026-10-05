// Elevator panel: one button per floor (project), with the number of sessions and a status dot.
// Floors nobody works on right now (the window was closed, the work is done) fold into "빈 층 N개" -
// a floor with something to remember is kept, not deleted: the project's history and Notion link come
// back with the next session. One that left nothing behind is swept by the server (server/floors.ts).
import "./floorbar.css";
import type { FloorView, SessionView } from "../../shared/types.ts";

const STORE_KEY = "aio.floor";
const SHOW_EMPTY_KEY = "aio.floor.showEmpty";

export class FloorBar {
  private el: HTMLElement;
  private floors: FloorView[] = [];
  private current: string | null = null;
  /** empty floors unfolded ("빈 층 N개 ▾") */
  private showEmpty = false;
  onPick?: (f: FloorView) => void;
  /** "＋ 새 작업" on the current floor */
  onNew?: (f: FloorView) => void;

  constructor(host: HTMLElement) {
    this.el = document.createElement("nav");
    this.el.className = "floorbar";
    host.appendChild(this.el);
    try {
      this.showEmpty = localStorage.getItem(SHOW_EMPTY_KEY) === "1";
    } catch {
      // storage blocked: folded
    }
  }

  get selected(): string | null {
    return this.current;
  }

  /** Remembered floor (unless it is empty while another one has people), else the busiest floor, else the first. */
  initialFloor(floors: FloorView[], sessions: SessionView[]): FloorView | null {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORE_KEY);
    } catch {
      // storage may be blocked; fall back to the busiest floor
    }
    const live = (k: string) => liveOn(sessions, k).length;
    const found = floors.find((f) => f.key === saved);
    if (found && (live(found.key) || !floors.some((f) => live(f.key)))) return found;
    return [...floors].sort((a, b) => live(b.key) - live(a.key) || a.number - b.number)[0] ?? null;
  }

  pick(f: FloorView | null) {
    this.current = f?.key ?? null;
    try {
      if (f) localStorage.setItem(STORE_KEY, f.key);
    } catch {
      // ignore
    }
  }

  render(floors: FloorView[], sessions: SessionView[]) {
    this.floors = floors;
    this.el.replaceChildren();
    const title = document.createElement("div");
    title.className = "floorbar-title";
    title.textContent = "🛗 층";
    this.el.appendChild(title);
    if (!floors.length) {
      const empty = document.createElement("div");
      empty.className = "floorbar-empty";
      empty.textContent = "아직 층이 없어요";
      this.el.appendChild(empty);
    }
    const sorted = [...floors].sort((a, b) => b.number - a.number);
    // empty floors fold away; the floor on screen stays so you can see where you are
    const shown = sorted.filter((f) => liveOn(sessions, f.key).length || f.key === this.current);
    const folded = sorted.filter((f) => !shown.includes(f));
    for (const f of this.showEmpty ? sorted : shown) this.el.appendChild(this.floorButton(f, sessions));
    if (folded.length) {
      const t = document.createElement("button");
      t.className = "floor-empty-toggle";
      t.textContent = this.showEmpty ? "빈 층 접기 ▴" : `빈 층 ${folded.length}개 ▾`;
      t.title = "지금 세션이 없는 층 (기록은 그대로 남아 있어요)";
      t.addEventListener("click", () => {
        this.showEmpty = !this.showEmpty;
        try {
          localStorage.setItem(SHOW_EMPTY_KEY, this.showEmpty ? "1" : "0");
        } catch {
          // ignore
        }
        this.render(this.floors, sessions);
      });
      this.el.appendChild(t);
    }
    const cur = floors.find((f) => f.key === this.current);
    if (cur && this.onNew) {
      const add = document.createElement("button");
      add.className = "floor-new";
      add.textContent = "＋ 새 작업";
      add.title = `${cur.number}F에서 Claude 세션 시작`;
      add.addEventListener("click", () => this.onNew?.(cur));
      this.el.appendChild(add);
    }
  }

  private floorButton(f: FloorView, sessions: SessionView[]): HTMLButtonElement {
    const live = liveOn(sessions, f.key);
    const btn = document.createElement("button");
    btn.className = "floor" + (f.key === this.current ? " on" : "");
    btn.title = f.cwd;
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = `${f.number}F`;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = f.name;
    const meta = document.createElement("span");
    meta.className = "meta";
    const waiting = live.some((s) => s.state === "waiting" || s.shipping === "stuck");
    const working = live.some((s) => s.state === "working" || s.state === "thinking");
    const unpushed = live.reduce((n, s) => n + (s.unpushed ?? 0), 0);
    meta.textContent = `${waiting ? "⚠ " : working ? "● " : ""}${live.length}${unpushed ? ` · 📦${unpushed}` : ""}`;
    meta.classList.toggle("warn", waiting);
    meta.classList.toggle("busy", !waiting && working);
    btn.append(num, name, meta);
    btn.classList.toggle("empty", !live.length);
    btn.addEventListener("click", () => {
      this.pick(f);
      this.render(this.floors, sessions);
      this.onPick?.(f);
    });
    return btn;
  }
}

function liveOn(sessions: SessionView[], floor: string): SessionView[] {
  return sessions.filter((s) => s.floor === floor && s.state !== "ended");
}
