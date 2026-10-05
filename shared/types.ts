// Shared between the Office Node server and the web client.

export type Zone = "farm" | "office" | "lounge" | "outdoor";

/** What the session is doing right now (drives the zone, see docs/SPEC.md 2.2). */
export type SessionState =
  | "idle" //       started, no prompt yet          -> outdoor
  | "thinking" //   prompt received, no tool yet    -> office
  | "working" //    running tools                   -> farm
  | "waiting" //    needs permission / user input   -> office (+ warning)
  | "done" //       turn finished, waiting for next -> outdoor
  | "resting" //    long idle / usage limit         -> lounge
  | "ended"; //     session closed                  -> walks into the elevator

export type ApprenticeKind = "scout" | "surveyor" | "worker";

export interface Apprentice {
  id: string;
  /** subagent id from SubagentStart (bound later when the apprentice was created from the Agent tool call) */
  agentId?: string;
  kind: ApprenticeKind;
  /** raw subagent type, e.g. "Explore" */
  agentType: string;
  startedAt: number;
  state: "working" | "delivering";
}

export interface SessionView {
  id: string;
  /** farm-themed Korean name, e.g. "보리" */
  name: string;
  /** romanised name for branch names, e.g. "bori" */
  roman: string;
  /** session colour (apprentice bandanas, name tag), 0xRRGGBB */
  color: number;
  project: string;
  cwd: string;
  state: SessionState;
  zone: Zone;
  level: 1 | 2 | 3;
  /** active (thinking + working) time in ms */
  activeMs: number;
  toolCalls: number;
  /** short label of the current / last tool, e.g. "Edit server.ts" */
  tool: string | null;
  /** text for the speech bubble (tool, notification message, ...) */
  bubble: string | null;
  apprentices: Apprentice[];
  startedAt: number;
  updatedAt: number;
  /** set when the level went up, the client plays the level-up effect once */
  levelUpAt: number | null;
}

export type ServerMessage =
  | { type: "snapshot"; sessions: SessionView[] }
  | { type: "session"; session: SessionView }
  | { type: "removed"; id: string };

export const ZONE_OF_STATE: Record<SessionState, Zone> = {
  idle: "outdoor",
  thinking: "office",
  working: "farm",
  waiting: "office",
  done: "outdoor",
  resting: "lounge",
  ended: "lounge",
};

/** Level thresholds (docs/SPEC.md 2.3). */
export const LEVEL_RULES = {
  lv2: { activeMs: 30 * 60_000, toolCalls: 100 },
  lv3: { activeMs: 2 * 60 * 60_000, toolCalls: 300 },
};

export function levelOf(activeMs: number, toolCalls: number): 1 | 2 | 3 {
  if (activeMs >= LEVEL_RULES.lv3.activeMs || toolCalls >= LEVEL_RULES.lv3.toolCalls) return 3;
  if (activeMs >= LEVEL_RULES.lv2.activeMs || toolCalls >= LEVEL_RULES.lv2.toolCalls) return 2;
  return 1;
}
