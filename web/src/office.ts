// The office floor: background + depth-sorted props + farmers, kept in sync with the server.
import { AnimatedSprite, Container, Sprite, Text } from "pixi.js";
import type { Application } from "pixi.js";
import type { FloorView, SessionView, Zone } from "../../shared/types.ts";
import { anim, icon, loadFloor, setViewTurn } from "./assets.ts";
import type { LoadedArt, View } from "./assets.ts";
import { Farmer } from "./character.ts";
import { ElevatorDoors } from "./elevator.ts";
import { Layout } from "./layout.ts";
import type { Pt, Slot } from "./layout.ts";

/** 바닥 그림을 가운데 칸에 맞출 때 남기는 여백 (px) */
const FIT_PAD = 16;

export class Office {
  readonly world = new Container();
  private layer = new Container();
  private overlay = new Container();
  private grid: Layout;
  private slots: Slot[];
  private farmers = new Map<string, Farmer>();
  private sessions = new Map<string, SessionView>();
  private hovered: Farmer | null = null;
  /** floor (project) shown right now; sessions of other floors are kept but not drawn */
  private floor: string | null = null;
  private floorSign: Text;
  /** a farmer was clicked */
  onSelect?: (s: SessionView) => void;
  /** the 수확물 crate by a farmer was clicked */
  onHarvest?: (s: SessionView) => void;
  // shipping truck of this floor (push result)
  private truck = new AnimatedSprite([icon("crate")]);
  private truckWarn = new Sprite(icon("warning"));
  private truckMode: "hidden" | "parked" | "drive" | "stuck" = "hidden";
  private truckX = 0;
  private truckT = 0;
  private shipped = new Set<string>();

  private app: Application;
  private tip: HTMLElement;

  private base = new Sprite();
  private labels = new Container();
  private propSprites: Sprite[] = [];
  private doors: ElevatorDoors | null = null;
  private view: View = { turn: 0, top: false };
  private floorSize = { w: 0, h: 0 };
  /** re-fit the camera (set by enableCamera) */
  private fit: () => void = () => {};
  /** the camera view changed (toolbar) */
  onView?: (v: View) => void;

  constructor(app: Application, art: LoadedArt, tip: HTMLElement) {
    this.app = app;
    this.tip = tip;
    this.world.addChild(this.base, this.labels, this.layer, this.overlay);
    this.overlay.sortableChildren = true;
    this.layer.sortableChildren = true;
    this.floorSign = new Text({ text: "", style: {
      fontSize: 15, fill: "#ffffff", fontWeight: "bold", stroke: { color: "#d9746a", width: 4 } } });
    this.floorSign.anchor.set(0.5, 1);
    this.world.addChild(this.floorSign);
    this.grid = new Layout(art.floor);
    this.slots = this.grid.slots;
    this.buildFloor(art);
    this.truck.visible = false;
    this.truckWarn.anchor.set(0.5, 0.85);
    this.truckWarn.scale.set(0.55);
    this.truckWarn.visible = false;
    this.layer.addChild(this.truck);
    this.overlay.addChild(this.truckWarn);
    app.ticker.add((tk) => this.tick(tk.deltaMS / 1000));
  }

  /** background, props, zone labels and the floor sign for the current view */
  private buildFloor(art: LoadedArt) {
    this.grid = new Layout(art.floor);
    this.slots = this.grid.slots;
    this.floorSize = { w: art.floor.base.w, h: art.floor.base.h };
    this.base.texture = art.base;
    for (const sp of this.propSprites) sp.destroy();
    this.propSprites = [];
    for (const { prop, texture } of art.props) {
      const sp = new Sprite(texture);
      sp.position.set(prop.x, prop.y);
      sp.zIndex = prop.sortY;
      this.layer.addChild(sp);
      this.propSprites.push(sp);
    }
    // elevator doors: only where the lounge wall is in the picture (not when it is cut away or from above)
    this.doors?.g.destroy();
    this.doors = new ElevatorDoors(art.floor, this.grid.elevator, !this.view.top && this.view.turn < 2);
    this.layer.addChild(this.doors.g);
    Farmer.elevator = this.doors;
    for (const c of this.labels.removeChildren()) c.destroy();
    for (const z of Object.values(art.floor.zones)) {
      const [x0, y0, x1, y1] = z.grid;
      const p = this.grid.toPx({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
      const t = new Text({ text: `${z.label} · ${z.state}`, style: {
        fontSize: 14, fill: "#5a5550", fontWeight: "bold", stroke: { color: "#ffffff", width: 4 } } });
      t.anchor.set(0.5);
      t.alpha = 0.45;
      t.position.set(p.x, p.y);
      this.labels.addChild(t);
    }
    // floor sign over the elevator: "3F · project"
    const sign = this.grid.toPx({ x: this.grid.elevator.x - 0.75, y: this.grid.elevator.y });
    this.floorSign.position.set(sign.x, sign.y - (this.view.top ? 40 : 150));
  }

  get currentView(): View {
    return this.view;
  }

  /** Change the camera: turn 0..3 (90° steps around the room) or straight from above. */
  async setView(v: { turn: number; top: boolean }) {
    const next: View = { turn: (((v.turn % 4) + 4) % 4) as View["turn"], top: v.top };
    if (next.turn === this.view.turn && next.top === this.view.top) return;
    const art = await loadFloor(next);
    this.view = next;
    setViewTurn(next.top ? 0 : next.turn);
    this.buildFloor(art);
    // farmers keep their sessions; they are placed again on the new floor picture
    for (const [id, farmer] of this.farmers) {
      farmer.destroy();
      this.farmers.delete(id);
    }
    this.hovered = null;
    for (const s of this.sessions.values()) if (s.floor === this.floor && s.state !== "ended") this.upsert(s, false);
    this.truckMode = "hidden";
    this.truck.visible = false;
    this.truckWarn.visible = false;
    this.updateTruck(true);
    this.fit();
    this.onView?.(next);
  }

  /** zoom around the middle of the screen (toolbar buttons) */
  zoomBy(k: number) {
    const s = Math.min(3, Math.max(0.3, this.world.scale.x * k));
    const r = s / this.world.scale.x;
    const cx = this.app.screen.width / 2;
    const cy = this.app.screen.height / 2;
    this.world.position.set(cx - (cx - this.world.x) * r, cy - (cy - this.world.y) * r);
    this.world.scale.set(s);
  }

  resetCamera() {
    this.fit();
  }

  get currentFloor() {
    return this.floor;
  }

  /** Switch the floor: farmers of that project appear on their spots, the others are hidden. */
  setFloor(f: FloorView | null) {
    this.floor = f?.key ?? null;
    this.floorSign.text = f ? `${f.number}F · ${f.name}` : "";
    for (const [id, farmer] of this.farmers) {
      farmer.destroy();
      this.farmers.delete(id);
    }
    this.hovered = null;
    for (const s of this.sessions.values()) if (s.floor === this.floor && s.state !== "ended") this.upsert(s, false);
    this.shipped.clear();
    this.updateTruck(true);
  }

  private setTruckAnim(name: "parked" | "drive" | "stuck") {
    const a = anim("truck", name, "se");
    if (!a) return;
    this.truck.textures = a.textures;
    this.truck.anchor.set(a.anchor.x, a.anchor.y);
    this.truck.animationSpeed = name === "stuck" ? 0.2 : 0.15;
    this.truck.play();
  }

  /** Truck follows the floor's shipping states: shipping -> parked, shipped -> drives off, stuck -> mud + warning. */
  private updateTruck(reset = false) {
    const spot = this.grid.truck;
    if (!spot) return;
    const here = [...this.sessions.values()].filter((s) => s.floor === this.floor && s.state !== "ended");
    const stuck = here.some((s) => s.shipping === "stuck");
    const shipping = here.some((s) => s.shipping === "shipping");
    const fresh = here.filter((s) => s.shipping === "shipped" && !this.shipped.has(s.id));
    for (const s of here) if (s.shipping !== "shipped") this.shipped.delete(s.id);
    let mode = this.truckMode;
    if (stuck) mode = "stuck";
    else if (fresh.length && !reset) mode = "drive";
    else if (shipping) mode = "parked";
    else if (mode !== "drive") mode = "hidden";
    for (const s of fresh) this.shipped.add(s.id);
    if (mode === this.truckMode) return;
    this.truckMode = mode;
    this.truckX = spot.x;
    this.truckT = 0;
    this.truck.alpha = 1;
    this.truck.visible = mode !== "hidden";
    this.truckWarn.visible = mode === "stuck";
    if (mode !== "hidden") this.setTruckAnim(mode);
  }


  all(): SessionView[] {
    return [...this.sessions.values()];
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
    if (s.floor !== this.floor) {
      // moved to (or lives on) another floor
      if (f) {
        f.destroy();
        this.farmers.delete(s.id);
        this.allocate();
      }
      return;
    }
    if (!f) {
      f = new Farmer(s, this.grid, this.layer, this.overlay, fresh, () => this.walksExcept(f!));
      f.root.on("pointerover", () => (this.hovered = f!));
      f.root.on("pointerout", () => (this.hovered === f ? (this.hovered = null) : null));
      f.root.on("pointertap", () => this.onSelect?.(f!.s));
      f.onCrate = (cur) => this.onHarvest?.(cur);
      this.farmers.set(s.id, f);
    } else f.setSession(s);
    this.allocate();
    this.updateTruck();
  }

  remove(id: string) {
    this.sessions.delete(id);
    const f = this.farmers.get(id);
    if (f) f.setSession({ ...f.s, state: "ended" });
  }

  /** Farmers of this floor with to-dos, and where above their heads the badges go (screen px). */
  todoAnchors(): { s: SessionView; x: number; y: number }[] {
    return [...this.farmers.values()].flatMap((f) => {
      const p = f.todoAnchor();
      return p ? [{ s: f.s, ...p }] : [];
    });
  }

  /** Walks in progress of everyone but `me` (so a new walk can keep clear of them). */
  private walksExcept(me: Farmer): Pt[][] {
    return [...this.farmers.values()].flatMap((o) => (o !== me && o.walking ? [o.walking] : []));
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
      if (s.state === "working" && s.apprentices.length > 0 && superviseCursor < this.grid.supervisePoints.length) {
        const sp = this.grid.supervisePoints[superviseCursor++];
        supervised.add(s.id);
        const pts: Pt[] = [];
        for (let i = 0; i < Math.min(5, s.apprentices.length); i++) {
          pts.push(this.grid.apprenticePoints[apprenticeCursor++ % this.grid.apprenticePoints.length]);
        }
        f.setApprenticePoints(pts);
        f.assign(null, sp);
        continue;
      }
      f.setApprenticePoints(this.grid.apprenticePoints.slice(apprenticeCursor, apprenticeCursor + 5));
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
    const spot = this.grid.truck;
    if (spot && this.truckMode !== "hidden") {
      if (this.truckMode === "drive") {
        this.truckT += dt;
        if (this.truckT > 0.8) this.truckX += 2.2 * dt; // pull away along +x
        if (this.truckT > 2.5) this.truck.alpha = Math.max(0, this.truck.alpha - dt * 1.5);
        if (this.truck.alpha <= 0) {
          this.truckMode = "hidden";
          this.truck.visible = false;
        }
      }
      const p = this.grid.toPx({ x: this.truckX, y: spot.y });
      this.truck.position.set(p.x, p.y);
      this.truck.zIndex = p.y;
      this.truckWarn.position.set(p.x, p.y - 105);
    }
    this.doors?.update(Math.min(dt, 0.1));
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

  /** 화면 좌표 → 캔버스 좌표 (캔버스가 창 왼쪽 위에 있지 않으므로 꼭 거쳐야 함) */
  private local(e: { clientX: number; clientY: number }): Pt {
    const r = this.app.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /**
   * Fit the floor in the middle column; wheel zooms, left-drag pans,
   * right-drag (or Shift+drag) sideways turns the camera by 90°.
   */
  enableCamera() {
    const view = this.app.canvas;
    const fit = () => {
      const { w, h } = this.floorSize;
      const vw = this.app.screen.width;
      const vh = this.app.screen.height;
      const s = Math.min(vw / w, (vh - FIT_PAD) / h) * 0.98;
      this.world.scale.set(s);
      this.world.position.set((vw - w * s) / 2, FIT_PAD / 2 + (vh - FIT_PAD - h * s) / 2);
    };
    this.fit = fit;
    fit();
    // 창 크기·패널 접기로 가운데 칸이 바뀌면 main.ts가 app.resize() 뒤에 resetCamera()를 부릅니다.
    view.addEventListener("contextmenu", (e) => e.preventDefault());
    let turnDrag: { x: number; done: boolean } | null = null;
    view.addEventListener("pointerdown", (e) => {
      if (e.button === 2 || (e.button === 0 && e.shiftKey)) turnDrag = { x: e.clientX, done: false };
    });
    window.addEventListener("pointermove", (e) => {
      if (!turnDrag || turnDrag.done) return;
      const dx = e.clientX - turnDrag.x;
      if (Math.abs(dx) > 60) {
        turnDrag.done = true;
        void this.setView({ turn: this.view.turn + (dx > 0 ? 1 : -1), top: false });
      }
    });
    window.addEventListener("pointerup", () => (turnDrag = null));
    view.addEventListener("wheel", (e) => {
      e.preventDefault();
      const k = Math.exp(-e.deltaY * 0.0015);
      const s = Math.min(3, Math.max(0.3, this.world.scale.x * k));
      const r = s / this.world.scale.x;
      const p = this.local(e);
      this.world.position.set(p.x - (p.x - this.world.x) * r, p.y - (p.y - this.world.y) * r);
      this.world.scale.set(s);
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    view.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.shiftKey) return;
      const p = this.local(e);
      drag = { x: p.x - this.world.x, y: p.y - this.world.y };
    });
    window.addEventListener("pointerup", () => (drag = null));
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const p = this.local(e);
      this.world.position.set(p.x - drag.x, p.y - drag.y);
    });
    view.addEventListener("dblclick", fit);
  }
}
