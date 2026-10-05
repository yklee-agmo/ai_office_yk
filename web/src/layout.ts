// Floor layout logic, driven by the spots exported from Blender (art/scripts/build_floor.py):
// grid <-> screen, zone lookup, walking paths (hubs, fence gaps, farm aisles) and the spots farmers take.
import type { Zone } from "../../shared/types.ts";
import type { Dir, FloorData, FloorSpot } from "./assets.ts";

export type Pt = { x: number; y: number };

/** Facing direction for a movement on the grid (the character faces -Y = "sw"). */
export function dirOf(dx: number, dy: number): Dir {
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "se" : "nw";
  return dy > 0 ? "ne" : "sw";
}

export interface Slot {
  id: string;
  zone: Zone;
  at: Pt;
  dir: Dir;
  /** action per level */
  action: (level: 1 | 2 | 3) => string;
  /** preferred by these levels (others only use it as a fallback) */
  levels: number[];
  /** tractor lane: the farmer drives back and forth between at and laneEnd */
  laneEnd?: Pt;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
const nearest = (values: number[], v: number) =>
  values.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best));
const pt = (s: FloorSpot): Pt => ({ x: s.grid[0], y: s.grid[1] });

export class Layout {
  readonly slots: Slot[];
  readonly supervisePoints: Pt[];
  readonly apprenticePoints: Pt[];
  readonly wanderPoints: Pt[];
  readonly elevator: Pt;
  /** where the shipping truck waits (push = ship the harvest) */
  readonly truck: Pt | null;
  private g: FloorData["grid"];
  private zones: [Zone, [number, number, number, number]][];
  private hubs = new Map<Zone, Pt>();
  private gates: { a: Zone; b: Zone; p: Pt }[] = [];
  private farmRows: number[];
  private farmCols: number[];

  constructor(floor: FloorData) {
    this.g = floor.grid;
    this.zones = Object.entries(floor.zones).map(([k, z]) => [k as Zone, z.grid]);
    const spots = floor.spots;
    const by = (zone: string | null, pose: string) =>
      spots.filter((s) => (zone === null || s.zone === zone) && s.pose === pose);

    for (const s of by(null, "hub")) this.hubs.set(s.zone, pt(s));
    for (const s of by(null, "gate")) {
      const [a, b] = s.note.split("|") as [Zone, Zone];
      this.gates.push({ a, b, p: pt(s) });
    }
    this.farmRows = by("farm", "aisle_row").map((s) => s.grid[1]).sort((a, b) => a - b);
    this.farmCols = by("farm", "aisle_col").map((s) => s.grid[0]).sort((a, b) => a - b);
    this.supervisePoints = by("farm", "supervise").map(pt);
    this.apprenticePoints = by("farm", "apprentice").map(pt);
    this.wanderPoints = [...by("outdoor", "walk"), ...by("outdoor", "extra")].map(pt);
    this.elevator = pt(by("lounge", "enter")[0]);
    const truck = by("outdoor", "truck")[0];
    this.truck = truck ? pt(truck) : null;
    this.slots = this.buildSlots(spots, by);
  }

  toPx(p: Pt): Pt {
    const g = this.g;
    return { x: g.origin[0] + p.x * g.x[0] + p.y * g.y[0], y: g.origin[1] + p.x * g.x[1] + p.y * g.y[1] };
  }

  /** middle of the farm: where apprentices come from and hand in their basket when the farmer is elsewhere */
  get farmHub(): Pt {
    return this.hubs.get("farm") ?? this.apprenticePoints[0] ?? this.elevator;
  }

  zoneAt(p: Pt): Zone {
    for (const [z, [x0, y0, x1, y1]] of this.zones) if (p.x >= x0 && p.x < x1 && p.y >= y0 && p.y < y1) return z;
    // on the outer edge: the closest zone
    let best: Zone = "lounge";
    let bestD = Infinity;
    for (const [z, [x0, y0, x1, y1]] of this.zones) {
      const d = Math.hypot(Math.max(x0 - p.x, 0, p.x - x1), Math.max(y0 - p.y, 0, p.y - y1));
      if (d < bestD) [best, bestD] = [z, d];
    }
    return best;
  }

  private zoneRoute(from: Zone, to: Zone): Zone[] {
    const prev = new Map<Zone, Zone | null>([[from, null]]);
    const queue: Zone[] = [from];
    while (queue.length) {
      const z = queue.shift()!;
      if (z === to) break;
      for (const g of this.gates) {
        const n = g.a === z ? g.b : g.b === z ? g.a : null;
        if (n && !prev.has(n)) {
          prev.set(n, z);
          queue.push(n);
        }
      }
    }
    const route: Zone[] = [];
    for (let z: Zone | null = to; z; z = prev.get(z) ?? null) route.unshift(z);
    return route;
  }

  /** Route between two farm points that never crosses a bed: row -> end column -> row. */
  farmRoute(a: Pt, b: Pt): Pt[] {
    const ra = nearest(this.farmRows, a.y);
    const rb = nearest(this.farmRows, b.y);
    const pts: Pt[] = [];
    if (!near(a.y, ra)) pts.push({ x: a.x, y: ra });
    if (ra !== rb) {
      const col = nearest(this.farmCols, (a.x + b.x) / 2);
      pts.push({ x: col, y: ra }, { x: col, y: rb });
    }
    if (!near(b.y, rb)) pts.push({ x: b.x, y: rb });
    pts.push(b);
    return pts;
  }

  /** Waypoints from `from` to `to` (excluding `from`): hubs and fence gaps between zones, aisles in the farm. */
  pathBetween(from: Pt, to: Pt): Pt[] {
    const za = this.zoneAt(from);
    const zb = this.zoneAt(to);
    const coarse: Pt[] = [];
    if (za !== zb) {
      const route = this.zoneRoute(za, zb);
      coarse.push(this.hubs.get(za)!);
      for (let i = 0; i < route.length - 1; i++) {
        const g = this.gates.find((x) =>
          (x.a === route[i] && x.b === route[i + 1]) || (x.b === route[i] && x.a === route[i + 1]))!;
        coarse.push(g.p, this.hubs.get(route[i + 1])!);
      }
    }
    coarse.push(to);
    const pts: Pt[] = [];
    let prev = from;
    for (const p of coarse) {
      const mid = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2 };
      if (this.zoneAt(mid) === "farm") pts.push(...this.farmRoute(prev, p));
      else pts.push(p);
      prev = p;
    }
    return pts;
  }

  private buildSlots(spots: FloorSpot[], by: (zone: string | null, pose: string) => FloorSpot[]): Slot[] {
    const slots: Slot[] = [];
    const add = (s: Slot) => slots.push(s);
    const laneEndX = this.farmCols.length ? this.farmCols[this.farmCols.length - 1] - 0.55 : 6;

    // farm
    by("farm", "work").forEach((s) => add({ id: s.name, zone: "farm", at: pt(s), dir: s.dir, levels: [1, 2],
      action: (lv) => (lv === 1 ? "water" : lv === 2 ? "pickaxe" : "idle") }));
    by("farm", "tractor").forEach((s) => add({ id: s.name, zone: "farm", at: pt(s), dir: "se", levels: [3],
      laneEnd: { x: laneEndX, y: s.grid[1] }, action: (lv) => (lv === 3 ? "drive" : "idle") }));
    // office
    by("office", "sit").forEach((s) => {
      const lv3 = s.note.includes("Lv3");
      add({ id: s.name, zone: "office", at: pt(s), dir: s.dir, levels: lv3 ? [3] : [2, 3],
        action: (lv) => (lv === 3 ? "type_pro" : "type") });
    });
    by("office", "stand").forEach((s) => add({ id: s.name, zone: "office", at: pt(s), dir: s.dir, levels: [1],
      action: (lv) => (lv === 1 ? "memo" : "idle") }));
    // lounge
    by("lounge", "stand").forEach((s) => add({ id: s.name, zone: "lounge", at: pt(s), dir: s.dir, levels: [1],
      action: (lv) => (lv === 1 ? "coffee" : "idle") }));
    by("lounge", "sit").forEach((s) => {
      const massage = s.note.includes("Lv3");
      add({ id: s.name, zone: "lounge", at: pt(s), dir: s.dir, levels: massage ? [3] : [2, 3],
        action: (lv) => (massage && lv === 3 ? "massage" : lv === 2 ? "sofa_mug" : "sit") });
    });
    // outdoor
    by("outdoor", "sit").forEach((s, i) => add({ id: s.name, zone: "outdoor", at: pt(s), dir: s.dir, levels: [2],
      action: (lv) => (lv === 2 && i === 0 ? "bench_rest" : "sit") }));
    by("outdoor", "rest").forEach((s) => add({ id: s.name, zone: "outdoor", at: pt(s), dir: s.dir, levels: [3],
      action: (lv) => (lv === 3 ? "shade_rest" : "idle") }));
    by("outdoor", "walk").forEach((s) => add({ id: s.name, zone: "outdoor", at: pt(s), dir: s.dir, levels: [1, 2, 3],
      action: () => "wander" }));
    // generic standing room when the nice spots are taken
    for (const s of spots.filter((x) => x.pose === "extra")) {
      add({ id: s.name, zone: s.zone, at: pt(s), dir: "sw", levels: [],
        action: () => (s.zone === "outdoor" ? "wander" : "idle") });
    }
    return slots;
  }
}
