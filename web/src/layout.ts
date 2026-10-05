// Floor layout logic: grid <-> screen, walking paths between zones, and which spot each farmer takes.
import type { Zone } from "../../shared/types.ts";
import type { Dir, FloorData, FloorSpot } from "./assets.ts";

export type Pt = { x: number; y: number };

export class Grid {
  private g: FloorData["grid"];
  constructor(floor: FloorData) {
    this.g = floor.grid;
  }
  toPx(p: Pt): Pt {
    const g = this.g;
    return { x: g.origin[0] + p.x * g.x[0] + p.y * g.y[0], y: g.origin[1] + p.x * g.x[1] + p.y * g.y[1] };
  }
}

export function zoneAt(p: Pt): Zone {
  if (p.x < 6) return p.y >= 6 ? "farm" : "lounge";
  return p.y >= 6 ? "office" : "outdoor";
}

/** Facing direction for a movement on the grid (the character faces -Y = "sw"). */
export function dirOf(dx: number, dy: number): Dir {
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "se" : "nw";
  return dy > 0 ? "ne" : "sw";
}

// ---- paths: zone hubs connected through the gaps in the fences / hedges
const HUB: Record<Zone, Pt> = {
  farm: { x: 3.0, y: 8.05 }, office: { x: 9.0, y: 9.05 }, lounge: { x: 2.8, y: 3.9 }, outdoor: { x: 9.0, y: 3.0 },
};
const GATES: { a: Zone; b: Zone; p: Pt }[] = [
  { a: "farm", b: "office", p: { x: 6.0, y: 9.5 } },
  { a: "farm", b: "lounge", p: { x: 3.0, y: 6.0 } },
  { a: "lounge", b: "outdoor", p: { x: 6.0, y: 3.0 } },
  { a: "office", b: "outdoor", p: { x: 9.0, y: 6.0 } },
];

function zoneRoute(from: Zone, to: Zone): Zone[] {
  const prev = new Map<Zone, Zone | null>([[from, null]]);
  const queue: Zone[] = [from];
  while (queue.length) {
    const z = queue.shift()!;
    if (z === to) break;
    for (const g of GATES) {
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

// ---- inside the farm: walk only on the aisles between the beds (rows) and at both ends (columns)
const FARM_ROWS = [6.3, 8.05, 9.95, 11.65];  // aisle centres: fence|bed3, bed3|bed2, bed2|bed1, bed1|fence
const FARM_COLUMNS = [0.5, 5.5];
const near = (a: number, b: number) => Math.abs(a - b) < 0.05;

function nearest(values: number[], v: number) {
  return values.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best));
}

/** Route between two farm points that never crosses a bed: row -> end column -> row. */
export function farmRoute(a: Pt, b: Pt): Pt[] {
  const ra = nearest(FARM_ROWS, a.y);
  const rb = nearest(FARM_ROWS, b.y);
  const pts: Pt[] = [];
  if (!near(a.y, ra)) pts.push({ x: a.x, y: ra });
  if (ra !== rb) {
    const col = nearest(FARM_COLUMNS, (a.x + b.x) / 2);
    pts.push({ x: col, y: ra }, { x: col, y: rb });
  }
  if (!near(b.y, rb)) pts.push({ x: b.x, y: rb });
  pts.push(b);
  return pts;
}

/** Waypoints from `from` to `to` (excluding `from`): hubs and fence gaps between zones, aisles inside the farm. */
export function pathBetween(from: Pt, to: Pt): Pt[] {
  const za = zoneAt(from);
  const zb = zoneAt(to);
  const coarse: Pt[] = [];
  if (za !== zb) {
    const route = zoneRoute(za, zb);
    coarse.push(HUB[za]);
    for (let i = 0; i < route.length - 1; i++) {
      const g = GATES.find((x) => (x.a === route[i] && x.b === route[i + 1]) || (x.b === route[i] && x.a === route[i + 1]))!;
      coarse.push(g.p, HUB[route[i + 1]]);
    }
  }
  coarse.push(to);
  const pts: Pt[] = [];
  let prev = from;
  for (const p of coarse) {
    const mid = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2 };
    if (zoneAt(mid) === "farm") pts.push(...farmRoute(prev, p));
    else pts.push(p);
    prev = p;
  }
  return pts;
}

// ---- slots: where a farmer settles in a zone, and what it does there
export interface Slot {
  id: string;
  zone: Zone;
  at: Pt;
  dir: Dir;
  /** action per level; null = use the generic fallback */
  action: (level: 1 | 2 | 3) => string;
  /** preferred by these levels (others only use it as a fallback) */
  levels: number[];
  /** tractor lane: the farmer drives back and forth between at and laneEnd */
  laneEnd?: Pt;
}

const pt = (s: FloorSpot): Pt => ({ x: s.grid[0], y: s.grid[1] });

export function buildSlots(floor: FloorData): Slot[] {
  const slots: Slot[] = [];
  const add = (s: Slot) => slots.push(s);
  const spots = floor.spots;
  const by = (zone: string, pose: string) => spots.filter((s) => s.zone === zone && s.pose === pose);

  // farm
  by("farm", "work").forEach((s) => add({ id: s.name, zone: "farm", at: pt(s), dir: s.dir, levels: [1, 2],
    action: (lv) => (lv === 1 ? "water" : lv === 2 ? "pickaxe" : "idle") }));
  [8.05, 9.95].forEach((y, i) => add({ id: `lane${i}`, zone: "farm", at: { x: 0.9, y }, dir: "se", levels: [3],
    laneEnd: { x: 5.1, y }, action: (lv) => (lv === 3 ? "drive" : "idle") }));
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
  const extra: Record<Zone, Pt[]> = {
    farm: [{ x: 1.2, y: 6.3 }, { x: 4.8, y: 6.3 }, { x: 5.4, y: 11.4 }, { x: 0.8, y: 11.3 }],
    office: [{ x: 8.9, y: 9.0 }, { x: 11.3, y: 9.0 }, { x: 7.0, y: 6.8 }, { x: 10.0, y: 6.8 }, { x: 11.4, y: 11.0 }],
    lounge: [{ x: 3.2, y: 1.4 }, { x: 4.3, y: 2.6 }, { x: 4.6, y: 3.8 }, { x: 2.6, y: 4.4 }, { x: 4.6, y: 1.2 }],
    outdoor: [{ x: 7.4, y: 1.8 }, { x: 9.8, y: 4.0 }, { x: 8.2, y: 3.3 }, { x: 10.6, y: 2.8 }, { x: 7.0, y: 4.6 }],
  };
  for (const [zone, pts] of Object.entries(extra) as [Zone, Pt[]][]) {
    pts.forEach((p, i) => add({ id: `${zone}-extra${i}`, zone, at: p, dir: "sw", levels: [],
      action: () => (zone === "outdoor" ? "wander" : "idle") }));
  }
  return slots;
}

/** Points where a farmer supervises its apprentices (edge of the farm). */
export const SUPERVISE_POINTS: Pt[] = [{ x: 5.4, y: 7.05 }, { x: 5.4, y: 10.9 }, { x: 0.7, y: 9.0 }, { x: 0.7, y: 7.0 }];

/** Apprentice work positions in the farm rows. */
export const APPRENTICE_POINTS: Pt[] = [
  { x: 1.6, y: 8.05 }, { x: 2.6, y: 8.05 }, { x: 3.6, y: 8.05 }, { x: 4.6, y: 8.05 },
  { x: 1.6, y: 9.95 }, { x: 2.6, y: 9.95 }, { x: 3.6, y: 9.95 }, { x: 4.6, y: 9.95 },
  { x: 2.2, y: 6.3 }, { x: 3.9, y: 6.3 },
];

export const ELEVATOR: Pt = { x: 0.9, y: 4.9 };
export const WANDER_POINTS: Pt[] = [
  { x: 7.4, y: 2.6 }, { x: 9.4, y: 1.6 }, { x: 10.4, y: 3.6 }, { x: 8.0, y: 3.4 }, { x: 7.2, y: 4.2 }, { x: 9.8, y: 4.6 },
];
