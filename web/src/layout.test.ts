import assert from "node:assert/strict";
import { test } from "node:test";
import { APPRENTICE_POINTS, ELEVATOR, pathBetween, SUPERVISE_POINTS } from "./layout.ts";
import type { Pt } from "./layout.ts";

// farm obstacles (see art/scripts/build_floor.py): beds 4.4 x 1.0 centred at x 3.0, fences with gaps
const BEDS = [7.1, 9.0, 10.9].map((cy) => ({ x0: 0.8, x1: 5.2, y0: cy - 0.5, y1: cy + 0.5 }));
const inBed = (p: Pt) => BEDS.some((b) => p.x > b.x0 + 0.02 && p.x < b.x1 - 0.02 && p.y > b.y0 + 0.02 && p.y < b.y1 - 0.02);

function crossesFence(a: Pt, b: Pt): string | null {
  // farm | lounge fence at y = 6.0 (x 0.1..5.9), gap x 2.5..3.5
  if ((a.y - 6) * (b.y - 6) < 0 && Math.max(a.x, b.x) < 6) {
    const x = a.x + ((6 - a.y) / (b.y - a.y)) * (b.x - a.x);
    if (x > 0.1 && x < 5.9 && !(x > 2.5 && x < 3.5)) return `y=6 at x=${x.toFixed(2)}`;
  }
  // farm | office fence at x = 5.95 (y 6.1..11.9), gap y 9.0..10.0
  if ((a.x - 5.95) * (b.x - 5.95) < 0) {
    const y = a.y + ((5.95 - a.x) / (b.x - a.x)) * (b.y - a.y);
    if (y > 6.1 && y < 11.9 && !(y > 9.0 && y < 10.0)) return `x=5.95 at y=${y.toFixed(2)}`;
  }
  return null;
}

function check(from: Pt, to: Pt) {
  let prev = from;
  for (const p of pathBetween(from, to)) {
    const steps = Math.ceil(Math.hypot(p.x - prev.x, p.y - prev.y) / 0.05);
    for (let i = 1; i < steps; i++) {
      const q = { x: prev.x + ((p.x - prev.x) * i) / steps, y: prev.y + ((p.y - prev.y) * i) / steps };
      assert.ok(!inBed(q), `walks through a bed at (${q.x.toFixed(2)}, ${q.y.toFixed(2)}) on ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);
    }
    const f = crossesFence(prev, p);
    assert.equal(f, null, `crosses the fence (${f}) on ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);
    prev = p;
  }
  assert.deepEqual(prev, to);
}

const farmPoints = [...APPRENTICE_POINTS, ...SUPERVISE_POINTS, { x: 0.9, y: 8.05 }, { x: 5.1, y: 9.95 }];
const elsewhere = [ELEVATOR, { x: 9.0, y: 9.0 }, { x: 8.6, y: 4.7 }, { x: 1.3, y: 0.9 }, { x: 10.3, y: 10.75 }];

test("farm routes stay on the aisles and use the fence gaps", () => {
  for (const a of [...farmPoints, ...elsewhere]) {
    for (const b of farmPoints) if (a !== b) check(a, b);
  }
  for (const a of farmPoints) for (const b of elsewhere) check(a, b);
});
