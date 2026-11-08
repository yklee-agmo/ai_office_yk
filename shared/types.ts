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

/**
 * 웹 오른쪽 창에서 도는 진짜 터미널 하나 (server/pty.ts).
 * kind "shell"  = 내 셸 그대로 (별명 claude1/claude2도 그대로 먹힙니다). id는 sh-로 시작.
 * kind "claude" = claude를 바로 띄운 터미널. id = Claude 세션 id라 오피스 농부와 1:1로 이어집니다.
 */
export interface TerminalView {
  id: string;
  kind: "shell" | "claude";
  cwd: string;
  floor: string;
  /** 이 터미널이 쓰는 Claude 계정 (AccountView.name) */
  account: string | null;
  cols: number;
  rows: number;
  /** 이 터미널에서 도는 claude 프로세스 (창이 사라지면 세션도 퇴근 처리됨) */
  pid: number;
  startedAt: number;
  /** null = 돌고 있음 */
  exitCode: number | null;
  /** 다른 터미널에서 돌던 세션을 --resume으로 이어받았는지 */
  resumed: boolean;
  /**
   * 이어받기로 열렸고 원본이 아직 돌고 있어서 대화를 복제(--fork-session)한 경우, 그 원본 세션 id.
   * 복제본은 새 세션 id로 돌아가므로 원본과 따로 움직입니다. 같은 id로 이어받았으면 null.
   */
  forkedFrom: string | null;
}

/** 층의 목표 (그 프로젝트 CLAUDE.md의 "목표 / 세부 목표 / 데이터 경로" 문단, server/tasks.ts) */
export interface SubGoal {
  text: string;
  done: boolean;
}
export interface DataPath {
  path: string;
  note: string;
}
export interface TasksDoc {
  /** 최종 목표 (여러 줄) */
  goal: string;
  subgoals: SubGoal[];
  data: DataPath[];
}
export interface TasksView extends TasksDoc {
  /** 읽고 쓰는 파일 */
  file: string;
  exists: boolean;
  /** 파일이 마지막으로 바뀐 시각 (손으로 고친 것을 알아채는 용도) */
  updatedAt: number | null;
  /** 목표 말고 다른 글이 더 있는지 */
  hasOther: boolean;
}

/** 프로젝트의 자주 쓰는 명령 (<프로젝트>/.claude/commands/, server/commands.ts) */
export type CommandKind = "md" | "sh";
export interface CommandItem {
  /** 파일 이름에서 확장자를 뺀 것 */
  name: string;
  /** md = Claude Code 슬래시 명령, sh = 셸 명령 */
  kind: CommandKind;
  file: string;
  /** 한 줄 설명 */
  description: string;
  /** 터미널에 넣을 글 ("/이름" 또는 셸 한 줄) */
  run: string;
  /** 고치기용 원문 */
  body: string;
  updatedAt: number;
}

/** 프로젝트 폴더 한 겹 (server/tree.ts, 웹 [폴더] 탭) */
export interface TreeEntry {
  name: string;
  dir: boolean;
  /** 파일 크기 (폴더는 0) */
  size: number;
  /** 폴더 안의 항목 수 */
  children: number;
  /** 프로젝트 기준 상대 경로 */
  rel: string;
}
export interface TreeView {
  root: string;
  rel: string;
  /** 이 겹의 실제 경로 */
  path: string;
  entries: TreeEntry[];
  /** 너무 많아서 자른 개수 */
  more: number;
}

/** 파일 열어 보기 (server/tree.ts readFileView) */
export interface FileView {
  rel: string;
  /** 실제 경로 */
  path: string;
  size: number;
  mtime: number;
  /** text = 글, image = 그림(주소로 따로 받음), binary·big = 열 수 없음 */
  kind: "text" | "image" | "binary" | "big";
  text: string | null;
  lines: number;
}

/** 그래프 탭 (server/graph.ts) */
export interface GraphSpan {
  state: SessionState;
  from: number;
  to: number;
}
export interface GraphLane {
  id: string;
  name: string;
  color: number;
  account: string | null;
  floor: string;
  project: string;
  spans: GraphSpan[];
  /** 일한 시간 (계획 + 작업) */
  activeMs: number;
  /** 사람 확인을 기다리느라 멈춰 있던 시간 */
  blockedMs: number;
  toolCalls: number;
}
export interface GraphBucket {
  at: number;
  tools: number;
  activeMs: number;
}
export interface GraphView {
  from: number;
  to: number;
  bucketMs: number;
  range: "today" | "week";
  /** 이 층만 본 것인지 */
  floor: string | null;
  lanes: GraphLane[];
  buckets: GraphBucket[];
  /** 오래 멈춰 있던 곳 (확인 대기) */
  stuck: { id: string; name: string; from: number; to: number }[];
  totals: {
    sessions: number;
    toolCalls: number;
    activeMs: number;
    /** 확인을 기다리느라 멈춰 있던 시간 */
    blockedMs: number;
    /** 이 기간에 만든 커밋 (프로젝트 폴더의 git 기록) */
    commits: number;
    /** 아직 올리지 않은 커밋 */
    unpushed: number;
  };
  /** 계정별로 일한 시간 (한도 나눠 쓰기) */
  accounts: { name: string; activeMs: number; toolCalls: number }[];
}

/** 파일 관계 그래프 (server/depgraph.ts, 웹 [그래프] 탭) */
export interface DepNode {
  rel: string;
  name: string;
  /** 들어 있는 폴더 (색을 나눌 때 씁니다) */
  dir: string;
  size: number;
  lines: number;
  /** 이 파일이 가져다 쓰는 수 */
  out: number;
  /** 이 파일을 가져다 쓰는 수 */
  in: number;
  /** 중요도 */
  score: number;
  external: number;
}
export interface DepEdge {
  from: string;
  to: string;
}
export interface DepGraph {
  root: string;
  nodes: DepNode[];
  edges: DepEdge[];
  /** 중요도에서 밀려 그리지 않은 파일 수 */
  more: number;
  /** 훑어본 코드 파일 수 */
  files: number;
  packages: { name: string; count: number }[];
}

export type ServerMessage =
  | { type: "snapshot"; sessions: SessionView[]; floors: FloorView[] }
  | { type: "floors"; floors: FloorView[] }
  | { type: "accounts"; mode: SwitchMode; accounts: AccountView[] }
  | { type: "terminals"; terminals: TerminalView[] }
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
