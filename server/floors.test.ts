import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EMPTY_FLOOR_MS, Floors, isThrowawayPath, pathKey } from "./floors.ts";
import { Store } from "./store.ts";

const keep = { live: new Set<string>(), lastSeen: () => Date.now(), hasTraces: () => true };
const use = (over: Partial<Parameters<Floors["cleanup"]>[0]>) => ({ ...keep, ...over });

/** a real folder on this PC, outside the temp dir, so it may become a floor */
function workspace(name: string): string {
  const dir = path.join(os.tmpdir(), `ai-office-floors-${process.pid}`, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("isThrowawayPath: temp folders, the home folder itself and a drive root are not floors", () => {
  for (const p of ["/tmp", "/tmp/", "/var/tmp", os.tmpdir(), os.homedir(), "/", "C:\\", ""]) {
    assert.equal(isThrowawayPath(p), true, p);
  }
  // a folder *inside* a temp dir is real work (tests, worktrees): it keeps its floor until it is deleted
  for (const p of [path.join(os.tmpdir(), "proj"), path.join(os.homedir(), "proj"), "C:\\Users\\Lee\\proj"]) {
    assert.equal(isThrowawayPath(p), false, p);
  }
});

test("a session in the bare temp folder gets no floor", async () => {
  const floors = new Floors(new Store(":memory:"));
  const { floor } = await floors.resolve(os.tmpdir());
  assert.equal(floor.number, 0); // homeless: shown, but never registered
  assert.deepEqual(floors.list(), []);
});

test("a session in a real project folder registers a floor", async () => {
  const dir = workspace("proj-a");
  const floors = new Floors(new Store(":memory:"));
  const { floor } = await floors.resolve(dir);
  assert.equal(floor.number, 1);
  assert.equal(floor.name, "proj-a");
  assert.equal(floors.list().length, 1);
});

test("cleanup keeps busy floors and floors with traces, sweeps the rest and renumbers", () => {
  const now = 1_000 * EMPTY_FLOOR_MS;
  const store = new Store(":memory:");
  const dirs = ["busy", "remembered", "recent", "forgotten"].map(workspace);
  const floors = new Floors(store);
  for (const [i, cwd] of dirs.entries()) store.saveFloor({ key: pathKey(cwd), name: path.basename(cwd), cwd, number: i + 1 });
  store.saveFloor({ key: "/tmp", name: "tmp", cwd: os.tmpdir(), number: 5 });
  store.saveFloor({ key: "/gone", name: "gone", cwd: path.join(os.tmpdir(), "no-such-folder-here"), number: 6 });
  const fresh = new Floors(store);
  assert.equal(fresh.list().length, 6);

  const removed = fresh.cleanup(use({
    live: new Set([pathKey(dirs[0])]),
    hasTraces: (k) => k === pathKey(dirs[1]),
    lastSeen: (k) => (k === pathKey(dirs[2]) ? now - 60_000 : 0),
  }), now);

  assert.deepEqual(removed.map((f) => f.name).sort(), ["forgotten", "gone", "tmp"]);
  assert.deepEqual(fresh.list().map((f) => [f.name, f.number]), [["busy", 1], ["remembered", 2], ["recent", 3]]);
  assert.deepEqual(new Floors(store).list().map((f) => f.name), ["busy", "remembered", "recent"]); // and it stuck
  void floors;
});

test("cleanup tells watchers only when something was removed", () => {
  const store = new Store(":memory:");
  const dir = workspace("quiet");
  store.saveFloor({ key: pathKey(dir), name: "quiet", cwd: dir, number: 1 });
  const floors = new Floors(store);
  let calls = 0;
  floors.onChange(() => calls++);
  assert.deepEqual(floors.cleanup(use({})), []);
  assert.equal(calls, 0);
  assert.equal(floors.cleanup(use({ hasTraces: () => false, lastSeen: () => 0 })).length, 1);
  assert.equal(calls, 1);
});

test("a swept floor can come back when someone works there again", async () => {
  const store = new Store(":memory:");
  const dir = workspace("returning");
  const floors = new Floors(store);
  await floors.resolve(dir);
  floors.cleanup(use({ hasTraces: () => false, lastSeen: () => 0 }));
  assert.deepEqual(floors.list(), []);
  const { floor } = await floors.resolve(dir);
  assert.equal(floor.number, 1);
});

test("store: floorActivity and floorsWithSummaries feed the sweep", () => {
  const store = new Store(":memory:");
  store.saveSession({ id: "a", floor: "f1", updatedAt: 10 } as never);
  store.saveSession({ id: "b", floor: "f1", updatedAt: 30 } as never);
  store.saveSession({ id: "c", floor: "f2", updatedAt: 20 } as never);
  store.saveSummary({ id: "s1", sessionId: "a", floor: "f1", createdAt: 1 } as never);
  assert.equal(store.floorActivity().get("f1"), 30);
  assert.equal(store.floorActivity().get("f2"), 20);
  assert.deepEqual([...store.floorsWithSummaries()], ["f1"]);
  store.saveFloor({ key: "f1", name: "f1", cwd: "/x", number: 1 });
  store.deleteFloor("f1");
  assert.deepEqual(store.loadFloors(), []);
});

process.on("exit", () => fs.rmSync(path.join(os.tmpdir(), `ai-office-floors-${process.pid}`), { recursive: true, force: true }));
