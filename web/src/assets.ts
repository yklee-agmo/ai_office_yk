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

export async function loadArt(): Promise<LoadedArt> {
  const floor = (await (await fetch(`${BASE}/floor_a.json`)).json()) as FloorData;
  const [base, atlas] = await Promise.all([
    Assets.load<Texture>(`${BASE}/${floor.base.image}`),
    Assets.load<Texture>(`${BASE}/${floor.props.image}`),
  ]);
  const loaded = await Promise.all(SHEETS.map((n) => Assets.load<Spritesheet>(`${BASE}/${n}.json`)));
  SHEETS.forEach((n, i) => sheets.set(n, loaded[i]));
  const props = floor.props.items.map((prop) => ({
    prop,
    texture: new Texture({ source: atlas.source, frame: new Rectangle(prop.frame.x, prop.frame.y, prop.frame.w, prop.frame.h) }),
  }));
  return { floor, base, props };
}

/** Animation `<sheet>_<anim>_<dir>` (or a static sheet's single frame). */
const animCache = new Map<string, Anim | null>();

export function anim(sheet: string, name: string | null, dir: Dir | null): Anim | null {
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
