// Small 2x2 map (top right): how many farmers of this floor are in each area, laid out like the
// floor seen from above (farm | office / lounge | outdoor).
import type { SessionView, Zone } from "../../shared/types.ts";

const CELLS: { zone: Zone; label: string; state: string; icon: string }[] = [
  { zone: "farm", label: "농장", state: "작업 중", icon: "🌱" },
  { zone: "office", label: "사무공간", state: "계획·대화", icon: "🏢" },
  { zone: "lounge", label: "휴게실", state: "휴식·한도", icon: "☕" },
  { zone: "outdoor", label: "야외", state: "완료·커밋", icon: "🌳" },
];

export class Minimap {
  private el: HTMLElement;
  private nums = new Map<Zone, HTMLElement>();
  private cells = new Map<Zone, HTMLElement>();
  private total: HTMLElement;

  constructor(host: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "minimap";
    this.el.setAttribute("aria-label", "구역별 세션 수");
    const head = document.createElement("div");
    head.className = "mm-head";
    head.textContent = "이 층";
    this.total = document.createElement("b");
    head.append(" ", this.total);
    const grid = document.createElement("div");
    grid.className = "mm-grid";
    for (const c of CELLS) {
      const cell = document.createElement("div");
      cell.className = `mm-cell mm-${c.zone}`;
      cell.title = `${c.label} · ${c.state}`;
      const num = document.createElement("span");
      num.className = "mm-num";
      num.textContent = "0";
      const lab = document.createElement("span");
      lab.className = "mm-lab";
      lab.textContent = `${c.icon} ${c.label}`;
      cell.append(num, lab);
      grid.append(cell);
      this.nums.set(c.zone, num);
      this.cells.set(c.zone, cell);
    }
    this.el.append(head, grid);
    host.appendChild(this.el);
  }

  /** sessions of the floor on screen (ended ones are not counted) */
  update(sessions: SessionView[], floor: string | null) {
    const here = sessions.filter((s) => s.floor === floor && s.state !== "ended");
    this.total.textContent = `${here.length}명`;
    for (const c of CELLS) {
      const n = here.filter((s) => s.zone === c.zone).length;
      this.nums.get(c.zone)!.textContent = String(n);
      this.cells.get(c.zone)!.classList.toggle("on", n > 0);
    }
  }
}
