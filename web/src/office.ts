// The office floor: background + depth-sorted props + farmers, kept in sync with the server.
import { Container, Sprite, Text } from "pixi.js";
import type { Application } from "pixi.js";
import type { SessionView, Zone } from "../../shared/types.ts";
import type { LoadedArt } from "./assets.ts";
import { Farmer } from "./character.ts";
import { APPRENTICE_POINTS, buildSlots, Grid, SUPERVISE_POINTS } from "./layout.ts";
import type { Pt, Slot } from "./layout.ts";

export class Office {
  readonly world = new Container();
  private layer = new Container();
  private overlay = new Container();
  private grid: Grid;
  private slots: Slot[];
  private farmers = new Map<string, Farmer>();
  private sessions = new Map<string, SessionView>();
  private hovered: Farmer | null = null;

  private app: Application;
  private tip: HTMLElement;

  constructor(app: Application, art: LoadedArt, tip: HTMLElement) {
    this.app = app;
    this.tip = tip;
    this.grid = new Grid(art.floor);
    this.slots = buildSlots(art.floor);
    const labels = new Container();
    this.world.addChild(new Sprite(art.base), labels, this.layer, this.overlay);
    this.overlay.sortableChildren = true;
    this.layer.sortableChildren = true;
    for (const { prop, texture } of art.props) {
      const s = new Sprite(texture);
      s.position.set(prop.x, prop.y);
      s.zIndex = prop.sortY;
      this.layer.addChild(s);
    }
    for (const z of Object.values(art.floor.zones)) {
      const [x0, y0, x1, y1] = z.grid;
      const p = this.grid.toPx({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
      const t = new Text({ text: `${z.label} · ${z.state}`, style: {
        fontSize: 14, fill: "#5a5550", fontWeight: "bold", stroke: { color: "#ffffff", width: 4 } } });
      t.anchor.set(0.5);
      t.alpha = 0.45;
      t.position.set(p.x, p.y);
      labels.addChild(t);
    }
    app.ticker.add((tk) => this.tick(tk.deltaMS / 1000));
  }

  /** Full state from the server. */
  snapshot(list: SessionView[]) {
    const ids = new Set(list.map((s) => s.id));
    for (const id of [...this.sessions.keys()]) if (!ids.has(id)) this.remove(id);
    for (const s of list) this.upsert(s, false);
  }

  upsert(s: SessionView, fresh = true) {
    this.sessions.set(s.id, s);
    let f = this.farmers.get(s.id);
    if (!f) {
      f = new Farmer(s, this.grid, this.layer, this.overlay, fresh);
      f.root.on("pointerover", () => (this.hovered = f!));
      f.root.on("pointerout", () => (this.hovered === f ? (this.hovered = null) : null));
      this.farmers.set(s.id, f);
    } else f.setSession(s);
    this.allocate();
  }

  remove(id: string) {
    this.sessions.delete(id);
    const f = this.farmers.get(id);
    if (f) f.setSession({ ...f.s, state: "ended" });
  }

  count() {
    return [...this.sessions.values()].filter((s) => s.state !== "ended").length;
  }

  /** Decide where every farmer goes: zone from the state, spot from the level (first come, first served). */
  private allocate() {
    const taken = new Set<string>();
    const supervised = new Set<string>();
    const order = [...this.farmers.values()]
      .filter((f) => f.s.state !== "ended")
      .sort((a, b) => a.s.startedAt - b.s.startedAt);
    let apprenticeCursor = 0;
    let superviseCursor = 0;

    for (const f of order) {
      const s = f.s;
      const zone: Zone = s.zone;
      // working with apprentices -> supervise from the edge of the farm
      if (s.state === "working" && s.apprentices.length > 0 && superviseCursor < SUPERVISE_POINTS.length) {
        const sp = SUPERVISE_POINTS[superviseCursor++];
        supervised.add(s.id);
        const pts: Pt[] = [];
        for (let i = 0; i < Math.min(5, s.apprentices.length); i++) {
          pts.push(APPRENTICE_POINTS[apprenticeCursor++ % APPRENTICE_POINTS.length]);
        }
        f.setApprenticePoints(pts);
        f.assign(null, sp);
        continue;
      }
      f.setApprenticePoints(APPRENTICE_POINTS.slice(apprenticeCursor, apprenticeCursor + 5));
      const keep = f.slot && f.slot.zone === zone && !taken.has(f.slot.id) ? f.slot : null;
      const inZone = this.slots.filter((x) => x.zone === zone && !taken.has(x.id));
      const choice = keep && keep.levels.includes(s.level)
        ? keep
        : inZone.find((x) => x.levels.includes(s.level))
          ?? keep
          ?? inZone.find((x) => x.levels.length > 0)
          ?? inZone[0]
          ?? this.slots.find((x) => x.zone === zone)!;
      taken.add(choice.id);
      f.assign(choice, null);
    }
  }

  private tick(dt: number) {
    for (const [id, f] of this.farmers) {
      f.update(Math.min(dt, 0.1));
      if (f.dead) {
        f.destroy();
        this.farmers.delete(id);
      }
    }
    if (this.hovered && !this.hovered.dead) {
      const p = this.hovered.root.getGlobalPosition();
      this.tip.innerHTML = this.hovered.tooltip();
      this.tip.style.display = "block";
      this.tip.style.left = `${p.x + 24}px`;
      this.tip.style.top = `${p.y - 120}px`;
    } else this.tip.style.display = "none";
  }

  /** Fit the floor in the window; wheel zooms, drag pans. */
  enableCamera(floorW: number, floorH: number) {
    const view = this.app.canvas;
    const fit = () => {
      const s = Math.min(window.innerWidth / floorW, (window.innerHeight - 40) / floorH) * 0.98;
      this.world.scale.set(s);
      this.world.position.set((window.innerWidth - floorW * s) / 2, 40 + (window.innerHeight - 40 - floorH * s) / 2);
    };
    fit();
    window.addEventListener("resize", fit);
    view.addEventListener("wheel", (e) => {
      e.preventDefault();
      const k = Math.exp(-e.deltaY * 0.0015);
      const s = Math.min(3, Math.max(0.3, this.world.scale.x * k));
      const r = s / this.world.scale.x;
      this.world.position.set(e.clientX - (e.clientX - this.world.x) * r, e.clientY - (e.clientY - this.world.y) * r);
      this.world.scale.set(s);
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    view.addEventListener("pointerdown", (e) => (drag = { x: e.clientX - this.world.x, y: e.clientY - this.world.y }));
    window.addEventListener("pointerup", () => (drag = null));
    window.addEventListener("pointermove", (e) => {
      if (drag) this.world.position.set(e.clientX - drag.x, e.clientY - drag.y);
    });
    view.addEventListener("dblclick", fit);
  }
}
