// Loads the rendered art (web/public/sprites, see art/STYLE_GUIDE.md) and exposes animations by name.
import { Assets, Rectangle, Texture } from "pixi.js";
import type { Spritesheet } from "pixi.js";
import type { ApprenticeKind } from "../../shared/types.ts";

const BASE = "/sprites";

export interface FloorSpot {
  name: string;
  zone: "farm" | "office" | "lounge" | "outdoor";
  pose: string;
  dir: Dir;
  note: string;
  grid: [number, number];
  px: [number, number];
}
export interface FloorProp {
  name: string; x: number; y: number; w: number; h: number; sortY: number;
  frame: { x: number; y: number; w: number; h: number };
}
export interface FloorData {
  base: { image: string; w: number; h: number };
  props: { image: string; w: number; h: number; items: FloorProp[] };
  grid: { origin: [number, number]; x: [number, number]; y: [number, number]; z: [number, number] };
  zones: Record<string, { label: string; state: string; grid: [number, number, number, number] }>;
  spots: FloorSpot[];
}
export type Dir = "sw" | "se" | "ne" | "nw";

export interface Anim {
  textures: Texture[];
  anchor: { x: number; y: number };
}

/** sheet name -> loaded spritesheet */
const sheets = new Map<string, Spritesheet>();

const SHEETS = [
  "farmer_lv1", "farmer_lv2", "farmer_lv2_tools", "farmer_lv3", "farmer_lv3_drive",
  "apprentice_scout", "apprentice_scout_tint", "apprentice_surveyor", "apprentice_surveyor_tint",
  "apprentice_worker", "apprentice_worker_tint", "crew_flag", "truck", "prop_tractor",
  "icon_warning", "icon_crate", "icon_pin", "icon_star", "icon_pc", "icon_mail",
];

export interface LoadedArt {
  floor: FloorData;
  base: Texture;
  props: { prop: FloorProp; texture: Texture }[];
}

/**
 * Camera views of the floor (art/floor.config.json): the same room rendered from four sides
 * (turn 0..3, 90° apart, the walls in front left out) and from straight above.
 */
export interface View { turn: 0 | 1 | 2 | 3; top: boolean }
export const viewFile = (v: View) => (v.top ? "floor_a_top" : v.turn === 0 ? "floor_a" : `floor_a_r${v.turn}`);

const floors = new Map<string, Promise<LoadedArt>>();

/** floor image, props and grid of one view (loaded once, then cached) */
export function loadFloor(v: View): Promise<LoadedArt> {
  const name = viewFile(v);
  let p = floors.get(name);
  if (!p) {
    p = (async () => {
      const floor = (await (await fetch(`${BASE}/${name}.json`)).json()) as FloorData;
      const [base, atlas] = await Promise.all([
        Assets.load<Texture>(`${BASE}/${floor.base.image}`),
        Assets.load<Texture>(`${BASE}/${floor.props.image}`),
      ]);
      const props = floor.props.items.map((prop) => ({
        prop,
        texture: new Texture({ source: atlas.source, frame: new Rectangle(prop.frame.x, prop.frame.y, prop.frame.w, prop.frame.h) }),
      }));
      return { floor, base, props };
    })();
    p.catch(() => floors.delete(name));
    floors.set(name, p);
  }
  return p;
}

export async function loadArt(v: View = { turn: 0, top: false }): Promise<LoadedArt> {
  const loaded = await Promise.all(SHEETS.map((n) => Assets.load<Spritesheet>(`${BASE}/${n}.json`)));
  SHEETS.forEach((n, i) => sheets.set(n, loaded[i]));
  return loadFloor(v);
}

/**
 * Character sheets are drawn for the default camera. Turning the camera by 90° makes a farmer that
 * faces "sw" in the world look like the next direction on screen, so directions are shifted here.
 */
const DIRS: Dir[] = ["sw", "se", "ne", "nw"];
let viewTurn = 0;
export function setViewTurn(turn: number) {
  viewTurn = ((turn % 4) + 4) % 4;
}
export const screenDir = (d: Dir): Dir => DIRS[(DIRS.indexOf(d) - viewTurn + 4) % 4];

/** Animation `<sheet>_<anim>_<dir>` (or a static sheet's single frame). */
const animCache = new Map<string, Anim | null>();

export function anim(sheet: string, name: string | null, worldDir: Dir | null): Anim | null {
  const dir = worldDir && screenDir(worldDir);
  const key = [sheet, name, dir].filter(Boolean).join("_");
  if (animCache.has(key)) return animCache.get(key)!;
  const s = sheets.get(sheet);
  if (!s) return null;
  const textures = s.animations[key] ?? (s.textures[`${key}_0`] ? [s.textures[`${key}_0`]] : null);
  let result: Anim | null = null;
  if (textures?.length) {
    const first = s.animations[key]?.length ? s.data.animations?.[key]?.[0] ?? `${key}_0` : `${key}_0`;
    const a = (s.data.frames[first] as { anchor?: { x: number; y: number } })?.anchor ?? { x: 0.5, y: 0.9 };
    result = { textures, anchor: a };
  }
  animCache.set(key, result);
  return result;
}

export function icon(name: "warning" | "crate" | "pin" | "star" | "pc" | "mail"): Texture {
  return sheets.get(`icon_${name}`)!.textures[`icon_${name}_0`];
}

/** Which sheet holds a farmer action at a given level. */
export function farmerSheet(level: 1 | 2 | 3, action: string): string {
  if (action === "drive") return "farmer_lv3_drive";
  if (level === 2 && (action === "pickaxe" || action === "bench_rest")) return "farmer_lv2_tools";
  return `farmer_lv${level}`;
}

export function apprenticeSheet(kind: ApprenticeKind, tint = false): string {
  return `apprentice_${kind}${tint ? "_tint" : ""}`;
}
