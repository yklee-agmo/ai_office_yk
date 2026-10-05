// Notion records (docs/SPEC.md 4.7), following the user's team rules in ~/.ai-office/notion.json
// (personal: page IDs and project table; template: config/notion.example.json, `ai-office notion init`):
//   - a memory summary of a mapped project becomes a daily-log entry
//     ("## [HH:MM] 축약명 · 제목") appended to today's page under 일일정리 (created if missing);
//   - "confirm" mode keeps entries in a queue until they are sent from the web, "auto" sends them;
//   - this week's 주간보고 section of a project can be read (never written: status updates stay
//     with the Claude session working in that project, the weekly page itself with work_manager);
//   - when Notion cannot be reached, the entry goes to <project>/주간업무_전달.md instead.
// Notion is reached through the account's claude.ai Notion connector (`claude -p`), so no Notion
// token is stored here. Pages are addressed by ID only, never by title search.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FloorView, MemorySummary, NotionEntry, NotionMode, NotionProject, NotionView } from "../shared/types.ts";
import type { Floors } from "./floors.ts";
import { runClaude } from "./oneshot.ts";
import type { OneShot } from "./oneshot.ts";
import { OFFICE_HOME } from "./store.ts";
import type { Store } from "./store.ts";

/** per user, never in the repo: page IDs differ for every person */
export const NOTION_CONFIG = path.join(OFFICE_HOME, "notion.json");
const MODEL = process.env.AI_OFFICE_NOTION_MODEL ?? "haiku";
const AUTO_DELAY_MS = 60_000;
const WEEKLY_TTL_MS = 60 * 60_000;
const FALLBACK_FILE = "주간업무_전달.md";
const TOOLS = ["ToolSearch", "mcp__claude_ai_Notion__notion-fetch"];
const WRITE_TOOLS = [...TOOLS, "mcp__claude_ai_Notion__notion-create-pages", "mcp__claude_ai_Notion__notion-update-page"];
const LOAD = (tools: string[]) => `먼저 ToolSearch 도구로 "select:${tools.filter((t) => t !== "ToolSearch").join(",")}" 를 불러온다.`;

export interface NotionConfig {
  pages: { owner: string; weekly: string; daily: string };
  projects: NotionProject[];
}

export function loadConfig(file = NOTION_CONFIG): NotionConfig | null {
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8")) as NotionConfig;
    // the template still has placeholders: treat as "not configured"
    return c.pages?.daily && !/^<|여기에/.test(c.pages.daily) ? c : null;
  } catch {
    return null;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const localTime = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** ISO week label, e.g. "2026-W41" (the 주간보고 page title starts with it) */
export function isoWeek(ts: number): string {
  const d = new Date(ts);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${pad(week)}`;
}

/** project of a floor: by the repo folder name, a path segment or the floor name */
export function matchProject(projects: NotionProject[], floor: Pick<FloorView, "key" | "name" | "cwd">): NotionProject | null {
  const parts = new Set([floor.name, ...floor.cwd.replaceAll("\\", "/").split("/"), floor.key.split("/").pop() ?? ""].map((x) => x.toLowerCase()));
  return projects.find((p) => p.match.some((m) => parts.has(m.toLowerCase()))) ?? null;
}

const LINE_MAX = 160;

/** daily-log entry: one short line per stretch of work - time, project, title and what got done */
export function renderEntry(p: Pick<NotionProject, "short">, m: Pick<MemorySummary, "title" | "progress" | "to">): string {
  const done = m.progress.map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean).join(" / ");
  const line = `- [${localTime(m.to)}] ${p.short} · ${m.title.replace(/\s+/g, " ").trim()}${done ? ` — ${done}` : ""}`;
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

/** first {...} of a model answer */
function json<T>(text: string | null): T | null {
  if (!text) return null;
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(text.slice(a, b + 1)) as T;
  } catch {
    return null;
  }
}

export class Notion {
  private store: Store;
  private floors: Floors;
  private oneshot: OneShot;
  private config: NotionConfig | null;
  private timer: NodeJS.Timeout | undefined;
  private sending = false;
  private weeklyCache = new Map<string, { at: number; text: string }>();
  onChange?: (v: NotionView) => void;

  constructor(deps: { store: Store; floors: Floors; oneshot: OneShot; config?: NotionConfig | null }) {
    this.store = deps.store;
    this.floors = deps.floors;
    this.oneshot = deps.oneshot;
    this.config = deps.config === undefined ? loadConfig() : deps.config;
    this.store.raw.exec(`CREATE TABLE IF NOT EXISTS notion_queue (
      id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL)`);
    // a send cut short by a restart: back to the queue
    for (const e of this.entries(200)) if (e.status === "sending") this.save({ ...e, status: "pending" });
  }

  get mode(): NotionMode {
    return (this.store.getSetting("notion-mode") as NotionMode | null) ?? "confirm";
  }

  setMode(mode: NotionMode) {
    this.store.setSetting("notion-mode", mode);
    if (mode === "auto") this.scheduleAuto();
    this.changed();
  }

  /** project of a floor: manual choice first, then folder-name match */
  projectOf(floorKey: string): NotionProject | null {
    if (!this.config) return null;
    const manual = this.store.getSetting(`notion-map:${floorKey}`);
    if (manual === "none") return null;
    if (manual) return this.config.projects.find((p) => p.no === Number(manual)) ?? null;
    const f = this.floors.get(floorKey);
    return f ? matchProject(this.config.projects, f) : null;
  }

  setMapping(floorKey: string, no: number | null) {
    this.store.setSetting(`notion-map:${floorKey}`, no === null ? "none" : String(no));
    this.changed();
  }

  view(): NotionView {
    const status = JSON.parse(this.store.getSetting("notion-status") ?? "null") as { connected: boolean; at: number; error?: string } | null;
    const mapping: Record<string, number | null> = {};
    for (const f of this.floors.list()) mapping[f.key] = this.projectOf(f.key)?.no ?? null;
    return {
      configured: !!this.config,
      configFile: NOTION_CONFIG,
      mode: this.mode,
      connected: status?.connected ?? null,
      checkedAt: status?.at ?? null,
      error: status?.error,
      projects: (this.config?.projects ?? []).map(({ no, short, name }) => ({ no, short, name })),
      mapping,
      queue: this.entries(40),
    };
  }

  entries(limit = 40): NotionEntry[] {
    return (this.store.raw.prepare("SELECT data FROM notion_queue ORDER BY created_at DESC LIMIT ?").all(limit) as { data: string }[])
      .map((r) => JSON.parse(r.data) as NotionEntry);
  }

  private save(e: NotionEntry) {
    this.store.raw.prepare("INSERT OR REPLACE INTO notion_queue(id, created_at, status, data) VALUES (?, ?, ?, ?)")
      .run(e.id, e.createdAt, e.status, JSON.stringify(e));
  }

  private get(id: string): NotionEntry | null {
    const r = this.store.raw.prepare("SELECT data FROM notion_queue WHERE id = ?").get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as NotionEntry) : null;
  }

  private changed() {
    this.onChange?.(this.view());
  }

  /** a new memory summary: queue a daily-log entry when it belongs to a Notion project and did something */
  onSummary(m: MemorySummary): NotionEntry | null {
    if (this.mode === "off" || !m.progress.length) return null;
    const p = this.projectOf(m.floor);
    if (!p) return null;
    const e: NotionEntry = {
      id: m.id, floor: m.floor, projectNo: p.no, short: p.short, date: localDate(m.to), time: localTime(m.to),
      title: m.title, markdown: renderEntry(p, m), status: "pending", createdAt: Date.now(), sessionId: m.sessionId,
    };
    if (this.get(e.id)) return null;
    this.save(e);
    if (this.mode === "auto") this.scheduleAuto();
    this.changed();
    return e;
  }

  skip(id: string) {
    const e = this.get(id);
    if (e && (e.status === "pending" || e.status === "fallback")) {
      e.status = "skipped";
      this.save(e);
      this.changed();
    }
  }

  private scheduleAuto() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.send(), AUTO_DELAY_MS);
    this.timer.unref?.();
  }

  /** What `send(ids)` would write, per day (shown to the user for approval first). */
  preview(ids?: string[]): { date: string; ids: string[]; markdown: string }[] {
    const all = (ids ? ids.map((id) => this.get(id)) : this.entries(200))
      .filter((e): e is NotionEntry => !!e && (e.status === "pending" || e.status === "fallback"));
    const byDate = new Map<string, NotionEntry[]>();
    for (const e of all.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))) {
      byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
    }
    return [...byDate].map(([date, list]) => ({ date, ids: list.map((e) => e.id), markdown: list.map((e) => e.markdown).join("\n") }));
  }

  /**
   * Send entries (default: all pending) to today's/their day's 일일정리 page, one model call per day.
   * `edits`: the text the user approved (and maybe changed) per day, written instead of the entries' own.
   */
  async send(ids?: string[], edits?: Record<string, string>): Promise<{ sent: number; fallback: number }> {
    if (this.sending || !this.config) return { sent: 0, fallback: 0 };
    this.sending = true;
    let sent = 0;
    let fallback = 0;
    try {
      const all = (ids ? ids.map((id) => this.get(id)) : this.entries(200))
        .filter((e): e is NotionEntry => !!e && (e.status === "pending" || (!!ids && e.status === "fallback")));
      const byDate = new Map<string, NotionEntry[]>();
      for (const e of all.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))) {
        byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
      }
      for (const [date, list] of byDate) {
        for (const e of list) this.save({ ...e, status: "sending" });
        this.changed();
        const edited = edits?.[date]?.trim();
        const r = await this.appendDaily(date, edited || list.map((e) => e.markdown).join("\n"));
        if (!r.ok && edited) this.writeFallback({ ...list[0], markdown: edited });
        for (const e of list) {
          if (r.ok) {
            this.save({ ...e, status: "sent", error: undefined });
            sent++;
          } else {
            if (!edited) this.writeFallback(e);
            this.save({ ...e, status: "fallback", error: r.error });
            fallback++;
          }
        }
        this.setStatus(r.ok, r.ok ? undefined : r.error);
      }
    } finally {
      this.sending = false;
      this.changed();
    }
    return { sent, fallback };
  }

  private async appendDaily(date: string, content: string): Promise<{ ok: boolean; error?: string }> {
    const daily = this.config!.pages.daily;
    const prompt = [
      "너는 노션 일일정리 기록 도우미다. 아래 절차만 정확히 따른다. 제목 검색(notion-search)은 쓰지 않는다.",
      LOAD(WRITE_TOOLS),
      `1. notion-fetch로 일일정리 페이지 ${daily} 를 읽는다.`,
      `2. 그 하위 페이지 중 제목이 정확히 "${date}"인 페이지가 있으면, 그 페이지에 notion-update-page를 command "insert_content", position {"type":"end"} 로 호출해 <내용>을 한 글자도 바꾸지 말고 그대로 추가한다.`,
      "   기존 내용은 절대 수정·삭제하지 않는다 (update_content, replace_content 금지).",
      `3. 없으면 notion-create-pages로 parent {"type":"page_id","page_id":"${daily}"}, properties {"title":"${date}"}, content = <내용> 으로 새 페이지를 만든다.`,
      "4. 그 밖의 페이지에는 아무것도 쓰지 않는다.",
      '끝나면 JSON 한 줄만 출력한다: {"ok":true,"created":true 또는 false,"page":"페이지 URL"} / 실패하면 {"ok":false,"error":"이유"}',
      "<내용>",
      content,
      "</내용>",
    ].join("\n");
    const r = await runClaude(this.oneshot, { prompt, model: MODEL, maxTurns: 8, tools: WRITE_TOOLS, timeoutMs: 300_000 });
    const j = json<{ ok?: boolean; error?: string }>(r.text);
    if (r.ok && j?.ok) return { ok: true };
    return { ok: false, error: j?.error ?? r.error ?? "노션 응답을 해석할 수 없음" };
  }

  /** Notion unreachable: keep the entry next to the project (team rule), the user sends it later. */
  private writeFallback(e: NotionEntry) {
    const f = this.floors.get(e.floor);
    if (!f || !fs.existsSync(f.cwd)) return;
    const file = path.join(f.cwd, FALLBACK_FILE);
    const header = `# ${isoWeek(new Date(`${e.date}T12:00:00`).getTime())} · ${e.projectNo}. ${e.short}`;
    const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (existing.includes(e.markdown.split("\n")[0])) return; // already written once
    const block = (existing.includes(header) ? "" : `${existing ? "\n" : ""}${header}\n`) + `\n${e.markdown}\n`;
    fs.appendFileSync(file, block);
  }

  private setStatus(connected: boolean, error?: string) {
    this.store.setSetting("notion-status", JSON.stringify({ connected, at: Date.now(), error }));
  }

  /** Is the Notion connector usable from this PC's account? (reads the owner page, writes nothing) */
  async check(): Promise<NotionView> {
    this.config = loadConfig(); // picks up a freshly edited ~/.ai-office/notion.json without a restart
    if (!this.config) {
      this.setStatus(false, `노션 설정 없음: ai-office notion init 후 ${NOTION_CONFIG} 편집`);
      return this.view();
    }
    const prompt = [LOAD(TOOLS), `notion-fetch로 노션 페이지 ${this.config.pages.owner} 를 읽고, 그 페이지 제목만 JSON으로 출력한다: {"title":"..."} / 읽을 수 없으면 {"error":"이유"}`].join("\n");
    const r = await runClaude(this.oneshot, { prompt, model: MODEL, maxTurns: 4, tools: TOOLS });
    const j = json<{ title?: string; error?: string }>(r.text);
    this.setStatus(!!(r.ok && j?.title), j?.title ? undefined : (j?.error ?? r.error ?? "노션 커넥터 응답 없음"));
    this.changed();
    return this.view();
  }

  /** This week's (and next week's) 주간보고 section of a floor's project, verbatim; cached for an hour. */
  async weekly(floorKey: string, force = false): Promise<{ week: string; project: NotionProject | null; text: string | null; missing?: boolean; error?: string }> {
    const week = isoWeek(Date.now());
    const p = this.projectOf(floorKey);
    if (!p || !this.config) return { week, project: p, text: null };
    const key = `${week}:${p.no}`;
    const hit = this.weeklyCache.get(key);
    if (!force && hit && Date.now() - hit.at < WEEKLY_TTL_MS) return { week, project: p, text: hit.text };
    const prompt = [
      "너는 노션 주간보고를 읽기만 하는 도우미다. 어떤 페이지도 수정하지 않는다. 제목 검색은 쓰지 않는다.",
      LOAD(TOOLS),
      `1. notion-fetch로 주간보고 페이지 ${this.config.pages.weekly} 를 읽고, 하위 페이지 중 제목이 "${week}"로 시작하는 페이지를 찾는다. 없으면 정확히 NO_WEEK_PAGE 만 출력하고 끝낸다.`,
      `2. 그 페이지를 notion-fetch로 읽는다. "## 이번주 진행 내용" 아래와 "## 다음주 진행 내용" 아래에서 프로젝트 "${p.no}. ${p.name}" (축약명 ${p.short}) 섹션을 찾는다. 번호가 달라도 이름이 같으면 같은 프로젝트다. 섹션은 그 ### 제목부터 다음 ### 또는 ## 제목 전까지다.`,
      "3. 아래 형식으로 원문 그대로 출력한다. 요약하거나 고치지 않는다. 체크박스([ ], [x])와 상태 라벨은 그대로 둔다. <video>, <embed>, 이미지 줄은 뺀다. 섹션이 없으면 (없음)이라고 쓴다.",
      "=== 이번주 ===",
      "(섹션 원문)",
      "=== 다음주 ===",
      "(섹션 원문)",
    ].join("\n");
    const r = await runClaude(this.oneshot, { prompt, model: MODEL, maxTurns: 6, tools: TOOLS });
    if (!r.ok || !r.text) return { week, project: p, text: null, error: r.error ?? "노션 응답 없음" };
    if (r.text.includes("NO_WEEK_PAGE")) return { week, project: p, text: null, missing: true };
    const text = r.text.slice(Math.max(0, r.text.indexOf("=== 이번주"))).trim();
    this.weeklyCache.set(key, { at: Date.now(), text });
    return { week, project: p, text };
  }
}
