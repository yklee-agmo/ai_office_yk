import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { FloorData } from "./assets.ts";
import { Layout } from "./layout.ts";
import type { Pt, RouteOpts } from "./layout.ts";

const floor = JSON.parse(fs.readFileSync(new URL("../public/sprites/floor_a.json", import.meta.url), "utf8")) as FloorData;
const layout = new Layout(floor);

// obstacles from art/scripts/build_floor.py
const BEDS = [9.3, 11.0, 12.7, 14.4].map((cy) => ({ x0: 1.2, x1: 6.4, y0: cy - 0.5, y1: cy + 0.5 }));
const inBed = (p: Pt) => BEDS.some((b) => p.x > b.x0 + 0.02 && p.x < b.x1 - 0.02 && p.y > b.y0 + 0.02 && p.y < b.y1 - 0.02);
/** barrier lines between zones: [axis, at, from, to, gapFrom, gapTo] */
const BARRIERS: ["x" | "y", number, number, number, number, number][] = [
  ["y", 8.0, 0.1, 7.9, 3.5, 4.5],      // farm | lounge fence
  ["x", 7.95, 8.1, 15.9, 11.4, 12.3],  // farm | office fence
  ["x", 8.0, 0.15, 7.85, 3.5, 4.5],    // lounge | outdoor hedge
  ["y", 8.0, 8.15, 15.85, 12.6, 13.6], // office | outdoor hedge
];

function crossing(a: Pt, b: Pt): string | null {
  for (const [axis, at, lo, hi, g0, g1] of BARRIERS) {
    const [ua, ub, va, vb] = axis === "y" ? [a.y, b.y, a.x, b.x] : [a.x, b.x, a.y, b.y];
    if ((ua - at) * (ub - at) >= 0) continue;
    const v = va + ((at - ua) / (ub - ua)) * (vb - va);
    if (v > lo && v < hi && !(v > g0 && v < g1)) return `${axis}=${at} at ${v.toFixed(2)}`;
  }
  return null;
}

/** small seeded generator so the random-route tests are repeatable */
function seeded(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

function check(from: Pt, to: Pt, opts?: RouteOpts) {
  let prev = from;
  for (const p of layout.pathBetween(from, to, opts)) {
    const steps = Math.ceil(Math.hypot(p.x - prev.x, p.y - prev.y) / 0.05);
    for (let i = 1; i < steps; i++) {
      const q = { x: prev.x + ((p.x - prev.x) * i) / steps, y: prev.y + ((p.y - prev.y) * i) / steps };
      assert.ok(!inBed(q), `walks through a bed at (${q.x.toFixed(2)}, ${q.y.toFixed(2)}) on ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);
    }
    const c = crossing(prev, p);
    assert.equal(c, null, `crosses a fence/hedge (${c}) on ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);
    prev = p;
  }
  assert.deepEqual(prev, to);
}

test("the floor exports the navigation data", () => {
  assert.equal(layout.supervisePoints.length, 4);
  assert.ok(layout.apprenticePoints.length >= 8);
  assert.ok(layout.slots.filter((s) => s.zone === "farm").length >= 9);
  assert.equal(layout.zoneAt({ x: 4, y: 12 }), "farm");
  assert.equal(layout.zoneAt({ x: 12, y: 4 }), "outdoor");
});

test("every walk on the floor stays on aisles and goes through the gaps", () => {
  const points = [
    ...layout.slots.map((s) => s.at), ...layout.slots.flatMap((s) => (s.laneEnd ? [s.laneEnd] : [])),
    ...layout.supervisePoints, ...layout.apprenticePoints, layout.elevator,
  ];
  for (const a of points) for (const b of points) if (a !== b) check(a, b);
});

const office = layout.slots.find((s) => s.zone === "office")!.at;
const outdoor = layout.slots.find((s) => s.zone === "outdoor")!.at;
const farm = layout.slots.find((s) => s.zone === "farm")!.at;

test("random routes also stay on aisles and go through the gaps", () => {
  const points = [...layout.slots.map((s) => s.at), ...layout.apprenticePoints, layout.elevator];
  const rng = seeded(7);
  const others = [[layout.elevator, office]];
  let i = 0;
  for (const a of points) for (const b of points) if (a !== b) check(a, b, i++ % 2 ? { rng } : { rng, others });
});

test("a farmer doesn't always walk the same route", () => {
  const rng = seeded(1);
  const routes = new Set<string>();
  for (let i = 0; i < 30; i++) routes.add(JSON.stringify(layout.pathBetween(layout.elevator, outdoor, { rng })));
  assert.ok(routes.size >= 5, `only ${routes.size} different routes`);
  // farm <-> outdoor is opposite on the ring: both ways around get used
  const via = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const zones = layout.pathBetween(farm, outdoor, { rng }).map((p) => layout.zoneAt(p));
    via.add(zones.includes("office") ? "office" : "lounge");
  }
  assert.deepEqual([...via].sort(), ["lounge", "office"]);
});

test("a walk keeps clear of someone walking the other way", () => {
  const sameTime = (a: Pt[], b: Pt[]) => {
    // everyone walks at one speed: compare positions step by step
    const at = (pts: Pt[], d: number) => {
      for (let i = 1; i < pts.length; i++) {
        const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        if (d <= len) return { x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * d) / len, y: pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * d) / len };
        d -= len;
      }
      return pts[pts.length - 1];
    };
    let bumps = 0;
    for (let d = 0; d < 30; d += 0.25) {
      const p = at(a, d), q = at(b, d);
      if (Math.hypot(p.x - q.x, p.y - q.y) < 0.9) bumps++;
    }
    return bumps;
  };
  let avoided = 0;
  let random = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const rng = seeded(seed);
    const other = [outdoor, ...layout.pathBetween(outdoor, farm, { rng })];
    avoided += sameTime([farm, ...layout.pathBetween(farm, outdoor, { rng, others: [other] })], other);
    random += sameTime([farm, ...layout.pathBetween(farm, outdoor, { rng })], other);
  }
  assert.ok(avoided < random, `avoiding: ${avoided} bumps, random: ${random}`);
});

test("seats know the depth of the sofa / chair / bench they are on, from every camera angle", () => {
  for (const view of ["floor_a", "floor_a_r1", "floor_a_r2", "floor_a_r3"]) {
    const f = JSON.parse(fs.readFileSync(new URL(`../public/sprites/${view}.json`, import.meta.url), "utf8")) as FloorData;
    const l = new Layout(f);
    const sort = (name: string) => f.props.items.find((p) => p.name === name)!.sortY;
    const seat = (id: string) => l.slots.find((s) => s.id === id)!;
    // both sofa seats sit on the one sofa: the far one too (it used to hide behind the backrest)
    for (const id of ["SPOT_lounge_sit_01", "SPOT_lounge_sit_02"]) assert.equal(seat(id).seatSortY, sort("Sofa01"), `${view} ${id}`);
    assert.equal(seat("SPOT_lounge_sit_03").seatSortY, sort("MassageChair01"), view);
    // standing spots are not seats
    assert.equal(seat("SPOT_lounge_stand_01").seatSortY, undefined, view);
  }
});
