// Office Node server: receives Claude Code hook events, keeps session state, streams it to the web UI.
//   POST /api/hook                 hook payload (from server/hook.mjs; browsers are rejected)
//   GET  /api/events               Server-Sent Events: snapshot + updates
//   GET  /api/sessions | /api/floors | /api/health
//   GET  /api/token                per-start token for write requests (same-origin pages only)
//   GET  /api/sessions/:id/events  recent hook events
//   GET  /api/sessions/:id/turns   questions and answers of the session (detail panel 최근 기록)
//   POST /api/sessions             start a claude session from the web { floor, prompt, mode }   (token)
//   POST /api/sessions/:id/message | /stop | /push                                             (token)
//   GET  /api/sessions/:id/checkout  clock-out checklist; POST { fix?, force? } fixes and clocks out (token)
//   POST /api/sessions/:id/todo    { key } button of a to-do over the farmer (token)
//   GET  /api/floors/:key/tasks    the floor's goals, read from its CLAUDE.md; POST writes them back (token)
//   GET  /api/floors/:key/commands its .claude/commands folder; POST writes or removes one          (token)
//   GET  /api/graph                past activity for the graph tab (?range=today|week&floor=key)
//   GET  /api/floors/:key/depgraph file relationships (imports) and importance for the graph tab
//   GET  /api/floors/:key/tree     one level of the project folder (?path=rel)
//   GET  /api/floors/:key/file     one file to look at (?path=rel, &raw=1 for images); POST saves it (token)
//   GET  /api/terminals            real terminals running in the web UI (server/pty.ts)
//   POST /api/terminals            open one ({ floor | cwd, shell?, account?, resume? })      (token)
//                                  shell(기본): 내 셸 그대로 / false: claude를 바로
//                                  resume: 세션이 아직 돌고 있으면 대화를 복제(--fork-session)해서 엽니다
//   POST /api/terminals/:id/kill   close it                                                   (token)
//   WS   /api/pty?id=&token=       its keyboard and screen
//   GET  /*                        built web UI (web/dist) when present
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import type { FloorView, HarvestFile, NotionMode, ServerMessage, SessionView, SwitchMode,
  TerminalView } from "../shared/types.ts";
import { Accounts } from "./accounts.ts";
import { Checkout } from "./checkout.ts";
import { Floors } from "./floors.ts";
import type { Resolver } from "./floors.ts";
import { gitInfo, headSha, projectKey, unpushedCount } from "./gitops.ts";
import { Runner } from "./runner.ts";
import { hookStatus, installHooks } from "./setup.ts";
import type { PermissionMode } from "./runner.ts";
import { Memory } from "./memory.ts";
import { Notion } from "./notion.ts";
import { Notifier } from "./notify.ts";
import { Terminals } from "./pty.ts";
import { commandsDir, deleteCommand, listCommands, writeCommand } from "./commands.ts";
import { buildDepGraph } from "./depgraph.ts";
import { bucketsOf, lanesOf, stuckOf } from "./graph.ts";
import type { CommandKind } from "../shared/types.ts";
import { readTasks, writeTasks } from "./tasks.ts";
import { imageMime, readFileView, readTree, resolveIn, writeFileView } from "./tree.ts";
import type { TasksDoc } from "./tasks.ts";
import { Uploads } from "./uploads.ts";
import { closedSessions, processAlive } from "./liveness.ts";
import { Guard } from "./security.ts";
import { SessionGit } from "./sessiongit.ts";
import { Harvest, MEDIA_MIME } from "./harvest.ts";
import { Sessions } from "./sessions.ts";
import type { HookPayload } from "./sessions.ts";
import { OFFICE_HOME, Store } from "./store.ts";
import { readTurns, SearchIndex, sessionTitle } from "./transcripts.ts";

export const PORT = Number(process.env.AI_OFFICE_PORT ?? 4848);
const HOST = process.env.AI_OFFICE_HOST ?? "127.0.0.1";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "web", "dist");
const MAX_BODY = 1_000_000;

const store = new Store();
const sessions = new Sessions(store.restore(), (id) => store.loadSession(id));
/** project = git repo (same remote on any PC = same floor), else the folder */
const gitResolver: Resolver = async (cwd) => {
  const info = await gitInfo(cwd);
  const root = info?.root ?? cwd;
  return { key: projectKey(info, cwd), name: path.basename(root) || root, root };
};
const floors = new Floors(store, gitResolver);
const guard = new Guard(PORT, OFFICE_HOME);
const accounts = new Accounts(store, OFFICE_HOME);
const runner = new Runner({ floors, sessions, store, accounts, home: OFFICE_HOME });
const index = new SearchIndex(store.raw);
const memory = new Memory({ store, accounts, floors, index, home: OFFICE_HOME });
memory.setSessionLookup((id) => sessions.get(id));
const notion = new Notion({ store, floors, oneshot: { accounts, home: OFFICE_HOME } });
memory.onSummary = (m) => notion.onSummary(m);
const checkout = new Checkout({ runner, sessions, store, memory, notion });
const sessionGit = new SessionGit({ sessions, runner, store });
const harvest = new Harvest();
/** 오른쪽 창의 진짜 터미널 (pty에서 도는 셸·claude) */
const terminals = new Terminals({ accounts });
/** 웹에서 올린 파일 (경로를 터미널에 넣어 주려고 받아 둡니다) */
const uploads = new Uploads(OFFICE_HOME);

/** 수확물: add files to the farmer's crate (only when something new turned up) */
function addHarvest(id: string, files: HarvestFile[]) {
  const s = sessions.get(id);
  if (!s || !files.length) return;
  const next = harvest.merge(s.harvest, files);
  if (next) sessions.patch(id, { harvest: next });
}
notion.onChange = (v) => {
  broadcast({ type: "notion", notion: v });
  for (const s of sessions.list()) todoSoon(s.id, 1_000); // a Notion entry queued / sent
};
floors.onChange(() => broadcast({ type: "notion", notion: notion.view() })); // mapping of a new floor
const notifier = new Notifier({ store, oneshot: { accounts, home: OFFICE_HOME } });
notifier.onAlert = (a) => broadcast({ type: "alert", alert: a });
notifier.onChange = (v) => broadcast({ type: "notify", notify: v });
runner.alert = (a) => notifier.raise(a);
runner.resolveAlert = (key) => notifier.resolve(key);
/** an account works again: its limit alert (and "no account") may be mailed next time */
function limitCleared(name: string) {
  accounts.clearLimit(name);
  notifier.resolve(`limit:${name}`);
  notifier.resolve("no-account");
  pushAccounts();
}
const clients = new Set<http.ServerResponse>();

/** add the new part of a session's transcript to the search index */
function indexTranscript(s: SessionView) {
  if (!s.transcript) return;
  try {
    index.indexSession(s.id, s.floor, s.name, s.transcript);
  } catch (e) {
    console.warn(`[ai-office] indexing failed for ${s.id}: ${e}`);
  }
}
/** a project that came with .office/history (new PC, fresh DB): load its summaries */
function importFloorHistory(key: string) {
  try {
    const n = memory.importHistory(key);
    const f = floors.get(key);
    if (n && f && !fs.existsSync(path.join(f.cwd, ".office", "memory.md"))) memory.writeMemory(key);
  } catch (e) {
    console.warn(`[ai-office] history import failed for ${key}: ${e}`);
  }
}
const knownFloors = new Set(floors.list().map((f) => f.key));
floors.onChange((all) => {
  for (const f of all) if (!knownFloors.has(f.key)) {
    knownFloors.add(f.key);
    importFloorHistory(f.key);
  }
});

function broadcast(msg: ServerMessage) {
  const data = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(data);
}

const terminalsMessage = (): ServerMessage => ({ type: "terminals", terminals: terminals.list() });
/**
 * 웹에서 연 터미널을 바로 오피스에 세웁니다.
 * 터미널의 claude가 보내는 SessionStart는 source "startup"이라 (첫 지시 전까지) 농부를 만들지 않는데,
 * 이 터미널은 사용자가 직접 연 것이므로 기다리지 않고 바로 보여 줍니다.
 */
function showTerminalFarmer(t: TerminalView) {
  const s = sessions.handle({ session_id: t.id, hook_event_name: "SessionStart", source: "resume", cwd: t.cwd });
  if (!s) return;
  // pid를 바로 달아 두면, 창이 사라졌을 때 liveness가 알아서 퇴근시킵니다 (서버를 껐다 켠 뒤에도)
  sessions.patch(s.id, { pid: t.pid, ...(t.account && s.account !== t.account ? { account: t.account } : {}) });
  void placeOnFloor(s.id, t.cwd);
}
terminals.onChange = () => {
  // 창이 끝났으면 그 세션도 퇴근 처리 (농부가 계속 서 있지 않게)
  for (const t of terminals.list()) {
    if (t.exitCode !== null && sessions.get(t.id)?.state !== "ended") sessions.end(t.id, Date.now(), "터미널 창을 닫았어요");
  }
  broadcast(terminalsMessage());
};

sessions.onChange((s) => {
  if ("removed" in s) {
    // keep the record (state "ended"): a later `claude --resume` continues with the same name and XP
    broadcast({ type: "removed", id: s.removed });
  } else {
    store.saveSession(s as SessionView);
    broadcast({ type: "session", session: s as SessionView });
  }
});
floors.onChange((list: FloorView[]) => broadcast({ type: "floors", floors: list }));
setInterval(() => sessions.tick(), 30_000).unref();

/**
 * Closed windows send no SessionEnd: a terminal session whose claude process is gone clocks out
 * (it walks into the elevator). Sessions from before the hook sent the pid: after 30 quiet minutes.
 * A later hook event of the same session brings it back.
 */
function sweepClosed(now = Date.now()) {
  for (const id of closedSessions(sessions.list(), (x) => !!runner.meta(x), processAlive, now)) sessions.end(id, now, "창이 닫혀서 퇴근해요");
}
setInterval(() => sweepClosed(), 30_000).unref();

/**
 * Floors nobody needs any more disappear (docs/SPEC.md 2.1): the folder is gone, it was a temp
 * folder, or a week passed with no farmer and nothing to remember. A floor with summaries or a
 * Notion mapping stays folded in "빈 층 N개" so its memory is still one click away.
 */
function sweepFloors(now = Date.now()) {
  const activity = store.floorActivity();
  const withSummaries = store.floorsWithSummaries();
  const removed = floors.cleanup({
    live: new Set(sessions.list().map((s) => s.floor)),
    lastSeen: (key) => activity.get(key) ?? 0,
    hasTraces: (key) => withSummaries.has(key) || store.getSetting(`notion-map:${key}`) !== null,
  }, now);
  for (const f of removed) {
    knownFloors.delete(f.key);
    console.log(`[ai-office] floor "${f.name}" (${f.cwd}) removed - nobody works there and it left nothing behind`);
  }
  return removed.length;
}
setInterval(() => sweepFloors(), 60 * 60_000).unref();

/**
 * Daily housekeeping (docs/SPEC.md 3.1): the local cache is a cache, so old sessions, their events and the
 * transcript search index are forgotten and the freed space is given back. It used to run only at startup,
 * which meant a server left running for weeks never cleaned up at all.
 */
const MAINTENANCE_MS = 24 * 60 * 60_000;
function maintain() {
  try {
    uploads.prune(); // 웹에서 올린 파일은 하루만 둡니다
    const c = store.prune();
    const { vacuumed, freedBytes } = store.compact();
    const pruned = c.sessions + c.events + c.messages + c.alerts + c.notionEntries + c.summaryOffsets;
    if (pruned || vacuumed) {
      console.log(`[ai-office] cache tidied: ${c.sessions} sessions, ${c.events} events, ${c.messages} indexed messages, ` +
        `${c.alerts} alerts, ${c.notionEntries} Notion records` +
        `${vacuumed ? ` - database rebuilt, ${Math.round(freedBytes / 1024 / 1024)}MB back` : ""}`);
    }
  } catch (e) {
    console.warn(`[ai-office] cache tidying failed: ${e}`);
  }
}
setInterval(maintain, MAINTENANCE_MS).unref();

// next things to do over each farmer: recomputed when the state / git state changes, after a turn, and
// every minute (a terminal user may commit or push by hand)
const todoTimers = new Map<string, NodeJS.Timeout>();
function todoSoon(id: string, ms = 400) {
  clearTimeout(todoTimers.get(id));
  todoTimers.set(id, setTimeout(() => {
    todoTimers.delete(id);
    void checkout.refreshTodos(id);
  }, ms).unref());
}
const todoSig = new Map<string, string>();
sessions.onChange((s) => {
  if ("removed" in s) return void todoSig.delete(s.removed);
  const v = s as SessionView;
  const sig = `${v.state}|${v.unpushed ?? 0}|${v.shipping ?? ""}|${v.cleaned ?? false}`;
  if (todoSig.get(v.id) === sig) return;
  todoSig.set(v.id, sig);
  todoSoon(v.id);
});
setInterval(() => {
  for (const s of sessions.list()) {
    if (s.state !== "ended") refreshTitle(s); // the automatic title arrives a little after the turn
    if (s.state === "done" || s.state === "idle" || s.state === "resting") todoSoon(s.id);
  }
}, 60_000).unref();

const accountsMessage = (): ServerMessage => ({ type: "accounts", mode: accounts.mode, accounts: accounts.list(sessions.list()) });
let accountsTimer: NodeJS.Timeout | null = null;
/** Account list changes with sessions (counts) and limits; coalesce bursts of hook events. */
function pushAccounts() {
  if (accountsTimer) return;
  accountsTimer = setTimeout(() => {
    accountsTimer = null;
    broadcast(accountsMessage());
  }, 500);
}
sessions.onChange(() => pushAccounts());
setInterval(pushAccounts, 60_000).unref();

/** Put the session on its project's floor once the project of its cwd is known. */
async function placeOnFloor(id: string, cwd: string) {
  if (runner.meta(id)) return; // web-launched sessions already know their floor
  const { floor } = await floors.resolve(cwd);
  const s = sessions.get(id);
  if (s && (s.floor !== floor.key || s.project !== floor.name)) sessions.patch(id, { floor: floor.key, project: floor.name });
}
for (const s of sessions.list()) if (s.cwd) void placeOnFloor(s.id, s.cwd);

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("payload too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  let file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(DIST)) return void res.writeHead(403).end();
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, "index.html");
  if (!fs.existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    return void res.end("web UI is not built yet: run `npm run build` (or use `npm run dev`).");
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, params: string[]) => Promise<void> | void;
/** [method, path pattern, needs token, handler]; ":id" segments become params */
const routes: [string, RegExp, boolean, Handler][] = [];
export function route(method: string, pattern: string, write: boolean, handler: Handler) {
  routes.push([method, new RegExp(`^${pattern.replace(/:[a-z]+/g, "([^/]+)")}$`), write, handler]);
}

type HookEvent = HookPayload & {
  office_config_dir?: string | null;
  office_ts?: number;
  office_eid?: string;
  /** the session's claude process (CLAUDE_PID), sent by server/hook.mjs */
  office_pid?: number | null;
  message?: string;
};

// ---- what a terminal session did itself: commit / push badges count only that (see checkout.ts) ----
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const GIT_COMMIT = /\bgit\b[^|;&]*\bcommit\b/;
/** HEAD before a session's `git commit` ran: a new HEAD afterwards is that session's commit */
const headBefore = new Map<string, string | null>();
function trackOwnWork(s: SessionView, p: HookEvent) {
  const input = p.tool_input ?? {};
  if (p.hook_event_name === "PostToolUse" && EDIT_TOOLS.has(p.tool_name ?? "")) {
    const f = String(input.file_path ?? input.notebook_path ?? "");
    if (f) checkout.touch(s.id, path.resolve(p.cwd ?? s.cwd, f));
  }
  if (p.tool_name !== "Bash" || !GIT_COMMIT.test(String(input.command ?? ""))) return;
  const key = `${s.id}:${p.tool_use_id ?? ""}`;
  const cwd = p.cwd ?? s.cwd;
  if (p.hook_event_name === "PreToolUse") void headSha(cwd).then((h) => headBefore.set(key, h));
  else if (p.hook_event_name === "PostToolUse") {
    void headSha(cwd).then((h) => {
      if (h && h !== headBefore.get(key)) checkout.ownCommit(s.id, h);
      headBefore.delete(key);
    });
  }
}

/** Claude Code titles the session after the first prompt (or /rename): shown next to the farmer's name */
function refreshTitle(s: SessionView) {
  const title = sessionTitle(s.transcript);
  if (title && title !== s.title) sessions.patch(s.id, { title });
}

/** ids of recently applied events (a timed-out send may also land in the spool) */
const seen = new Map<string, number>();
const SEEN_MAX = 10_000;

/**
 * Apply one hook event. `replay` = it comes from the spool (the server was down when it happened):
 * state and XP are updated with its original time, but nothing is started (no commits / account switches).
 */
function processHook(payload: HookEvent, replay = false) {
  if (!payload?.session_id || !payload.hook_event_name) return;
  if (payload.office_eid) {
    if (seen.has(payload.office_eid)) return;
    seen.set(payload.office_eid, Date.now());
    if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value!);
  }
  const now = payload.office_ts ?? Date.now();
  // 알림은 종류까지 남겨 둡니다 (그래프에서 "권한 기다림"과 "그냥 쉬는 중"을 가릅니다)
  const mark = payload.tool_name ?? (payload.hook_event_name === "Notification" ? payload.notification_type ?? null : null);
  store.logEvent(payload.session_id, payload.hook_event_name, mark, payload.cwd ?? null, now);
  const s = sessions.handle(payload, now);
  if (!s) return;
  const account = accounts.nameForConfigDir(payload.office_config_dir);
  if (!runner.meta(s.id) && s.account !== account) sessions.patch(s.id, { account });
  const managed = runner.view(s.id);
  if (managed && (s.floor !== managed.floor || !s.managed)) sessions.patch(s.id, managed);
  else if (payload.cwd && (payload.hook_event_name === "SessionStart" || !floors.get(s.floor))) {
    void placeOnFloor(s.id, payload.cwd);
  }
  const ev = payload.hook_event_name;
  if (!managed && payload.office_pid && s.pid !== payload.office_pid) sessions.patch(s.id, { pid: payload.office_pid });
  if (!managed && !replay) trackOwnWork(s, payload);
  const root = runner.meta(s.id)?.cwd ?? s.cwd;
  if (ev === "UserPromptSubmit") harvest.turnStarted(s.id, now);
  if (ev === "PostToolUse" && !replay && EDIT_TOOLS.has(payload.tool_name ?? "")) {
    const f = String(payload.tool_input?.file_path ?? payload.tool_input?.notebook_path ?? "");
    if (f) addHarvest(s.id, harvest.fromTool(path.resolve(payload.cwd ?? root, f), root));
  }
  if (ev === "Stop" && !replay) void harvest.endOfTurn(s.id, root).then((files) => addHarvest(s.id, files));
  if (ev === "SessionStart" || ev === "UserPromptSubmit" || ev === "Stop") refreshTitle(s);
  if (ev === "StopFailure" && payload.error_type === "rate_limit") {
    // usage limit: mark the account; web sessions switch account (auto) or rest (manual)
    if (managed && !replay) runner.handleLimit(s.id, payload.message);
    else {
      const name = s.account ?? account;
      const until = accounts.markLimited(name, payload.message, now);
      const lines = [`세션: ${s.name} · ${s.project}`, `리셋 예정: ${new Date(until).toTimeString().slice(0, 5)}`];
      if (!replay && accounts.pickAvailable()) {
        notifier.raise({ kind: "limit", key: `limit:${name}`, title: `${name} 계정 한도 도달`, lines: [...lines, "터미널 세션은 다른 계정으로 다시 로그인하거나 리셋 후 이어가세요."], floor: s.floor, sessionId: s.id });
      } else if (!replay) {
        notifier.raise({ kind: "no-account", key: "no-account", title: "사용 가능한 Claude 계정이 없어요", lines, floor: s.floor, sessionId: s.id });
      }
    }
    pushAccounts();
  }
  if (ev === "StopFailure" && /auth/i.test(payload.error_type ?? "") && !replay) {
    const name = s.account ?? account;
    notifier.raise({
      kind: "auth", key: `auth:${name}`, title: `${name} 계정 로그인이 풀렸어요`,
      lines: [`세션: ${s.name} · ${s.project}`, name === "default" ? "터미널에서 claude 로 다시 로그인하세요." : `ai-office account login ${name}`],
      floor: s.floor, sessionId: s.id,
    });
  }
  // a session waiting for the user's approval: mail if it is still waiting after a while
  const waitKey = `permission:${s.id}`;
  if (!replay && (ev === "PermissionRequest" || (ev === "Notification" && payload.notification_type === "permission_prompt"))) {
    notifier.waitThenRaise({
      kind: "permission", key: waitKey, title: `${s.name} 세션이 승인을 기다려요 (${s.project})`,
      lines: [payload.tool_name ? `요청한 작업: ${payload.tool_name}` : "요청한 작업: 권한 확인", "터미널이나 오피스 패널에서 확인해 주세요."],
      floor: s.floor, sessionId: s.id,
    });
  } else if (ev === "PostToolUse" || ev === "PostToolUseFailure" || ev === "UserPromptSubmit" || ev === "Stop" || ev === "SessionEnd") {
    notifier.resolve(waitKey);
  }
  if (ev === "UserPromptSubmit") {
    memory.cancel(s.id); // still working: summarize when it goes quiet
    checkout.turnStarted(s.id);
  }
  if (ev === "SessionEnd" && !replay) {
    indexTranscript(s);
    memory.schedule(s, 5_000);
  }
  if (ev === "Notification" && payload.notification_type === "quota_auto_resume_fired") limitCleared(s.account ?? account);
  if (ev === "Stop") {
    // a finished turn proves the account works again
    if (accounts.limitedUntil(s.account ?? account)) limitCleared(s.account ?? account);
    if (!replay) {
      indexTranscript(s);
      memory.schedule(s);
    }
    checkout.turnEnded(s.id);
    // the answer is in: show what to do next once the turn's own commit (web sessions) is made
    if (managed) void runner.afterTurn(s.id).finally(() => todoSoon(s.id));
    else {
      if (s.cwd) void unpushedCount(s.cwd).then((n) => n !== s.unpushed && sessions.patch(s.id, { unpushed: n }));
      todoSoon(s.id);
    }
  }
}

route("POST", "/api/hook", false, async (req, res) => {
  if (guard.isBrowser(req)) return json(res, 403, { error: "hook endpoint is for Claude Code only" });
  const payload = JSON.parse(await readBody(req)) as HookEvent;
  res.writeHead(204).end();
  processHook(payload);
});

const SPOOL = path.join(OFFICE_HOME, "spool.jsonl");
/** Events the hook could not deliver (server down / slow): apply them in time order, then delete. */
function replaySpool(): number {
  if (!fs.existsSync(SPOOL)) return 0;
  const work = `${SPOOL}.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(SPOOL, work);
  } catch {
    return 0;
  }
  const events: HookEvent[] = [];
  for (const line of fs.readFileSync(work, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as HookEvent);
    } catch {
      // a half-written line - skip
    }
  }
  events.sort((a, b) => (a.office_ts ?? 0) - (b.office_ts ?? 0));
  for (const e of events) processHook(e, true);
  fs.rmSync(work, { force: true });
  return events.length;
}

route("GET", "/api/events", false, (req, res) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const hello: ServerMessage = { type: "snapshot", sessions: sessions.list(), floors: floors.list() };
  res.write(`data: ${JSON.stringify(hello)}\n\n`);
  res.write(`data: ${JSON.stringify(accountsMessage())}\n\n`);
  res.write(`data: ${JSON.stringify(terminalsMessage())}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "notion", notion: notion.view() } satisfies ServerMessage)}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "notify", notify: notifier.view() } satisfies ServerMessage)}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
  });
});
route("GET", "/api/sessions", false, (_req, res) => json(res, 200, sessions.list()));
route("GET", "/api/floors", false, (_req, res) => json(res, 200, floors.list()));
route("GET", "/api/health", false, (_req, res) => json(res, 200, { ok: true, sessions: sessions.list().length }));
/** past conversations + memory summaries; ?floor=<key> or ?cwd=<path> narrows to one project */
route("GET", "/api/search", false, async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const q = u.searchParams.get("q") ?? "";
  const limit = Math.min(100, Math.max(1, Number(u.searchParams.get("limit") ?? 20) || 20));
  let floor = u.searchParams.get("floor") ?? undefined;
  const cwd = u.searchParams.get("cwd");
  if (!floor && cwd) floor = (await floors.resolve(cwd)).floor.key;
  json(res, 200, { results: index.search(q, { floor, limit }) });
});
/** Notion records: status, mode, queue, floor -> project mapping, weekly to-dos */
route("GET", "/api/notion", false, (_req, res) => json(res, 200, notion.view()));
route("POST", "/api/notion/check", true, async (_req, res) => json(res, 200, await notion.check()));
route("POST", "/api/notion/mode", true, async (req, res) => {
  const { mode } = JSON.parse(await readBody(req)) as { mode?: NotionMode };
  if (mode !== "confirm" && mode !== "auto" && mode !== "off") return json(res, 400, { error: "mode: confirm | auto | off" });
  notion.setMode(mode);
  json(res, 200, notion.view());
});
route("POST", "/api/notion/map", true, async (req, res) => {
  const { floor, no } = JSON.parse(await readBody(req)) as { floor?: string; no?: number | null };
  if (!floor || !floors.get(floor)) return json(res, 400, { error: "unknown floor" });
  notion.setMapping(floor, typeof no === "number" ? no : null);
  json(res, 200, notion.view());
});
/** what would be written to the daily log, per day: the user reads (and may edit) it before sending */
route("POST", "/api/notion/preview", false, async (req, res) => {
  const { ids, sessions: sids } = JSON.parse((await readBody(req)) || "{}") as { ids?: string[]; sessions?: string[] };
  const pick = Array.isArray(sids) ? sids.flatMap((id) => checkout.openNotion(String(id))) : ids;
  json(res, 200, { groups: notion.preview(pick) });
});
route("POST", "/api/notion/send", true, async (req, res) => {
  const { ids, edits } = JSON.parse((await readBody(req)) || "{}") as { ids?: string[]; edits?: Record<string, string> };
  json(res, 200, await notion.send(ids, edits && typeof edits === "object" ? edits : undefined));
});
route("POST", "/api/notion/skip", true, async (req, res) => {
  const { id } = JSON.parse(await readBody(req)) as { id?: string };
  if (id) notion.skip(id);
  json(res, 200, notion.view());
});
route("GET", "/api/notion/weekly", false, async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  json(res, 200, await notion.weekly(u.searchParams.get("floor") ?? "", u.searchParams.get("refresh") === "1"));
});
/** e-mail alerts: recipient, delivery status, recent alerts, test mail */
route("GET", "/api/notify", false, (_req, res) => json(res, 200, notifier.view()));
route("POST", "/api/notify/test", true, async (_req, res) => json(res, 200, await notifier.test()));
route("POST", "/api/notify/to", true, async (req, res) => {
  const { to } = JSON.parse(await readBody(req)) as { to?: string };
  if (!to || !/^[^\s@]+@[^\s@]+$/.test(to.trim())) return json(res, 400, { error: "메일 주소 형식이 아니에요" });
  notifier.setTo(to);
  json(res, 200, notifier.view());
});
route("GET", "/api/token", false, (_req, res) => json(res, 200, { token: guard.token }));
route("POST", "/api/sessions", true, async (req, res) => {
  const body = JSON.parse(await readBody(req)) as { floor?: string; prompt?: string; mode?: PermissionMode };
  const m = await runner.launch({ floor: body.floor ?? "", prompt: body.prompt ?? "", mode: body.mode ?? "auto" });
  json(res, 200, { id: m.id, branch: m.branch, cwd: m.cwd });
});
route("POST", "/api/sessions/:id/message", true, async (req, res, [id]) => {
  const body = JSON.parse(await readBody(req)) as { text?: string };
  await runner.send(decodeURIComponent(id), body.text ?? "");
  json(res, 200, { ok: true });
});
route("POST", "/api/sessions/:id/stop", true, (_req, res, [id]) => {
  runner.stop(decodeURIComponent(id));
  json(res, 200, { ok: true });
});
route("POST", "/api/sessions/:id/push", true, async (_req, res, [id]) => {
  json(res, 200, await runner.pushNow(decodeURIComponent(id)));
});
/** 퇴근하기: commit / push / Notion checklist, then the session ends in the office */
route("GET", "/api/sessions/:id/checkout", false, async (_req, res, [id]) => json(res, 200, await checkout.check(decodeURIComponent(id))));
route("POST", "/api/sessions/:id/checkout", true, async (req, res, [id]) => {
  const body = JSON.parse((await readBody(req)) || "{}") as { fix?: boolean; force?: boolean; notion?: boolean };
  json(res, 200, await checkout.run(decodeURIComponent(id), { fix: body.fix === true, force: body.force === true, notion: body.notion !== false }));
});
/** 전체 퇴근 준비: every session's commit / push / Notion checklist */
route("GET", "/api/checkout-all", false, async (_req, res) => json(res, 200, { sessions: await checkout.checkAll() }));
/** one-click button of a to-do over the farmer: { key: "reply" | "commit" | "push" | "notion" } */
route("POST", "/api/sessions/:id/todo", true, async (req, res, [id]) => {
  const { key } = JSON.parse((await readBody(req)) || "{}") as { key?: string };
  if (key !== "reply" && key !== "commit" && key !== "push" && key !== "notion") return json(res, 400, { error: "key: reply | commit | push | notion" });
  json(res, 200, await checkout.doTodo(decodeURIComponent(id), key));
});
route("GET", "/api/sessions/:id/pr", false, async (_req, res, [id]) => json(res, 200, { pr: await runner.refreshPr(decodeURIComponent(id)) }));
route("POST", "/api/sessions/:id/pr", true, async (_req, res, [id]) => json(res, 200, { pr: await runner.openPr(decodeURIComponent(id)) }));
route("POST", "/api/sessions/:id/merge", true, async (_req, res, [id]) => json(res, 200, await runner.merge(decodeURIComponent(id))));
route("POST", "/api/sessions/:id/cleanup", true, async (_req, res, [id]) => json(res, 200, await runner.cleanup(decodeURIComponent(id))));
/** commit / push from the panel, for terminal sessions too: the user picks the files and the message */
route("GET", "/api/sessions/:id/changes", false, async (_req, res, [id]) => json(res, 200, await sessionGit.changes(decodeURIComponent(id))));
route("POST", "/api/sessions/:id/commit", true, async (req, res, [id]) => {
  const sid = decodeURIComponent(id);
  const { files, message } = JSON.parse((await readBody(req)) || "{}") as { files?: string[]; message?: string };
  const r = await sessionGit.commit(sid, Array.isArray(files) ? files.map(String) : [], String(message ?? ""));
  if (r.sha) checkout.ownCommit(sid, r.sha);
  todoSoon(sid, 0);
  json(res, 200, r);
});
route("POST", "/api/sessions/:id/gitpush", true, async (_req, res, [id]) => {
  const sid = decodeURIComponent(id);
  const r = await sessionGit.push(sid);
  todoSoon(sid, 0);
  json(res, 200, r);
});
/** 모두 저장: GET = what would be committed / pushed per folder, POST = do it */
route("GET", "/api/git/save-all", false, async (_req, res) => json(res, 200, await sessionGit.saveAll(true)));
route("POST", "/api/git/save-all", true, async (_req, res) => {
  const r = await sessionGit.saveAll(false, (id, sha) => checkout.ownCommit(id, sha));
  for (const s of sessions.list()) todoSoon(s.id, 0);
  json(res, 200, r);
});
/** 수확물: a file from the crate (only files on the session's list are served) */
route("GET", "/api/sessions/:id/harvest/file", false, (req, res, [id]) => {
  const want = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
  const f = sessions.get(decodeURIComponent(id))?.harvest?.find((x) => x.path === want);
  if (!f || !fs.existsSync(f.path)) return json(res, 404, { error: "수확물을 찾을 수 없어요" });
  const type = MEDIA_MIME[path.extname(f.path).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, {
    "content-type": type, "content-length": fs.statSync(f.path).size, "cache-control": "no-store",
    ...(type === "application/octet-stream" ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` } : {}),
  });
  fs.createReadStream(f.path).pipe(res);
});
route("POST", "/api/sessions/:id/harvest/clear", true, (_req, res, [id]) => {
  sessions.patch(decodeURIComponent(id), { harvest: [] });
  json(res, 200, { ok: true });
});
route("POST", "/api/sessions/:id/switch", true, async (req, res, [id]) => {
  const body = JSON.parse(await readBody(req)) as { account?: string };
  runner.switchAccount(decodeURIComponent(id), body.account ?? "");
  pushAccounts();
  json(res, 200, { ok: true });
});
route("GET", "/api/setup", false, async (_req, res) => {
  const hooks = await hookStatus(accounts);
  json(res, 200, { ok: hooks.every((h) => h.ok), hooks });
});
route("POST", "/api/setup/hooks", true, async (_req, res) => {
  const hooks = await installHooks(accounts);
  json(res, 200, { ok: hooks.every((h) => h.ok), hooks });
});
route("GET", "/api/accounts", false, (_req, res) => json(res, 200, accountsMessage()));
route("POST", "/api/accounts/mode", true, async (req, res) => {
  const body = JSON.parse(await readBody(req)) as { mode?: SwitchMode };
  if (body.mode !== "auto" && body.mode !== "manual") return json(res, 400, { error: "mode must be auto or manual" });
  accounts.setMode(body.mode);
  pushAccounts();
  json(res, 200, { ok: true });
});
route("POST", "/api/accounts/label", true, async (req, res) => {
  const body = JSON.parse(await readBody(req)) as { name?: string; label?: string };
  if (typeof body.name !== "string" || typeof body.label !== "string") return json(res, 400, { error: "name and label required" });
  try {
    accounts.setLabel(body.name, body.label);
  } catch (e) {
    return json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
  pushAccounts();
  json(res, 200, { ok: true });
});
route("GET", "/api/sessions/:id/events", false, (_req, res, [id]) => json(res, 200, store.events(decodeURIComponent(id))));
/** 최근 기록: the session's questions and answers, newest first (from its Claude Code transcript) */
route("GET", "/api/sessions/:id/turns", false, (_req, res, [id]) => json(res, 200, readTurns(sessions.get(decodeURIComponent(id))?.transcript)));

/**
 * 층의 목표 (= 그 프로젝트 CLAUDE.md의 "목표 / 세부 목표 / 데이터 경로" 문단).
 * 사용자가 CLAUDE.md를 손으로 고쳐도 다음 읽기에 그대로 올라옵니다.
 */
route("GET", "/api/floors/:key/tasks", false, (_req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  json(res, 200, readTasks(f.cwd));
});
route("POST", "/api/floors/:key/tasks", true, async (req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  const body = JSON.parse((await readBody(req)) || "{}") as Partial<TasksDoc>;
  const doc: TasksDoc = {
    goal: String(body.goal ?? ""),
    subgoals: (body.subgoals ?? []).map((s) => ({ text: String(s.text ?? ""), done: !!s.done })),
    data: (body.data ?? []).map((d) => ({ path: String(d.path ?? ""), note: String(d.note ?? "") })),
  };
  json(res, 200, writeTasks(f.cwd, doc));
});

/** 이 기간에 그 폴더에서 만든 커밋 수 (그래프 탭의 숫자 줄) */
async function commitsSince(cwd: string, from: number): Promise<number> {
  return new Promise((resolve) => {
    execFile("git", ["log", "--since", new Date(from).toISOString(), "--pretty=%H"], { cwd, windowsHide: true },
      (err, out) => resolve(err ? 0 : out.split("\n").filter(Boolean).length));
  });
}

/**
 * 그래프 탭: 지나간 시간을 보여 줍니다 (오피스 화면은 "지금"만 보여 주므로).
 * ?range=today|week, ?floor=<층 키> (없으면 전체)
 */
route("GET", "/api/graph", false, async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const range = u.searchParams.get("range") === "week" ? "week" : "today";
  const floorKey = u.searchParams.get("floor");
  const now = Date.now();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range === "week") start.setDate(start.getDate() - 6);
  const from = start.getTime();
  const bucketMs = range === "week" ? 24 * 60 * 60_000 : 60 * 60_000;

  // 지금 오피스에 없는 (이미 퇴근한·서버를 껐다 켠) 세션도 저장된 기록에서 찾아 옵니다
  const known = new Map<string, SessionView | undefined>();
  const info = (id: string) => {
    if (!known.has(id)) known.set(id, sessions.get(id) ?? store.loadSession(id));
    return known.get(id);
  };
  const events = store.eventsBetween(from, now).filter((e) => !floorKey || info(e.id)?.floor === floorKey);
  const people = [...new Set(events.map((e) => e.id))].map(info).filter((x): x is SessionView => !!x);
  const here = floorKey ? sessions.list().filter((x) => x.floor === floorKey) : sessions.list();
  const lanes = lanesOf(events, people, from, now);
  const buckets = bucketsOf(lanes, events, from, now, bucketMs);
  const byAccount = new Map<string, { activeMs: number; toolCalls: number }>();
  for (const lane of lanes) {
    const key = lane.account ?? "default";
    const cur = byAccount.get(key) ?? { activeMs: 0, toolCalls: 0 };
    cur.activeMs += lane.activeMs;
    cur.toolCalls += lane.toolCalls;
    byAccount.set(key, cur);
  }
  // 커밋 수: 층마다 git 기록을 봅니다 (너무 많은 폴더를 뒤지지 않게 몇 개까지만)
  const dirs = [...new Set((floorKey ? floors.list().filter((f) => f.key === floorKey) : floors.list())
    .filter((f) => lanes.some((l) => l.floor === f.key) || f.key === floorKey).map((f) => f.cwd))].slice(0, 8);
  const commits = (await Promise.all(dirs.map((d) => commitsSince(d, from)))).reduce((a, b) => a + b, 0);

  json(res, 200, {
    from, to: now, bucketMs, range, floor: floorKey,
    lanes, buckets, stuck: stuckOf(lanes),
    totals: {
      sessions: lanes.length,
      toolCalls: lanes.reduce((n, l) => n + l.toolCalls, 0),
      activeMs: lanes.reduce((n, l) => n + l.activeMs, 0),
      blockedMs: lanes.reduce((n, l) => n + l.blockedMs, 0),
      commits,
      unpushed: here.reduce((n, x) => n + (x.unpushed ?? 0), 0),
    },
    accounts: [...byAccount].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.activeMs - a.activeMs),
  });
});

/** 파일 관계 그래프 (어떤 파일이 어떤 파일을 가져다 쓰는지, 무엇이 중요한지) */
route("GET", "/api/floors/:key/depgraph", false, (_req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  try {
    json(res, 200, buildDepGraph(f.cwd));
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

/** 프로젝트 폴더 한 겹 (웹 [폴더] 탭이 그래프로 그립니다) */
route("GET", "/api/floors/:key/tree", false, (req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  const rel = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
  try {
    json(res, 200, readTree(f.cwd, rel));
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

/** 파일 열어 보기 (?path=rel, 그림은 &raw=1로 그림 자체를 돌려줍니다) */
route("GET", "/api/floors/:key/file", false, (req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  const u = new URL(req.url ?? "/", "http://x");
  const rel = u.searchParams.get("path") ?? "";
  try {
    if (u.searchParams.get("raw")) {
      const full = resolveIn(f.cwd, rel);
      const mime = imageMime(rel);
      if (!full || !mime) return json(res, 400, { error: "그림 파일이 아니에요" });
      res.writeHead(200, { "content-type": mime, "cache-control": "no-cache" });
      return void fs.createReadStream(full).pipe(res);
    }
    json(res, 200, readFileView(f.cwd, rel));
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

/** 파일 고쳐 쓰기 (글 파일만, 프로젝트 안쪽만) */
route("POST", "/api/floors/:key/file", true, async (req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  const body = JSON.parse((await readBody(req)) || "{}") as { path?: string; text?: string; mtime?: number };
  try {
    json(res, 200, writeFileView(f.cwd, String(body.path ?? ""), String(body.text ?? ""), body.mtime));
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

/** 자주 쓰는 명령 (<프로젝트>/.claude/commands/) */
route("GET", "/api/floors/:key/commands", false, (_req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  json(res, 200, { dir: commandsDir(f.cwd), commands: listCommands(f.cwd) });
});
route("POST", "/api/floors/:key/commands", true, async (req, res, [key]) => {
  const f = floors.list().find((x) => x.key === decodeURIComponent(key));
  if (!f) return json(res, 404, { error: "층을 찾지 못했어요" });
  const body = JSON.parse((await readBody(req)) || "{}") as
    { name?: string; kind?: CommandKind; body?: string; remove?: boolean };
  try {
    if (body.remove) {
      const ok = deleteCommand(f.cwd, String(body.name ?? ""), (body.kind ?? "sh") as CommandKind);
      if (!ok) return json(res, 400, { error: "지우지 못했어요" });
    } else {
      writeCommand(f.cwd, { name: String(body.name ?? ""), kind: (body.kind ?? "sh") as CommandKind,
        body: String(body.body ?? "") });
    }
    json(res, 200, { dir: commandsDir(f.cwd), commands: listCommands(f.cwd) });
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

route("GET", "/api/terminals", false, (_req, res) => json(res, 200, terminals.list()));
/**
 * 터미널 열기. resume이 있으면 그 세션을 이어받고(같은 id, 대화 그대로), 없으면 이 층에서 새로 시작합니다.
 * 새 세션은 우리가 정한 id로 뜨므로 hook이 올라오면 같은 id의 농부가 이 터미널의 주인이 됩니다.
 */
route("POST", "/api/terminals", true, async (req, res) => {
  const body = JSON.parse((await readBody(req)) || "{}") as { floor?: string; cwd?: string; account?: string;
    resume?: string; shell?: boolean; fork?: boolean; cols?: number; rows?: number };
  const resume = body.resume ? decodeURIComponent(body.resume) : null;
  const prev = resume ? sessions.get(resume) : null;
  if (resume && !prev) return json(res, 404, { error: "이어받을 세션을 찾지 못했어요" });
  const floorKey = body.floor ?? prev?.floor ?? null;
  const floor = floorKey ? floors.list().find((f) => f.key === floorKey) : null;
  const cwd = body.cwd ?? prev?.cwd ?? floor?.cwd ?? null;
  if (!cwd || !fs.existsSync(cwd)) return json(res, 400, { error: "터미널을 열 폴더를 찾지 못했어요" });
  // 원본 claude가 아직 돌고 있으면 같은 세션을 둘이 쓸 수 없으니 대화를 복제해서(--fork-session) 엽니다
  // 돌고 있는 세션은 복제(--fork-session)로만 이어받습니다. 방금 우리가 닫은 터미널이면 fork:false로 알려 옵니다.
  const fork = body.fork ?? !!(resume && prev?.pid && processAlive(prev.pid));
  const shell = body.shell !== false && !resume;
  // 셸은 내 설정 그대로 (별명 claude1/claude2가 스스로 계정을 고릅니다). 계정을 콕 집었을 때만 넘깁니다.
  const account = body.account ?? (shell ? null : prev?.account ?? accounts.pickAvailable() ?? null);
  try {
    const t = terminals.create({ cwd, floor: floorKey ?? prev?.floor ?? cwd, account, resume, fork, shell,
      cols: body.cols, rows: body.rows });
    if (t.kind === "claude") showTerminalFarmer(t); // 셸은 아직 claude 세션이 아니라 농부를 만들지 않습니다
    json(res, 200, t);
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});
route("POST", "/api/terminals/:id/kill", true, (_req, res, [id]) => {
  json(res, 200, { ok: terminals.kill(decodeURIComponent(id)) });
});
/**
 * 파일 올리기: 본문이 파일 그대로, 이름은 x-office-filename 헤더.
 * 브라우저가 파일의 진짜 경로를 알려 주지 않아서, 이 PC에 받아 두고 그 경로를 터미널에 넣어 줍니다.
 */
route("POST", "/api/upload", true, async (req, res) => {
  const raw = req.headers["x-office-filename"];
  const name = decodeURIComponent(Array.isArray(raw) ? raw[0] : raw ?? "file");
  try {
    const saved = await uploads.receive(req, name);
    json(res, 200, saved);
  } catch (e) {
    json(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    for (const [method, re, write, handler] of routes) {
      const m = req.method === method ? re.exec(url.pathname) : null;
      if (!m) continue;
      if (write && !guard.canWrite(req)) return json(res, 403, { error: "forbidden" });
      if (!write && method === "GET" && !guard.canRead(req)) return json(res, 403, { error: "forbidden" });
      return await handler(req, res, m.slice(1));
    }
    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
    if (req.method === "GET") return serveStatic(req, res);
    res.writeHead(404).end();
  } catch (err) {
    if (!res.headersSent) json(res, 400, { error: String(err instanceof Error ? err.message : err) });
    else res.end();
  }
});

/** 터미널 화면·키보드. 토큰은 헤더를 못 붙이는 WebSocket이라 쿼리로 받습니다 (security.ts canSocket). */
const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  const id = url.searchParams.get("id") ?? "";
  if (url.pathname !== "/api/pty" || !guard.canSocket(req, url.searchParams.get("token")) || !terminals.get(id)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    return void socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const meta = terminals.get(id)!;
    ws.send(JSON.stringify({ t: "open", meta, buffer: terminals.buffer(id) }));
    const off = terminals.subscribe(id, (m) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    });
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(String(raw)) as { t: string; d?: string; cols?: number; rows?: number };
        if (m.t === "i" && typeof m.d === "string") terminals.write(id, m.d);
        else if (m.t === "r" && m.cols && m.rows) terminals.resize(id, m.cols, m.rows);
      } catch {
        // 깨진 프레임은 무시
      }
    });
    ws.on("close", () => off());
    ws.on("error", () => off());
  });
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    // auto-start + a manual `npm start`: one server is enough
    console.log(`[ai-office] port ${PORT} is already in use - another AI Office server is running. Exiting.`);
    process.exit(0);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  // catch up on what happened while the server was down, then tidy sessions that are no longer running
  maintain();
  const replayed = replaySpool();
  const settled = sessions.normalizeStale();
  setInterval(() => replaySpool(), 60_000).unref();
  void runner.restore();
  for (const f of floors.list()) importFloorHistory(f.key);
  const sweptFloors = sweepFloors();
  // sessions that worked while the server was down: index them now (summaries follow on their next Stop)
  for (const s of sessions.list()) {
    indexTranscript(s);
    refreshTitle(s);
  }
  console.log(`[ai-office] http://${HOST}:${PORT}  (${sessions.list().length} sessions, ${floors.list().length} floors` +
    `${replayed ? `, ${replayed} spooled events replayed` : ""}${settled ? `, ${settled} stale sessions settled` : ""}` +
    `${sweptFloors ? `, ${sweptFloors} empty floors removed` : ""})`);
  void hookStatus(accounts).then((hooks) => {
    for (const h of hooks.filter((x) => !x.ok)) {
      const why = h.badNode ? "runs a bare or missing node" : h.stale ? "points to another folder" : "missing";
      console.warn(`[ai-office] hook ${why} for account "${h.account}" (${h.file}, checked at startup) - sessions will not appear. Run: ai-office install (or use the button in the UI)`);
    }
  });
});

export { accounts, floors, guard, index, json, memory, notifier, notion, readBody, runner, sessions, store, terminals };
