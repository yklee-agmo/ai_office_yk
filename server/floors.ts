// Floors = projects. A session's cwd is resolved to a project key (git remote, else folder path);
// every new key becomes the next floor of the office.
import fs from "node:fs";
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

/** C:\Users\Lee\proj\ -> c:/Users/Lee/proj */
export function pathKey(p: string): string {
  let s = p.replaceAll("\\", "/").replace(/\/+$/, "");
  if (/^[A-Za-z]:/.test(s)) s = s[0].toLowerCase() + s.slice(1);
  return s;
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
