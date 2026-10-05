// Session state machine: Claude Code hook events -> SessionView (state, zone, level, apprentices).
import path from "node:path";
import { pathKey } from "./floors.ts";
import { levelOf, ZONE_OF_STATE } from "../shared/types.ts";
import type { Apprentice, ApprenticeKind, SessionState, SessionView } from "../shared/types.ts";

/** Hook payload as Claude Code sends it on stdin (only the fields we use). */
export interface HookPayload {
  hook_event_name: string;
  session_id: string;
  cwd?: string;
  transcript_path?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  prompt?: string;
  message?: string;
  notification_type?: string;
  agent_id?: string;
  agent_type?: string;
  source?: string;
  reason?: string;
  error_type?: string;
}

const NAMES: [string, string][] = [
  ["보리", "bori"], ["콩이", "kongi"], ["감자", "gamja"], ["고구마", "goguma"], ["옥수수", "oksusu"],
  ["당근", "danggeun"], ["호박", "hobak"], ["상추", "sangchu"], ["배추", "baechu"], ["토마토", "tomato"],
  ["마늘", "maneul"], ["양파", "yangpa"], ["완두", "wandu"], ["참깨", "chamkkae"], ["수수", "susu"],
  ["밀", "mil"], ["쌀", "ssal"], ["팥", "pat"], ["딸기", "ttalgi"], ["참외", "chamoe"],
];
export const SESSION_COLORS = [0xf28c8c, 0x8ec9e8, 0xc9b6e4, 0x9ed9c3, 0xf2d98d, 0xf4a261, 0x8fb3e8, 0xf3c6a5];

const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);
const IDLE_TO_LOUNGE_MS = 20 * 60_000;
/** after a server restart, "active" sessions without events for this long are treated as finished */
const STALE_AFTER_RESTART_MS = 10 * 60_000;
/** while running: a long tool call (build, training) can be silent, so wait much longer */
const STALE_WHILE_RUNNING_MS = 2 * 60 * 60_000;
const LATE_EVENT_MS = 2_000;
const ACTIVE = new Set<SessionState>(["thinking", "working", "waiting"]);
const ENDED_LINGER_MS = 8_000;
const DELIVER_MS = 4_000;
const SUBAGENT_TOOL_WEIGHT = 0.5;

export function apprenticeKind(agentType: string | undefined): ApprenticeKind {
  const t = (agentType ?? "").toLowerCase();
  if (t.includes("explore") || t.includes("search") || t.includes("research")) return "scout";
  if (t.includes("plan") || t.includes("architect") || t.includes("design")) return "surveyor";
  return "worker";
}

/** "Edit server.ts", "Bash npm test", "Read SPEC.md" ... (kept short for the speech bubble). */
/** a Bash call that commits or pushes: the farmer takes it to the outdoor area (where the truck is) */
export function gitOpOf(tool: string, input: Record<string, unknown> | undefined): "commit" | "push" | null {
  if (tool !== "Bash") return null;
  const cmd = String(input?.command ?? "");
  if (/\bgit\b[^|;&]*\bpush\b/.test(cmd)) return "push";
  if (/\bgit\b[^|;&]*\bcommit\b/.test(cmd)) return "commit";
  return null;
}

export function toolLabel(tool: string, input: Record<string, unknown> | undefined): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  const file = s(input?.file_path) || s(input?.notebook_path) || s(input?.path);
  if (file) return `${tool} ${path.basename(file)}`;
  if (tool === "Bash") return `Bash ${s(input?.command).split("\n")[0]}`.slice(0, 40);
  if (tool === "Grep" || tool === "Glob") return `${tool} ${s(input?.pattern)}`.slice(0, 40);
  if (tool === "WebFetch" || tool === "WebSearch") return `${tool} ${s(input?.url) || s(input?.query)}`.slice(0, 40);
  if (SUBAGENT_TOOLS.has(tool)) return `견습생: ${s(input?.description) || s(input?.subagent_type)}`.slice(0, 40);
  if (tool.startsWith("mcp__")) {
    // mcp__plugin_playwright_playwright__browser_take_screenshot -> "playwright browser_take_screenshot"
    const [, server = "", name = ""] = tool.split("__");
    return `${server.split("_").pop()} ${name}`.slice(0, 40);
  }
  return tool.slice(0, 40);
}

/**
 * Whether an event of a session we don't have yet brings its farmer into the office. A fresh terminal
 * (or the `claude --resume` picker, which starts a throwaway session first) only gets one once it is
 * used: a history pick (SessionStart source "resume") or the first prompt.
 */
function createsFarmer(p: HookPayload): boolean {
  switch (p.hook_event_name) {
    case "SessionStart": return p.source === "resume";
    case "SessionEnd": return false;
    case "Notification": return p.notification_type !== "idle_prompt";
    default: return true;
  }
}

export class Sessions {
  private map = new Map<string, SessionView>();
  /** when the current active (thinking/working/waiting) stretch started */
  private activeSince = new Map<string, number>();
  private listeners: ((s: SessionView | { removed: string }) => void)[] = [];

  /** earlier record of a session that is no longer in memory (ended / older than the restore window) */
  private loader: (id: string) => SessionView | undefined;

  constructor(initial: SessionView[] = [], loader: (id: string) => SessionView | undefined = () => undefined) {
    this.loader = loader;
    const now = Date.now();
    for (const s of initial) {
      this.map.set(s.id, s);
      // still active when the server stopped: count from now on (the gap is settled by normalizeStale)
      if (ACTIVE.has(s.state)) this.activeSince.set(s.id, now);
    }
  }

  /**
   * Sessions that look active but have been silent for `quietMs` (PC rebooted, terminal closed while the
   * server was down, a missed Stop) go back to "done". Active time is counted only up to their last event.
   */
  normalizeStale(now = Date.now(), quietMs = STALE_AFTER_RESTART_MS): number {
    let n = 0;
    for (const s of this.map.values()) {
      if (!ACTIVE.has(s.state) || now - s.updatedAt < quietMs) continue;
      const since = this.activeSince.get(s.id);
      if (since !== undefined && since < s.updatedAt) s.activeMs += s.updatedAt - since;
      this.activeSince.delete(s.id);
      s.state = "done";
      s.zone = ZONE_OF_STATE.done;
      s.bubble = `${Math.round(quietMs / 60_000)}분 넘게 소식이 없어 대기로 바꿨어요`;
      s.apprentices = [];
      this.emit(s);
      n++;
    }
    return n;
  }

  onChange(fn: (s: SessionView | { removed: string }) => void) {
    this.listeners.push(fn);
  }

  list(): SessionView[] {
    return [...this.map.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  private emit(s: SessionView) {
    for (const fn of this.listeners) fn(s);
  }

  private remove(id: string) {
    if (!this.map.delete(id)) return;
    this.activeSince.delete(id);
    for (const fn of this.listeners) fn({ removed: id });
  }

  private create(p: HookPayload, now: number): SessionView {
    const old = this.loader(p.session_id);
    if (old) {
      // `claude --resume` of a session we have seen before: same farmer, same XP
      const live = [...this.map.values()];
      const s: SessionView = {
        ...old, state: "idle", zone: "outdoor", tool: null, bubble: null, apprentices: [], levelUpAt: null,
        updatedAt: now, cwd: p.cwd ?? old.cwd,
      };
      if (live.some((x) => x.name === old.name)) {
        const pick = NAMES.find(([n]) => !live.some((x) => x.name === n));
        if (pick) [s.name, s.roman] = pick;
      }
      if (live.some((x) => x.color === old.color)) s.color = SESSION_COLORS.find((c) => !live.some((x) => x.color === c)) ?? old.color;
      this.map.set(s.id, s);
      return s;
    }
    const used = new Set([...this.map.values()].map((s) => s.name));
    const pick = NAMES.find(([n]) => !used.has(n)) ?? NAMES[this.map.size % NAMES.length];
    const usedColors = new Set([...this.map.values()].map((s) => s.color));
    const color = SESSION_COLORS.find((c) => !usedColors.has(c)) ?? SESSION_COLORS[this.map.size % SESSION_COLORS.length];
    const cwd = p.cwd ?? "";
    const s: SessionView = {
      id: p.session_id, name: pick[0], roman: pick[1], color,
      project: cwd ? path.basename(cwd) : "unknown", cwd, floor: cwd ? pathKey(cwd) : "",
      state: "idle", zone: "outdoor", level: 1, activeMs: 0, toolCalls: 0,
      tool: null, bubble: null, apprentices: [], startedAt: now, updatedAt: now, levelUpAt: null,
    };
    this.map.set(s.id, s);
    return s;
  }

  private setState(s: SessionView, state: SessionState, now: number) {
    const active = (st: SessionState) => st === "thinking" || st === "working" || st === "waiting";
    if (active(s.state) && !active(state)) {
      const since = this.activeSince.get(s.id);
      if (since !== undefined) s.activeMs += now - since;
      this.activeSince.delete(s.id);
    } else if (!active(s.state) && active(state)) {
      this.activeSince.set(s.id, now);
    }
    s.state = state;
    s.zone = ZONE_OF_STATE[state];
  }

  private refreshLevel(s: SessionView, now: number) {
    const since = this.activeSince.get(s.id);
    const live = s.activeMs + (since !== undefined ? now - since : 0);
    const lv = levelOf(live, s.toolCalls);
    if (lv > s.level) s.levelUpAt = now;
    s.level = lv;
  }

  handle(p: HookPayload, now = Date.now()): SessionView | null {
    if (!p?.session_id || !p.hook_event_name) return null;
    let s = this.map.get(p.session_id);
    if (!s) {
      if (!createsFarmer(p)) return null;
      s = this.create(p, now);
    } else if (now < s.updatedAt - LATE_EVENT_MS) {
      // an older event delivered late (spool replay after newer live events): keep the newer state
      return s;
    }
    if (p.transcript_path && s.transcript !== p.transcript_path) s.transcript = p.transcript_path;
    if (p.cwd && !s.cwd) {
      s.cwd = p.cwd;
      s.project = path.basename(p.cwd);
      s.floor = pathKey(p.cwd);
    }
    const fromSubagent = Boolean(p.agent_id);

    switch (p.hook_event_name) {
      case "SessionStart":
        if (s.state === "ended") this.setState(s, "idle", now);
        s.bubble = null;
        break;
      case "UserPromptSubmit":
        this.setState(s, "thinking", now);
        s.bubble = p.prompt ? p.prompt.replace(/\s+/g, " ").slice(0, 24) : "계획 중…";
        s.tool = null;
        break;
      case "PreToolUse": {
        const tool = p.tool_name ?? "tool";
        if (fromSubagent) {
          s.toolCalls += SUBAGENT_TOOL_WEIGHT;
          break;
        }
        this.setState(s, "working", now);
        s.toolCalls += 1;
        s.tool = toolLabel(tool, p.tool_input);
        s.bubble = s.tool;
        // committing / pushing happens outdoors (the "done" area with the shipping truck)
        const op = gitOpOf(tool, p.tool_input);
        if (op) {
          s.zone = "outdoor";
          s.bubble = op === "push" ? "🚚 push 중" : "📦 커밋 중";
        }
        if (SUBAGENT_TOOLS.has(tool)) {
          const agentType = String(p.tool_input?.subagent_type ?? "general-purpose");
          s.apprentices.push({
            id: p.tool_use_id ?? `${now}-${s.apprentices.length}`,
            kind: apprenticeKind(agentType), agentType, startedAt: now, state: "working",
          });
        }
        break;
      }
      case "PostToolUse":
        if (!fromSubagent && SUBAGENT_TOOLS.has(p.tool_name ?? "")) this.deliver(s, { toolUseId: p.tool_use_id });
        break;
      case "SubagentStart": {
        // bind to the apprentice created by the Agent tool call, or create one (e.g. agents started another way)
        const agentType = p.agent_type ?? "general-purpose";
        const free = s.apprentices.find((x) => !x.agentId && x.state === "working" && x.agentType === agentType)
          ?? s.apprentices.find((x) => !x.agentId && x.state === "working");
        if (free) free.agentId = p.agent_id;
        else s.apprentices.push({ id: p.agent_id ?? `${now}`, agentId: p.agent_id, kind: apprenticeKind(agentType),
          agentType, startedAt: now, state: "working" });
        break;
      }
      case "SubagentStop":
        this.deliver(s, { agentId: p.agent_id });
        break;
      case "PermissionRequest":
        this.setState(s, "waiting", now);
        s.bubble = `승인 대기: ${p.tool_name ?? ""}`.trim();
        break;
      case "Notification":
        // idle_prompt just means "still waiting for the next prompt" -> stay outdoor
        if (p.notification_type === "idle_prompt" || p.notification_type?.startsWith("quota_")) break;
        this.setState(s, "waiting", now);
        s.bubble = (p.message ?? "확인이 필요해요").slice(0, 30);
        break;
      case "Stop":
        this.setState(s, "done", now);
        s.bubble = null;
        break;
      case "StopFailure":
        if (p.error_type === "rate_limit") {
          this.setState(s, "resting", now);
          s.bubble = "사용량 한도 도달";
        } else {
          this.setState(s, "done", now);
          s.bubble = `오류: ${p.error_type ?? "unknown"}`;
        }
        break;
      case "SessionEnd":
        if (s.state === "ended") break; // clocked out from the office already (end())
        if (s.managed) {
          // web-launched sessions run one `claude -p` per message: the process ending is just a finished turn
          if (s.state !== "resting") this.setState(s, "done", now);
          break;
        }
        this.markEnded(s, now, "세션 종료 · 퇴근해요");
        break;
      default:
        break;
    }
    s.updatedAt = now;
    this.refreshLevel(s, now);
    this.emit(s);
    return s;
  }

  /** "ended": the farmer walks into the elevator (saying why), then the session leaves the office (its record stays) */
  private markEnded(s: SessionView, now: number, reason: string | null = null) {
    this.setState(s, "ended", now);
    s.bubble = reason;
    s.tool = null;
    s.apprentices = [];
    setTimeout(() => this.remove(s.id), ENDED_LINGER_MS).unref?.();
  }

  /**
   * Clock a session out from the office ("퇴근하기"), like a SessionEnd hook. A later hook event of the
   * same session (`claude --resume`, or a terminal that kept running) brings it back as before.
   */
  end(id: string, now = Date.now(), reason = "퇴근해요"): SessionView | null {
    const s = this.map.get(id);
    if (!s) return null;
    if (s.state !== "ended") {
      this.markEnded(s, now, reason);
      s.updatedAt = now;
      this.emit(s);
    }
    return s;
  }

  get(id: string): SessionView | undefined {
    return this.map.get(id);
  }

  /** Create a session before its first hook arrives (web-launched sessions need their name for the branch). */
  ensure(id: string, cwd: string, now = Date.now()): SessionView {
    let s = this.map.get(id);
    if (!s) {
      s = this.create({ hook_event_name: "SessionStart", session_id: id, cwd }, now);
      this.emit(s);
    }
    return s;
  }

  /** Apply a change made outside the hook flow (floor resolved, git state, managed flag ...). */
  patch(id: string, change: Partial<SessionView>) {
    const s = this.map.get(id);
    if (!s) return;
    Object.assign(s, change);
    this.emit(s);
  }

  /** The matching (or oldest) working apprentice walks back with the harvest basket, then leaves. */
  private deliver(s: SessionView, match: { toolUseId?: string; agentId?: string }) {
    const working = s.apprentices.filter((x) => x.state === "working");
    const a: Apprentice | undefined =
      working.find((x) => (match.toolUseId && x.id === match.toolUseId) || (match.agentId && x.agentId === match.agentId))
      ?? working[0];
    if (!a) return;
    a.state = "delivering";
    setTimeout(() => {
      const cur = this.map.get(s.id);
      if (!cur) return;
      cur.apprentices = cur.apprentices.filter((x) => x !== a);
      cur.updatedAt = Date.now();
      this.emit(cur);
    }, DELIVER_MS).unref?.();
  }

  /** Periodic housekeeping: long idle -> lounge, refresh live levels. */
  tick(now = Date.now()) {
    // no event for a long time while "working" usually means the Stop was missed
    this.normalizeStale(now, STALE_WHILE_RUNNING_MS);
    for (const s of this.map.values()) {
      if ((s.state === "done" || s.state === "idle") && now - s.updatedAt > IDLE_TO_LOUNGE_MS) {
        this.setState(s, "resting", now);
        s.bubble = `${IDLE_TO_LOUNGE_MS / 60_000}분 동안 지시가 없어 휴식 중`;
        s.updatedAt = now;
        this.emit(s);
        continue;
      }
      const before = s.level;
      this.refreshLevel(s, now);
      if (s.level !== before) this.emit(s);
    }
  }
}
