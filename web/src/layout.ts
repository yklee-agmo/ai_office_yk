// Floor layout logic, driven by the spots exported from Blender (art/scripts/build_floor.py):
// grid <-> screen, zone lookup, walking paths (hubs, fence gaps, farm aisles) and the spots farmers take.
import type { Zone } from "../../shared/types.ts";
import type { Dir, FloorData, FloorSpot } from "./assets.ts";

export type Pt = { x: number; y: number };
export type Rng = () => number;

export interface RouteOpts {
  /** randomness: each walk takes a route of its own instead of the one fixed route */
  rng?: Rng;
  /** what the other characters still have to walk (each starts at their current position) */
  others?: Pt[][];
}

/** routes generated per walk; the pick avoids the others, or is random when nobody else walks */
const ROUTE_CANDIDATES = 6;
/** random picks stay within this factor of the shortest candidate (no silly detours) */
const MAX_DETOUR = 1.5;
const SAMPLE_STEP = 0.25;
const BUMP = 0.9;

const pick = <T>(xs: T[], rng: Rng): T => xs[Math.floor(rng() * xs.length) % xs.length];

function polyLength(from: Pt, pts: Pt[]): number {
  let len = 0;
  let prev = from;
  for (const p of pts) {
    len += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return len;
}

/** Points every SAMPLE_STEP along a walk: index i ~ where the walker is after i steps (everyone walks at one speed). */
function sample(pts: Pt[]): Pt[] {
  const out: Pt[] = pts.length ? [pts[0]] : [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / SAMPLE_STEP);
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** How much a walk runs into the others: bumping into someone at the same moment, a little for sharing their lane. */
function conflict(walk: Pt[], others: Pt[][]): number {
  const mine = sample(walk);
  let score = 0;
  for (const o of others) {
    const theirs = sample(o);
    for (let i = 0; i < mine.length; i++) {
      const t = theirs[Math.min(i, theirs.length - 1)];
      if (Math.hypot(mine[i].x - t.x, mine[i].y - t.y) < BUMP) score += 1;
      else if (theirs.some((q) => Math.hypot(mine[i].x - q.x, mine[i].y - q.y) < BUMP * 0.6)) score += 0.1;
    }
  }
  return score;
}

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
  /** depth (sortY) of the sofa / chair / bench this seat is on, in this view (see seatDepth) */
  seatSortY?: number;
}

/** furniture a farmer sits on (props of art/scripts/build_floor.py) */
const SEAT_PROP = /sofa|chair|bench/i;
/** a seat's foot point may sit a little below the furniture picture */
const SEAT_SLACK_PX = 20;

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
  /** standing room nobody sits at: walks may pass through these instead of the hub */
  private freeSpots: Pt[];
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
    this.freeSpots = [...by(null, "extra"), ...by("outdoor", "walk")].map(pt);
    this.elevator = pt(by("lounge", "enter")[0]);
    const truck = by("outdoor", "truck")[0];
    this.truck = truck ? pt(truck) : null;
    this.slots = this.buildSlots(spots, by);
    this.seatDepth(floor, spots);
  }

  /**
   * A sofa or bench has one depth for all of its seats, so from some camera angles a farmer on the far seat
   * counts as "behind" it and only its head shows over the backrest. Seats remember the depth of the
   * furniture they are on; the farmer sitting there is drawn just in front of it.
   */
  private seatDepth(floor: FloorData, spots: FloorSpot[]) {
    const seats = (floor.props?.items ?? []).filter((p) => SEAT_PROP.test(p.name));
    for (const slot of this.slots) {
      const spot = spots.find((s) => s.name === slot.id);
      if (!spot || (spot.pose !== "sit" && spot.pose !== "rest")) continue;
      const p = this.toPx(slot.at);
      const on = seats.filter((f) => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h + SEAT_SLACK_PX);
      if (on.length) slot.seatSortY = Math.max(...on.map((f) => f.sortY));
    }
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

  /** Every shortest zone route (the zones form a ring, so opposite corners have two). */
  private zoneRoutes(from: Zone, to: Zone): Zone[][] {
    let best: Zone[][] = [];
    const visit = (route: Zone[]) => {
      const z = route[route.length - 1];
      if (best.length && route.length > best[0].length) return;
      if (z === to) {
        if (best.length && route.length < best[0].length) best = [];
        best.push(route);
        return;
      }
      for (const g of this.gates) {
        const n = g.a === z ? g.b : g.b === z ? g.a : null;
        if (n && !route.includes(n)) visit([...route, n]);
      }
    };
    visit([from]);
    return best;
  }

  /** Where a walk passes through a zone: its hub, or (random) one of its free standing spots. */
  private waypoint(zone: Zone, rng?: Rng): Pt {
    const hub = this.hubs.get(zone)!;
    if (!rng || zone === "farm") return hub; // the farm has its own aisle logic
    const p = pick([hub, ...this.freeSpots.filter((s) => this.zoneAt(s) === zone)], rng);
    return { x: p.x + (rng() - 0.5) * 0.5, y: p.y + (rng() - 0.5) * 0.5 };
  }

  /** Route between two farm points that never crosses a bed: row -> end column -> row. */
  farmRoute(a: Pt, b: Pt, rng?: Rng): Pt[] {
    const ra = nearest(this.farmRows, a.y);
    const rb = nearest(this.farmRows, b.y);
    const pts: Pt[] = [];
    if (!near(a.y, ra)) pts.push({ x: a.x, y: ra });
    if (ra !== rb) {
      const col = rng ? pick(this.farmCols, rng) : nearest(this.farmCols, (a.x + b.x) / 2);
      pts.push({ x: col, y: ra }, { x: col, y: rb });
    }
    if (!near(b.y, rb)) pts.push({ x: b.x, y: rb });
    pts.push(b);
    return pts;
  }

  /**
   * Waypoints from `from` to `to` (excluding `from`): hubs and fence gaps between zones, aisles in the farm.
   * With `rng` the route varies per walk (ring direction, waypoints, farm column): it keeps clear of the
   * `others` that are walking, and is just random when nobody else is.
   */
  pathBetween(from: Pt, to: Pt, opts: RouteOpts = {}): Pt[] {
    const { rng } = opts;
    if (!rng) return this.route(from, to);
    const cands = Array.from({ length: ROUTE_CANDIDATES }, () => this.route(from, to, rng));
    const lens = cands.map((c) => polyLength(from, c));
    const shortest = Math.min(...lens);
    const others = (opts.others ?? []).filter((o) => o.length > 1);
    if (!others.length) return pick(cands.filter((_, i) => lens[i] <= shortest * MAX_DETOUR + 0.5), rng);
    let best = cands[0];
    let bestScore = Infinity;
    cands.forEach((c, i) => {
      const score = conflict([from, ...c], others) + (lens[i] - shortest) * 0.3;
      if (score < bestScore) [best, bestScore] = [c, score];
    });
    return best;
  }

  private route(from: Pt, to: Pt, rng?: Rng): Pt[] {
    const za = this.zoneAt(from);
    const zb = this.zoneAt(to);
    const coarse: Pt[] = [];
    if (za !== zb) {
      const routes = this.zoneRoutes(za, zb);
      const route = rng ? pick(routes, rng) : routes[0];
      coarse.push(this.waypoint(za, rng));
      for (let i = 0; i < route.length - 1; i++) {
        const g = this.gates.find((x) =>
          (x.a === route[i] && x.b === route[i + 1]) || (x.b === route[i] && x.a === route[i + 1]))!;
        coarse.push(g.p, this.waypoint(route[i + 1], rng));
      }
    } else if (rng && za !== "farm" && rng() < 0.5) {
      coarse.push(this.waypoint(za, rng)); // a little stroll instead of a beeline
    }
    coarse.push(to);
    const pts: Pt[] = [];
    let prev = from;
    for (const p of coarse) {
      const mid = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2 };
      if (this.zoneAt(mid) === "farm") pts.push(...this.farmRoute(prev, p, rng));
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
