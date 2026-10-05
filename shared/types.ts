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
  /** floor (= project) key: normalized git remote, else the repo / folder path */
  floor: string;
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
  /** launched from the web UI (can receive messages / be stopped from the panel) */
  managed?: boolean;
  /** session git branch (web-launched sessions work on office/<MMDD>-<slug>-<name>) */
  branch?: string | null;
  /** commits not pushed yet */
  unpushed?: number;
  /** pull request of the session branch */
  pr?: PrView | null;
  /** worktree and local branch removed (the session can not continue) */
  cleaned?: boolean;
  /** shipping truck state of the last push */
  shipping?: "idle" | "shipping" | "shipped" | "stuck";
  /** last git / launch error shown in the panel */
  lastError?: string | null;
  /** Claude account the session runs on (AccountView.name), when known */
  account?: string | null;
  /** Claude Code transcript file (JSONL) of the session */
  transcript?: string | null;
  /** process id of the session's claude (terminal sessions): gone = the window was closed */
  pid?: number | null;
  /** Claude Code session title: the /rename title, else the automatic one (transcripts.ts sessionTitle) */
  title?: string | null;
  /** 수확물: files the session produced (images, videos ...), newest first (server/harvest.ts) */
  harvest?: HarvestFile[];
  /** what the user should do next (read the answer, commit, push, Notion), shown over the farmer */
  todos?: TodoItem[];
}

/** One "next thing to do" of a finished turn (server/checkout.ts todos) */
export interface TodoItem {
  key: "reply" | "commit" | "push" | "notion";
  /** one or two lines for the pop-up (answer preview, files, counts ...) */
  detail: string;
  /** label of the one-click button (POST /api/sessions/:id/todo { key }); null = the office can't do it */
  action: string | null;
  /** terminal sessions: a request to paste into claude instead (copy button) */
  ask?: string;
}

/** Long-term memory: one summary of a stretch of a session (docs/SPEC.md 4.4). */
export interface MemorySummary {
  id: string;
  sessionId: string;
  floor: string;
  project: string;
  /** farmer name of the session */
  name: string;
  from: number;
  to: number;
  title: string;
  decisions: string[];
  progress: string[];
  todo: string[];
  notes: string[];
  createdAt: number;
}

export interface SearchHit {
  sessionId: string;
  floor: string;
  name: string;
  role: string;
  ts: number;
  snippet: string;
  kind: "message" | "summary";
}

/** A Claude Code account = one config dir (CLAUDE_CONFIG_DIR). "default" is ~/.claude. */
export interface AccountView {
  /** folder name (default / ~/.ai-office/accounts/<name>): the id sessions and the API use */
  name: string;
  /** display name set in the web UI (null = show name) */
  label: string | null;
  configDir: string;
  isDefault: boolean;
  /** credentials file present */
  loggedIn: boolean;
  /** "max", "pro", ... from the credentials (null when unknown) */
  subscription: string | null;
  /** e.g. "default_claude_max_5x" */
  tier: string | null;
  email: string | null;
  /** usage limit hit: unusable until this time (ms epoch) */
  limitedUntil: number | null;
  /** live sessions currently on this account */
  sessions: number;
}

export type SwitchMode = "auto" | "manual";

/** One floor of the office = one project. */
export interface FloorView {
  key: string;
  /** display name (repo / folder name) */
  name: string;
  /** a local path of the project (where new web sessions start) */
  cwd: string;
  /** 1-based floor number, in the order projects were first seen */
  number: number;
}

export type ServerMessage =
  | { type: "snapshot"; sessions: SessionView[]; floors: FloorView[] }
  | { type: "floors"; floors: FloorView[] }
  | { type: "accounts"; mode: SwitchMode; accounts: AccountView[] }
  | { type: "session"; session: SessionView }
  | { type: "removed"; id: string }
  | { type: "notion"; notion: NotionView }
  | { type: "notify"; notify: NotifyView }
  | { type: "alert"; alert: AlertView };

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

/** Notion records (docs/SPEC.md 4.7) */
export type NotionMode = "confirm" | "auto" | "off";
export interface NotionProject {
  no: number;
  name: string;
  short: string;
  pageId: string;
  location: string;
  match: string[];
}
export interface NotionEntry {
  id: string;
  floor: string;
  projectNo: number;
  short: string;
  date: string; // YYYY-MM-DD (daily log page title)
  time: string; // HH:MM
  title: string;
  markdown: string;
  status: "pending" | "sending" | "sent" | "fallback" | "skipped";
  error?: string;
  createdAt: number;
  /** session the summary came from (older entries may lack it) */
  sessionId?: string;
}
export interface NotionView {
  /** ~/.ai-office/notion.json exists and is filled in */
  configured: boolean;
  configFile: string;
  mode: NotionMode;
  /** null = not checked yet */
  connected: boolean | null;
  checkedAt: number | null;
  error?: string;
  projects: { no: number; short: string; name: string }[];
  /** floor key -> project number (null = not a Notion project) */
  mapping: Record<string, number | null>;
  queue: NotionEntry[];
}

/** E-mail / browser alerts (docs/SPEC.md 4.8) */
export type AlertKind = "limit" | "no-account" | "push" | "secret" | "permission" | "auth" | "test";
export interface AlertView {
  id: string;
  kind: AlertKind;
  key: string;
  title: string;
  lines: string[];
  floor: string | null;
  sessionId: string | null;
  ts: number;
  mail: "pending" | "sent" | "failed";
  via?: "gmail" | "smtp";
  error?: string;
}
export interface NotifyView {
  to: string;
  /** SMTP fallback configured in ~/.ai-office/secrets.json */
  smtp: boolean;
  lastResult: { ok: boolean; via?: string; error?: string; at: number } | null;
  recent: AlertView[];
}

export interface PrView {
  number: number;
  url: string;
  title: string;
  base: string;
  state: "open" | "merged" | "closed";
  /** null = GitHub has not computed it yet */
  mergeable: boolean | null;
  draft: boolean;
}

/** "퇴근하기" checklist of a session (server/checkout.ts) */
export interface CheckoutItem {
  key: "commit" | "push" | "notion";
  ok: boolean;
  /** does not apply (not a git repo, floor without a Notion project ...) */
  na?: boolean;
  detail: string;
  /** the office can fix it (POST /checkout with fix=true) */
  fixable: boolean;
}
export interface CheckoutResult {
  items: CheckoutItem[];
  /** the session was clocked out (ended in the office) */
  clockedOut: boolean;
  /** what fix=true did */
  fixed?: string[];
  /** e.g. the terminal window has to be closed by the user */
  note?: string;
}

/** commit / push from the panel (server/sessiongit.ts) */
export interface ChangedFile {
  path: string;
  /** "수정" | "새 파일" | "삭제" | "이름 바꿈" | "충돌" */
  kind: string;
  /** already staged by the user */
  staged: boolean;
}
export type HarvestKind = "image" | "video" | "audio" | "model" | "doc";
/** a file a session made (shown in the crate by the farmer) */
export interface HarvestFile {
  /** absolute path on the office PC */
  path: string;
  name: string;
  /** relative to the session's folder (absolute when outside it) */
  rel: string;
  kind: HarvestKind;
  size: number;
  mtime: number;
}

/** "모두 저장": commit + push of every live session's folder, one row per folder (server/sessiongit.ts saveAll) */
export interface SaveAllRow {
  cwd: string;
  project: string;
  /** farmers working in this folder */
  names: string[];
  /** changed files (conflicts excluded) that are / would be committed */
  files: number;
  /** commits not pushed yet (before the run: including the one about to be made) */
  unpushed: number;
  /** set after a run */
  sha?: string;
  pushed?: boolean;
  /** why the folder was left alone (busy, no branch ...) */
  skipped?: string;
  /** anything the user should know: conflicts, blocked secrets, push refused ... */
  issues: string[];
}
export interface SaveAllResult { dryRun: boolean; rows: SaveAllRow[] }

export interface ChangesView {
  branch: string | null;
  files: ChangedFile[];
  unpushed: number;
  /** message to start from: session title + the latest summary's progress */
  message: string;
  /** web session with its own branch */
  managed: boolean;
}
