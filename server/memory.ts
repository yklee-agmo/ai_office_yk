// Long-term memory (docs/SPEC.md 4.4): when a session goes quiet, the new part of its transcript is
// summarized by a cheap model. Summaries go to SQLite (per PC), to <project>/.office/history/*.jsonl
// (travels with the project repo) and are rendered into <project>/.office/memory.md, which the
// SessionStart hook (server/memory-hook.mjs) puts into every new session's context.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MemorySummary, SessionView } from "../shared/types.ts";
import type { Accounts } from "./accounts.ts";
import type { Floors } from "./floors.ts";
import { runClaude } from "./oneshot.ts";
import type { Store } from "./store.ts";
import { readTranscript, toDigest } from "./transcripts.ts";
import type { SearchIndex } from "./transcripts.ts";

const QUIET_MS = Number(process.env.AI_OFFICE_SUMMARY_DELAY_MS ?? 3 * 60_000);
const MIN_MESSAGES = 4;
const MODEL = process.env.AI_OFFICE_SUMMARY_MODEL ?? "haiku";
const MANUAL_HEADING = "## 직접 메모";
/** headings renderMemory writes itself: anything under them is rebuilt, never carried over */
const GENERATED_HEADINGS = ["## 남은 일", "## 결정사항", "## 주의점", "## 최근 작업", MANUAL_HEADING];
const MANUAL_DEFAULT = "(팀이 직접 남기는 메모. 이 섹션은 자동 정리 때도 그대로 유지됩니다.)\n";
const RECENT = 8;

const INSTRUCTION = `아래(표준 입력)는 Claude Code 작업 대화의 일부입니다. 이 프로젝트를 나중에 이어서 작업할 사람을 위한 장기 기억으로 요약하세요.
JSON 하나만 출력하세요 (설명, 코드블록 금지):
{"title": "40자 이내 한 줄 제목", "decisions": [], "progress": [], "todo": [], "notes": []}
- decisions: 확정된 설계/선택과 그 이유, progress: 이번에 끝낸 일, todo: 남은 일, notes: 주의점·함정·환경 정보
- 각 배열 최대 5개, 항목은 한국어 한 문장, 파일·명령 이름은 그대로
- 토큰, 비밀번호, API 키 같은 비밀값은 절대 쓰지 마세요`;

/** mask things that look like secrets before they land in a file */
export function redact(text: string): string {
  return text
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[비밀값]")
    .replace(/\bsk-(ant-)?[A-Za-z0-9_-]{16,}\b/g, "[비밀값]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[비밀값]")
    .replace(/\bxox[bp]-[A-Za-z0-9-]{10,}\b/g, "[비밀값]")
    .replace(/((?:api[_-]?key|secret|password|token)\s*[:=]\s*)["']?[^\s"']{8,}/gi, "$1[비밀값]");
}

/** first {...} block of a model answer */
export function parseSummaryJson(text: string): Pick<MemorySummary, "title" | "decisions" | "progress" | "todo" | "notes"> | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => redact(String(x)).trim()).filter(Boolean).slice(0, 5) : []);
    const title = redact(String(j.title ?? "")).trim().slice(0, 60);
    if (!title) return null;
    return { title, decisions: list(j.decisions), progress: list(j.progress), todo: list(j.todo), notes: list(j.notes) };
  } catch {
    return null;
  }
}

const day = (ts: number) => {
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * The hand-written notes of an existing memory.md: what follows the "## 직접 메모" heading line, up to the
 * next generated heading. Both limits matter. The heading is matched as a whole line, so the mention of it
 * in the file's own header is not mistaken for the section; and cutting at the next generated heading drops
 * the nesting an older template left behind (it ended its header with the heading text, so every rewrite
 * kept the whole previous file as "manual notes" - a file that grew a copy of itself each time).
 */
export function manualSection(existing: string | null): string | null {
  if (!existing) return null;
  const lines = existing.split("\n");
  const at = lines.findIndex((l) => l.trim() === MANUAL_HEADING);
  if (at < 0) return null;
  const tail = lines.slice(at + 1);
  const end = tail.findIndex((l) => GENERATED_HEADINGS.includes(l.trim()));
  return (end < 0 ? tail : tail.slice(0, end)).join("\n").replace(/^\s*\n/, "");
}

/** memory.md from the newest summaries; the "직접 메모" section of the existing file is kept as is. */
export function renderMemory(project: string, summaries: MemorySummary[], existing: string | null): string {
  const recent = summaries.slice(0, RECENT);
  const uniq = (items: string[]) => [...new Set(items)];
  const todo = uniq(recent.slice(0, 3).flatMap((s) => s.todo)).slice(0, 10);
  const decisions = recent.flatMap((s) => s.decisions.map((d) => `${day(s.to)} ${s.name}: ${d}`)).slice(0, 15);
  const notes = uniq(recent.flatMap((s) => s.notes)).slice(0, 10);
  const work = recent.map((s) => `- ${day(s.to)} ${s.name} — **${s.title}**${s.progress.length ? `: ${s.progress.join(" / ")}` : ""}`);
  const manual = manualSection(existing) ?? MANUAL_DEFAULT;
  const list = (items: string[]) => (items.length ? items.map((x) => `- ${x}`).join("\n") : "- (아직 없음)");
  return [
    `# 프로젝트 기억 — ${project}`,
    "",
    "> AI Office가 세션이 끝날 때마다 자동으로 정리합니다 (최근 세션 요약 기반).",
    `> 아래 "${MANUAL_HEADING.slice(3)}"만 손으로 고치세요. 나머지는 다시 생성됩니다.`,
    "",
    "## 남은 일",
    list(todo),
    "",
    "## 결정사항",
    list(decisions),
    "",
    "## 주의점",
    list(notes),
    "",
    "## 최근 작업",
    work.length ? work.join("\n") : "- (아직 없음)",
    "",
    MANUAL_HEADING,
    manual.trimEnd(),
    "",
  ].join("\n");
}

export class Memory {
  private store: Store;
  private accounts: Accounts;
  private floors: Floors;
  private index: SearchIndex | null;
  private claude: string[] | undefined;
  private home: string;
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Set<string>();
  /** summaries became available (floor key) */
  onSummary?: (s: MemorySummary) => void;

  constructor(deps: { store: Store; accounts: Accounts; floors: Floors; index?: SearchIndex | null; home: string; claude?: string[] }) {
    this.store = deps.store;
    this.accounts = deps.accounts;
    this.floors = deps.floors;
    this.index = deps.index ?? null;
    this.home = deps.home;
    this.claude = deps.claude;
  }

  /** Summarize after the session has been quiet for a while (a new prompt postpones it). */
  schedule(s: SessionView, delay = QUIET_MS) {
    const t = this.timers.get(s.id);
    if (t) clearTimeout(t);
    this.timers.set(s.id, setTimeout(() => {
      this.timers.delete(s.id);
      void this.summarize(s.id).catch((e) => console.warn(`[ai-office] summary failed for ${s.id}: ${e}`));
    }, delay));
  }

  cancel(id: string) {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  /** project root on this PC for a floor */
  private root(floor: string): string | null {
    const f = this.floors.get(floor);
    return f && f.number > 0 && fs.existsSync(f.cwd) ? f.cwd : null;
  }

  private sessionOf: (id: string) => SessionView | undefined = () => undefined;
  setSessionLookup(fn: (id: string) => SessionView | undefined) {
    this.sessionOf = fn;
  }

  async summarize(id: string): Promise<MemorySummary | null> {
    const s = this.sessionOf(id);
    if (!s?.transcript || !fs.existsSync(s.transcript) || this.running.has(id)) return null;
    const root = this.root(s.floor);
    if (!root) return null;
    this.running.add(id);
    try {
      const key = `summary-offset:${id}`;
      const offset = Number(this.store.getSetting(key) ?? 0);
      const { messages, offset: end } = readTranscript(s.transcript, offset);
      if (messages.length < MIN_MESSAGES || !messages.some((m) => m.role === "user")) return null;
      const answer = await this.ask(toDigest(messages));
      const parsed = answer ? parseSummaryJson(answer) : null;
      if (!parsed) return null;
      const summary: MemorySummary = {
        id: crypto.randomUUID(), sessionId: id, floor: s.floor, project: s.project, name: s.name,
        from: messages[0].ts, to: messages[messages.length - 1].ts, ...parsed, createdAt: Date.now(),
      };
      this.store.saveSummary(summary);
      this.store.setSetting(key, String(end));
      this.appendHistory(root, summary);
      this.writeMemory(s.floor);
      this.index?.indexSummary(summary.id, id, s.floor, s.name, summary.to, summaryText(summary));
      this.onSummary?.(summary);
      return summary;
    } finally {
      this.running.delete(id);
    }
  }

  /** cheap one-shot model call; the transcript digest goes in on stdin */
  private async ask(digest: string): Promise<string | null> {
    const r = await runClaude({ accounts: this.accounts, home: this.home, claude: this.claude }, { prompt: INSTRUCTION, stdin: digest, model: MODEL });
    return r.ok ? r.text : null;
  }

  private appendHistory(root: string, m: MemorySummary) {
    const dir = path.join(root, ".office", "history");
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date(m.createdAt);
    const file = path.join(dir, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}.jsonl`);
    fs.appendFileSync(file, JSON.stringify(m) + "\n");
  }

  /** (re)write <project>/.office/memory.md for a floor */
  writeMemory(floor: string) {
    const root = this.root(floor);
    if (!root) return;
    const file = path.join(root, ".office", "memory.md");
    const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    const name = this.floors.get(floor)?.name ?? path.basename(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, renderMemory(name, this.store.summaries(floor), existing));
  }

  /** New PC / fresh DB: load the summaries that came with the project repo (.office/history). */
  importHistory(floor: string): number {
    const root = this.root(floor);
    if (!root) return 0;
    const dir = path.join(root, ".office", "history");
    if (!fs.existsSync(dir)) return 0;
    let n = 0;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort()) {
      for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const m = JSON.parse(line) as MemorySummary;
          if (!m.id || !m.title) continue;
          m.floor = floor; // the same project may have another path-based key on this PC
          if (this.store.saveSummary(m)) {
            this.index?.indexSummary(m.id, m.sessionId, floor, m.name, m.to, summaryText(m));
            n++;
          }
        } catch {
          // skip broken lines
        }
      }
    }
    return n;
  }
}

export function summaryText(m: MemorySummary): string {
  return [m.title, ...m.decisions, ...m.progress, ...m.todo, ...m.notes].join("\n");
}
