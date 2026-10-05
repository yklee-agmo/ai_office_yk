// Elevator doors (lounge wall, x = 0): drawn over the floor picture so they can slide open when a
// farmer arrives or clocks out. Geometry follows art/scripts/build_floor.py (Elevator group), and the
// view's grid projection (x, y and height z) places it right in every camera view.
import { Graphics } from "pixi.js";
import type { FloorData } from "./assets.ts";
import type { Pt } from "./layout.ts";

const FACE_X = 0.15 + 0.02 + 0.04; // lounge wall face + elevator offset + half door depth
const HALF = 0.54; // one door leaf (y)
const HEIGHT = 1.12;
const OPEN_S = 0.45; // seconds to slide fully open / shut

/** where a farmer stands to step in / out (just inside the doorway) */
export const doorPoint = (elevator: Pt): Pt => ({ x: FACE_X + 0.08, y: elevator.y });
/** time until the doors are open enough to walk through */
export const OPEN_MS = OPEN_S * 1000;

export class ElevatorDoors {
  readonly g = new Graphics();
  private grid: FloorData["grid"];
  private cy: number;
  private t = 0; // 0 shut .. 1 open
  private holdUntil = 0;

  constructor(floor: FloorData, elevator: Pt, visible: boolean) {
    this.grid = floor.grid;
    this.cy = elevator.y;
    this.g.visible = visible;
    this.g.zIndex = this.px(FACE_X, this.cy, 0).y - 1;
    this.draw();
  }

  /** open now and stay open for at least `holdMs` */
  open(holdMs: number) {
    this.holdUntil = Math.max(this.holdUntil, performance.now() + holdMs);
  }

  update(dt: number) {
    const target = performance.now() < this.holdUntil ? 1 : 0;
    if (target === this.t) return;
    this.t = target > this.t ? Math.min(1, this.t + dt / OPEN_S) : Math.max(0, this.t - dt / OPEN_S);
    this.draw();
  }

  private px(x: number, y: number, z: number) {
    const g = this.grid;
    return {
      x: g.origin[0] + x * g.x[0] + y * g.y[0] + z * g.z[0],
      y: g.origin[1] + x * g.x[1] + y * g.y[1] + z * g.z[1],
    };
  }

  /** quad on the door plane between y0..y1 and z0..z1 */
  private quad(y0: number, y1: number, z0: number, z1: number) {
    const pts = [this.px(FACE_X, y0, z0), this.px(FACE_X, y1, z0), this.px(FACE_X, y1, z1), this.px(FACE_X, y0, z1)];
    return pts.flatMap((p) => [p.x, p.y]);
  }

  private draw() {
    const g = this.g.clear();
    if (this.t <= 0) return; // shut: the doors in the floor picture are already right
    const y0 = this.cy - HALF;
    const y1 = this.cy + HALF;
    // the cabin behind the doors, lit from inside
    g.poly(this.quad(y0, y1, 0, HEIGHT)).fill({ color: 0x4a4552 });
    g.poly(this.quad(y0 + 0.08, y1 - 0.08, 0, 0.12)).fill({ color: 0x8a8394 });
    g.poly(this.quad(y0 + 0.1, y1 - 0.1, HEIGHT - 0.1, HEIGHT - 0.04)).fill({ color: 0xfff3c4, alpha: 0.9 });
    // the two leaves slide apart into the frame
    const w = HALF * (1 - this.t);
    if (w > 0.005) {
      for (const [a, b] of [[y0, y0 + w], [y1 - w, y1]]) {
        g.poly(this.quad(a, b, 0, HEIGHT)).fill({ color: 0xf6f3ee }).stroke({ color: 0xc9c2b8, width: 1.5 });
      }
    }
  }
}
