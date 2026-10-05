// Camera toolbar (bottom right): turn the room by 90°, top view, zoom, fit.
// Keys: Q / E turn, T top view, + / - zoom, 0 fit. Mouse: wheel zoom, drag pan, right-drag turn.
import type { View } from "./assets.ts";
import type { Office } from "./office.ts";

const KEY = "ai-office.view";
const SIDES = ["남동쪽", "북동쪽", "북서쪽", "남서쪽"];

function load(): View | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as View | null;
    return v && [0, 1, 2, 3].includes(v.turn) ? { turn: v.turn, top: !!v.top } : null;
  } catch {
    return null;
  }
}

function save(v: View) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // private window: the view is just not remembered
  }
}

export class ViewBar {
  private label: HTMLElement;
  private topBtn: HTMLButtonElement;
  private office: Office;

  constructor(host: HTMLElement, office: Office) {
    this.office = office;
    const bar = document.createElement("div");
    bar.className = "viewbar";
    bar.innerHTML = `
      <button type="button" data-act="left" title="왼쪽으로 돌리기 (Q, 우클릭 드래그)">⟲</button>
      <span class="vb-label"></span>
      <button type="button" data-act="right" title="오른쪽으로 돌리기 (E, 우클릭 드래그)">⟳</button>
      <button type="button" data-act="top" class="vb-top" title="위에서 보기 (T)">탑뷰</button>
      <span class="vb-sep"></span>
      <button type="button" data-act="out" title="축소 (-, 휠)">−</button>
      <button type="button" data-act="in" title="확대 (+, 휠)">+</button>
      <button type="button" data-act="fit" title="화면에 맞추기 (0, 더블클릭)">⌂</button>`;
    host.appendChild(bar);
    this.label = bar.querySelector(".vb-label")!;
    this.topBtn = bar.querySelector(".vb-top")!;
    bar.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLButtonElement>("button")?.dataset.act;
      if (act) this.act(act);
    });
    window.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || t.closest("input, textarea, select, [contenteditable]")) return;
      const act = { q: "left", e: "right", t: "top", "+": "in", "=": "in", "-": "out", "0": "fit" }[e.key.toLowerCase()];
      if (act) this.act(act);
    });
    office.onView = (v) => {
      this.show(v);
      save(v);
    };
    this.show(office.currentView);
    const saved = load();
    if (saved) void office.setView(saved).catch(() => {});
  }

  private act(act: string) {
    const v = this.office.currentView;
    if (act === "left" || act === "right") {
      // leaving the top view keeps the last side
      void this.office.setView({ turn: v.top ? v.turn : v.turn + (act === "right" ? 1 : -1), top: false });
    } else if (act === "top") void this.office.setView({ turn: v.turn, top: !v.top });
    else if (act === "in") this.office.zoomBy(1.2);
    else if (act === "out") this.office.zoomBy(1 / 1.2);
    else if (act === "fit") this.office.resetCamera();
  }

  private show(v: View) {
    this.label.textContent = v.top ? "위에서" : SIDES[v.turn];
    this.topBtn.classList.toggle("on", v.top);
  }
}
