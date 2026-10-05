// Closed windows send no SessionEnd. A terminal session whose claude process (CLAUDE_PID, sent by the
// hook) is gone has been closed; sessions from before the hook sent the pid count as closed after a quiet
// half hour. Web-launched sessions are left to the runner (their claude runs only during a turn).
import type { SessionView } from "../shared/types.ts";

export const NO_PID_QUIET_MS = 30 * 60_000;

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

/** ids of sessions to clock out */
export function closedSessions(
  list: SessionView[], isWeb: (id: string) => boolean, alive: (pid: number) => boolean = processAlive, now = Date.now(),
): string[] {
  return list.filter((s) => {
    if (s.state === "ended" || isWeb(s.id)) return false;
    if (s.pid) return !alive(s.pid);
    return now - s.updatedAt > NO_PID_QUIET_MS && s.state !== "working" && s.state !== "thinking";
  }).map((s) => s.id);
}
