import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionView } from "../shared/types.ts";
import { closedSessions, NO_PID_QUIET_MS, processAlive } from "./liveness.ts";

const s = (id: string, over: Partial<SessionView>): SessionView => ({ id, state: "idle", updatedAt: 0, ...over }) as SessionView;

test("a terminal session whose claude process is gone is closed; a running one stays", () => {
  const now = 10 * NO_PID_QUIET_MS;
  const alive = (pid: number) => pid === 1;
  const list = [
    s("running", { pid: 1, updatedAt: 0 }), // quiet for hours but its window is open
    s("closed", { pid: 2, updatedAt: now }), // just active, but the process is gone
    s("old-quiet", { updatedAt: now - NO_PID_QUIET_MS - 1 }), // from before the pid: quiet half hour
    s("old-recent", { updatedAt: now - 60_000 }),
    s("old-working", { state: "working", updatedAt: 0 }),
    s("web", { pid: 2 }), // the runner handles web sessions
    s("gone", { state: "ended", pid: 2 }),
  ];
  assert.deepEqual(closedSessions(list, (id) => id === "web", alive, now), ["closed", "old-quiet"]);
});

test("processAlive: this process is alive, a made-up pid is not", () => {
  assert.equal(processAlive(process.pid), true);
  assert.equal(processAlive(2 ** 30), false);
});
