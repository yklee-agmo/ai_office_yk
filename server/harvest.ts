// 수확물: files a session produced in a turn (images, videos, audio, 3D, documents). Found two ways: a
// Write/Edit of such a file, and - for files made by scripts (render, plot, export) - a scan of the working
// folder at the end of the turn for media files changed since the prompt. Shown as a crate by the farmer.
import fs from "node:fs";
import path from "node:path";
import type { HarvestFile, HarvestKind } from "../shared/types.ts";

const KIND: Record<string, HarvestKind> = {};
for (const [kind, exts] of Object.entries({
  image: "png jpg jpeg gif webp bmp svg tif tiff heic avif ico",
  video: "mp4 mov webm avi mkv m4v",
  audio: "mp3 wav ogg flac m4a aac",
  model: "glb gltf fbx obj stl blend usdz ply",
  doc: "pdf pptx docx xlsx hwp hwpx csv",
}) as [HarvestKind, string][]) for (const e of exts.split(" ")) KIND[`.${e}`] = kind;

export const MEDIA_MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".bmp": "image/bmp", ".svg": "image/svg+xml", ".avif": "image/avif", ".ico": "image/x-icon",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".flac": "audio/flac", ".m4a": "audio/mp4",
  ".pdf": "application/pdf", ".csv": "text/csv; charset=utf-8", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
};

/** folders never worth scanning (dependencies, caches, VCS, the office's own files) */
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".cache", ".office", ".claude", ".next",
  ".idea", ".vscode", "site-packages", ".mypy_cache", ".pytest_cache", "wandb"]);
const MAX_DEPTH = 6;
const MAX_ENTRIES = 20_000;
/** newest files kept per session */
const KEEP = 60;
/** a file written just before the prompt arrived still counts (clock skew of the hook) */
const SLACK_MS = 2_000;

export function harvestKind(file: string): HarvestKind | null {
  return KIND[path.extname(file).toLowerCase()] ?? null;
}

function entry(file: string, root: string): HarvestFile | null {
  const kind = harvestKind(file);
  if (!kind) return null;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const rel = path.relative(root, file);
    return { path: file, name: path.basename(file), rel: (rel.startsWith("..") || path.isAbsolute(rel) ? file : rel).replace(/\\/g, "/"), kind, size: st.size, mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

/** media files under `root` modified at or after `since` (bounded walk) */
export async function scanMedia(root: string, since: number): Promise<HarvestFile[]> {
  const out: HarvestFile[] = [];
  let seen = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || seen > MAX_ENTRIES) return;
    let list: fs.Dirent[];
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of list) {
      if (++seen > MAX_ENTRIES) return;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!SKIP.has(d.name)) await walk(full, depth + 1);
      } else if (d.isFile() && harvestKind(d.name)) {
        const e = entry(full, root);
        if (e && e.mtime >= since - SLACK_MS) out.push(e);
      }
    }
  };
  await walk(root, 0);
  return out;
}

export class Harvest {
  /** when the current turn of each session started */
  private since = new Map<string, number>();

  turnStarted(id: string, now: number) {
    this.since.set(id, now);
  }

  /** Merge new files into a session's list (newest first, one row per path). Null when nothing changed. */
  merge(list: HarvestFile[] | undefined, add: HarvestFile[]): HarvestFile[] | null {
    const cur = list ?? [];
    const byPath = new Map(cur.map((f) => [f.path, f]));
    let changed = false;
    for (const f of add) {
      const old = byPath.get(f.path);
      if (old && old.mtime === f.mtime && old.size === f.size) continue;
      byPath.set(f.path, f);
      changed = true;
    }
    if (!changed) return null;
    return [...byPath.values()].sort((a, b) => b.mtime - a.mtime).slice(0, KEEP);
  }

  /** a tool wrote this file */
  fromTool(file: string, root: string): HarvestFile[] {
    const e = harvestKind(file) ? entry(file, root) : null;
    return e ? [e] : [];
  }

  /** end of a turn: what scripts made in the working folder since the prompt */
  async endOfTurn(id: string, root: string): Promise<HarvestFile[]> {
    const since = this.since.get(id);
    if (since === undefined || !root || !fs.existsSync(root)) return [];
    return scanMedia(root, since);
  }
}
