// Elevator panel: one button per floor (project), with the number of sessions and a status dot.
import type { FloorView, SessionView } from "../../shared/types.ts";

const STORE_KEY = "aio.floor";

export class FloorBar {
  private el: HTMLElement;
  private floors: FloorView[] = [];
  private current: string | null = null;
  onPick?: (f: FloorView) => void;
  /** "＋ 새 작업" on the current floor */
  onNew?: (f: FloorView) => void;

  constructor(host: HTMLElement) {
    this.el = document.createElement("nav");
    this.el.className = "floorbar";
    host.appendChild(this.el);
  }

  get selected(): string | null {
    return this.current;
  }

  /** Remembered floor, else the floor with the most live sessions, else the first. */
  initialFloor(floors: FloorView[], sessions: SessionView[]): FloorView | null {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORE_KEY);
    } catch {
      // storage may be blocked; fall back to the busiest floor
    }
    const found = floors.find((f) => f.key === saved);
    if (found) return found;
    const live = (k: string) => sessions.filter((s) => s.floor === k && s.state !== "ended").length;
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
    for (const f of [...floors].sort((a, b) => b.number - a.number)) {
      const live = sessions.filter((s) => s.floor === f.key && s.state !== "ended");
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
      btn.addEventListener("click", () => {
        this.pick(f);
        this.render(this.floors, sessions);
        this.onPick?.(f);
      });
      this.el.appendChild(btn);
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
}
