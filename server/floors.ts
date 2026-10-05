// Floors = projects. A session's cwd is resolved to a project key (git remote, else folder path);
// every new key becomes the next floor of the office. Throwaway folders (a temp dir, the home
// folder itself) never become a floor, and floors that left nothing behind are swept away later.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FloorView } from "../shared/types.ts";
import type { Store } from "./store.ts";

export interface ResolvedProject {
  key: string;
  name: string;
  /** project root on this PC */
  root: string;
}
export type Resolver = (cwd: string) => Promise<ResolvedProject>;

/** what the office knows about a floor when deciding whether to keep it */
export interface FloorUse {
  /** floors with a farmer on them right now */
  live: Set<string>;
  /** last time a session of this floor was heard from (0 = never) */
  lastSeen: (key: string) => number;
  /** the floor left something behind worth keeping: summaries, a Notion mapping … */
  hasTraces: (key: string) => boolean;
}

/** an empty floor that left no record behind is swept after this long */
export const EMPTY_FLOOR_MS = 7 * 24 * 60 * 60_000;

/** C:\Users\Lee\proj\ -> c:/Users/Lee/proj */
export function pathKey(p: string): string {
  let s = p.replaceAll("\\", "/").replace(/\/+$/, "");
  if (/^[A-Za-z]:/.test(s)) s = s[0].toLowerCase() + s.slice(1);
  return s;
}

/**
 * A folder nobody meant to work in: the system temp folder, the home folder or a drive root
 * *themselves*. Folders inside them are real work (a scratch repo, a worktree) and do get a floor -
 * once they are deleted the sweep takes their floor with them.
 */
export function isThrowawayPath(p: string, home = os.homedir(), tmp = os.tmpdir()): boolean {
  const k = pathKey(p);
  if (!k || /^([a-z]:)?$/.test(k)) return true; // "" or "/" or "c:"
  return [pathKey(home), pathKey(tmp), "/tmp", "/var/tmp", "/private/tmp"].includes(k);
}

export const folderResolver: Resolver = async (cwd) => ({ key: pathKey(cwd), name: path.basename(cwd) || cwd, root: cwd });

export class Floors {
  private store: Store;
  private resolver: Resolver;
  private byKey = new Map<string, FloorView>();
  private cache = new Map<string, Promise<ResolvedProject>>();
  private listeners: ((floors: FloorView[]) => void)[] = [];

  constructor(store: Store, resolver: Resolver = folderResolver) {
    this.store = store;
    this.resolver = resolver;
    for (const f of store.loadFloors()) this.byKey.set(f.key, f);
  }

  onChange(fn: (floors: FloorView[]) => void) {
    this.listeners.push(fn);
  }

  list(): FloorView[] {
    return [...this.byKey.values()].sort((a, b) => a.number - b.number);
  }

  get(key: string): FloorView | undefined {
    return this.byKey.get(key);
  }

  /**
   * Sweep floors that are not worth a button any more (docs/SPEC.md 2.1): the folder is gone from this
   * PC, it is a temp folder, or nobody worked there for `keepMs` and it left nothing behind
   * (no summary, no Notion mapping). Floors with someone on them are always kept, and the ones that
   * stay are renumbered so the lift has no gaps. Returns the floors that were removed.
   */
  cleanup(use: FloorUse, now = Date.now(), keepMs = EMPTY_FLOOR_MS): FloorView[] {
    const removed: FloorView[] = [];
    for (const f of this.list()) {
      if (use.live.has(f.key)) continue;
      const gone = !fs.existsSync(f.cwd) || isThrowawayPath(f.cwd);
      if (!gone && (use.hasTraces(f.key) || now - use.lastSeen(f.key) <= keepMs)) continue;
      this.byKey.delete(f.key);
      this.cache.delete(pathKey(f.cwd));
      this.store.deleteFloor(f.key);
      removed.push(f);
    }
    if (!removed.length) return removed;
    let n = 0;
    for (const f of this.list()) {
      const next = ++n;
      if (f.number === next) continue;
      f.number = next;
      this.store.saveFloor(f);
    }
    const all = this.list();
    for (const fn of this.listeners) fn(all);
    return removed;
  }

  /** Project of a working directory; registers a new floor the first time a project is seen. */
  async resolve(cwd: string): Promise<{ floor: FloorView; project: ResolvedProject }> {
    const k = pathKey(cwd);
    let pending = this.cache.get(k);
    if (!pending) {
      pending = this.resolver(cwd).catch(() => folderResolver(cwd));
      this.cache.set(k, pending);
    }
    const project = await pending;
    let floor = this.byKey.get(project.key);
    if (!floor && isThrowawayPath(project.root)) {
      // a temp folder (a one-off `claude` in /tmp, a hook test): shown as homeless, never a floor
      return { floor: { key: project.key, name: project.name, cwd: project.root, number: 0 }, project };
    }
    if (!floor && !fs.existsSync(project.root)) {
      // a path that is not on this PC (demo events, another machine): not a floor here
      return { floor: { key: project.key, name: project.name, cwd: project.root, number: 0 }, project };
    }
    if (!floor) {
      floor = { key: project.key, name: project.name, cwd: project.root, number: this.byKey.size + 1 };
      this.byKey.set(floor.key, floor);
      this.store.saveFloor(floor);
      const all = this.list();
      for (const fn of this.listeners) fn(all);
    }
    return { floor, project };
  }
}
