// Claude Code transcript reader + FTS5 search index (see docs/SPEC.md 4.4 장기 기억).
// The transcript files stay where Claude Code writes them; we only keep a search index.
//
// Transcript format (one JSON object per line, Claude Code 2.x):
//   type "user"      -> message.content: string | [{type:"text",text} | {type:"tool_result",...} | {type:"image",...}]
//                       flags: isMeta, isSidechain, isCompactSummary; toolUseResult for tool results
//   type "assistant" -> message.id, message.content: [{type:"text"} | {type:"tool_use",name} | {type:"thinking"}]
//                       (one content block per line; consecutive lines share message.id)
//   other types (system, attachment, summary, file-history-snapshot, queue-operation, ai-title,
//   last-prompt, cost-state, mode, ...) are skipped.
import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";

export interface TranscriptMessage { role: "user" | "assistant"; text: string; ts: number; tools: string[] }

interface Block { type?: string; text?: string; name?: string }
interface Line {
  type?: string; timestamp?: string; isMeta?: boolean; isSidechain?: boolean; isCompactSummary?: boolean;
  isApiErrorMessage?: boolean; message?: { id?: string; role?: string; content?: string | Block[] };
}

const NL = 0x0a;

function cleanUserText(s: string): string {
  const t = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (t.startsWith("<local-command-") || t.startsWith("Caveat: The messages below")) return "";
  return t;
}

/** Parse new complete lines starting at byte `offset`; returns messages and the new offset (end of the last complete line). */
export function readTranscript(file: string, offset = 0): { messages: TranscriptMessage[]; offset: number } {
  let buf: Buffer;
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= offset) return { messages: [], offset };
    buf = Buffer.alloc(size - offset);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, offset + got);
      if (n <= 0) break;
      got += n;
    }
    buf = buf.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
  const end = buf.lastIndexOf(NL);
  if (end < 0) return { messages: [], offset };

  const messages: TranscriptMessage[] = [];
  let lastAssistantId: string | undefined;
  for (const raw of buf.subarray(0, end).toString("utf8").split("\n")) {
    if (!raw.trim()) continue;
    let o: Line;
    try { o = JSON.parse(raw) as Line; } catch { continue; }
    if (o.isMeta || o.isSidechain || o.isCompactSummary || o.isApiErrorMessage) continue;
    const content = o.message?.content;
    const ts = (o.timestamp && Date.parse(o.timestamp)) || 0;
    if (o.type === "user") {
      lastAssistantId = undefined;
      const parts = typeof content === "string" ? [content]
        : Array.isArray(content) ? content.filter((b) => b.type === "text").map((b) => b.text ?? "") : [];
      const text = cleanUserText(parts.join("\n"));
      if (text) messages.push({ role: "user", text, ts, tools: [] });
    } else if (o.type === "assistant" && Array.isArray(content)) {
      const text = content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();
      const tools = content.filter((b) => b.type === "tool_use" && b.name).map((b) => b.name as string);
      if (!text && !tools.length) continue;
      const prev = messages[messages.length - 1];
      const id = o.message?.id;
      if (id && id === lastAssistantId && prev?.role === "assistant") {
        if (text) prev.text = prev.text ? `${prev.text}\n${text}` : text;
        prev.tools.push(...tools);
      } else {
        messages.push({ role: "assistant", text, ts, tools });
      }
      lastAssistantId = id;
    }
  }
  return { messages, offset: offset + end + 1 };
}

/** big transcripts: only the tail is searched for the title (it is written again as the session goes on) */
const TITLE_SCAN_BYTES = 8 * 1024 * 1024;

/**
 * Title Claude Code shows for the session: the newest `/rename` ({"type":"custom-title","customTitle"}),
 * else the newest automatic one ({"type":"ai-title","aiTitle"}). null when there is none yet.
 */
export function sessionTitle(file: string | null | undefined): string | null {
  if (!file || !fs.existsSync(file)) return null;
  let text: string;
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, "r");
    try {
      const n = Math.min(size, TITLE_SCAN_BYTES);
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  for (const [type, key] of [["custom-title", "customTitle"], ["ai-title", "aiTitle"]]) {
    const at = text.lastIndexOf(`"type":"${type}"`);
    if (at < 0) continue;
    const start = text.lastIndexOf("\n", at) + 1;
    const end = text.indexOf("\n", at);
    try {
      const v = (JSON.parse(text.slice(start, end < 0 ? undefined : end)) as Record<string, unknown>)[key];
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 80);
    } catch {
      // a half-written last line: try the other kind
    }
  }
  return null;
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, Math.max(0, n - 1)) + "…" : t;
}

/** Compact plain text for summarizing; keeps the newest messages when over maxChars. */
export function toDigest(messages: TranscriptMessage[], maxChars = 12_000, perMessage = 600): string {
  const out: string[] = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const tools = m.tools.length ? `(tools: ${[...new Set(m.tools)].join(", ")})` : "";
    const body = [clip(m.text, perMessage), tools].filter(Boolean).join(" ");
    const line = `[${m.role}] ${body}`;
    const cost = line.length + (out.length ? 1 : 0);
    if (total + cost > maxChars) break;
    out.push(line);
    total += cost;
  }
  return out.reverse().join("\n");
}

export interface SearchHit {
  sessionId: string; floor: string; name: string; role: string; ts: number; snippet: string; kind: "message" | "summary";
}

/** Split free text into FTS terms; 1-char terms dropped. */
function terms(query: string): string[] {
  return [...new Set(query.split(/[\s"'`()*:^{}\[\],.;!?+\-]+/).map((t) => t.trim().toLowerCase()))]
    .filter((t) => [...t].length >= 2);
}

const ftsQuote = (t: string) => `"${t.replace(/"/g, '""')}"`;
const likeEscape = (t: string) => t.replace(/[\\%_]/g, (c) => "\\" + c);

function manualSnippet(text: string, ts: string[]): string {
  const lower = text.toLowerCase();
  const at = Math.max(0, Math.min(...ts.map((t) => { const i = lower.indexOf(t); return i < 0 ? Infinity : i; })));
  const start = Math.max(0, (Number.isFinite(at) ? at : 0) - 30);
  let s = text.slice(start, start + 120).replace(/\s+/g, " ");
  for (const t of ts) s = s.replace(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (m) => `«${m}»`);
  return (start > 0 ? "…" : "") + s + (start + 120 < text.length ? "…" : "");
}

export class SearchIndex {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    // trigram tokenizer: substring match for Korean. Terms shorter than 3 chars cannot use the
    // index, so search() adds a LIKE filter for 2-char terms.
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        text, session_id UNINDEXED, floor UNINDEXED, role UNINDEXED, ts UNINDEXED, name UNINDEXED,
        kind UNINDEXED, ref UNINDEXED, tokenize="trigram");
      CREATE TABLE IF NOT EXISTS transcript_offsets (
        session_id TEXT PRIMARY KEY, path TEXT NOT NULL, offset INTEGER NOT NULL);
    `);
  }

  /** Index everything new in a session's transcript since the last call; returns messages added. */
  indexSession(sessionId: string, floor: string, name: string, transcriptPath: string): number {
    if (!fs.existsSync(transcriptPath)) return 0;
    const row = this.db.prepare("SELECT path, offset FROM transcript_offsets WHERE session_id = ?")
      .get(sessionId) as { path: string; offset: number } | undefined;
    let offset = row && row.path === transcriptPath ? row.offset : 0;
    if (offset > fs.statSync(transcriptPath).size) offset = 0; // file was rewritten
    if (offset === 0 && row) {
      this.db.prepare("DELETE FROM memory_fts WHERE session_id = ? AND kind = 'message'").run(sessionId);
    }
    const r = readTranscript(transcriptPath, offset);
    const ins = this.db.prepare("INSERT INTO memory_fts(text, session_id, floor, role, ts, name, kind, ref) " +
      "VALUES (?, ?, ?, ?, ?, ?, 'message', NULL)");
    this.db.exec("BEGIN");
    try {
      for (const m of r.messages) {
        const text = m.tools.length ? `${m.text}\n(tools: ${m.tools.join(", ")})`.trim() : m.text;
        ins.run(text, sessionId, floor, m.role, m.ts, name);
      }
      this.db.prepare("INSERT OR REPLACE INTO transcript_offsets(session_id, path, offset) VALUES (?, ?, ?)")
        .run(sessionId, transcriptPath, r.offset);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return r.messages.length;
  }

  /** Index (or replace) a summary text so it is searchable. */
  indexSummary(summaryId: string, sessionId: string, floor: string, name: string, ts: number, text: string): void {
    this.db.prepare("DELETE FROM memory_fts WHERE kind = 'summary' AND ref = ?").run(summaryId);
    this.db.prepare("INSERT INTO memory_fts(text, session_id, floor, role, ts, name, kind, ref) " +
      "VALUES (?, ?, ?, 'summary', ?, ?, 'summary', ?)").run(text, sessionId, floor, ts, name, summaryId);
  }

  search(query: string, opts: { floor?: string; limit?: number } = {}): SearchHit[] {
    const ts = terms(query);
    if (!ts.length) return [];
    const long = ts.filter((t) => [...t].length >= 3);
    const short = ts.filter((t) => [...t].length < 3);
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (long.length) { where.push("memory_fts MATCH ?"); args.push(long.map(ftsQuote).join(" ")); }
    for (const t of short) { where.push("text LIKE ? ESCAPE '\\'"); args.push(`%${likeEscape(t)}%`); }
    if (opts.floor) { where.push("floor = ?"); args.push(opts.floor); }
    args.push(opts.limit ?? 20);
    const snippet = long.length ? "snippet(memory_fts, 0, '«', '»', '…', 16)" : "text";
    const order = long.length ? "bm25(memory_fts), ts DESC" : "ts DESC";
    const rows = this.db.prepare(
      `SELECT session_id, floor, name, role, ts, kind, ${snippet} AS snip FROM memory_fts ` +
      `WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`).all(...args) as {
        session_id: string; floor: string; name: string; role: string; ts: number; kind: string; snip: string }[];
    return rows.map((r) => ({
      sessionId: r.session_id, floor: r.floor, name: r.name, role: r.role, ts: Number(r.ts),
      snippet: long.length ? r.snip : manualSnippet(r.snip, short),
      kind: r.kind === "summary" ? "summary" : "message",
    }));
  }
}

/** `a`: the last answer text of the turn (what the user reads); `steps`: the texts written on the way */
export interface Turn { q: string; a: string; steps: string[]; ts: number; tools: string[] }
const TURNS_TAIL_BYTES = 4 * 1024 * 1024;
const ANSWER_MAX = 12_000;

/**
 * Question → answer pairs of a transcript, newest first (only the tail of a big file is read). The answer is
 * every assistant text up to the next question; `tools` are the tools used on the way.
 */
export function readTurns(file: string | null | undefined, limit = 30): Turn[] {
  if (!file || !fs.existsSync(file)) return [];
  const size = fs.statSync(file).size;
  // starting mid-file: the cut first line is not valid JSON and is skipped
  const { messages } = readTranscript(file, Math.max(0, size - TURNS_TAIL_BYTES));
  const out: Turn[] = [];
  for (const m of messages) {
    if (m.role === "user") out.push({ q: m.text, a: "", steps: [], ts: m.ts, tools: [] });
    else if (out.length) {
      const t = out[out.length - 1];
      if (m.text) {
        if (t.a) t.steps.push(t.a);
        t.a = m.text;
      }
      for (const x of m.tools) if (!t.tools.includes(x)) t.tools.push(x);
    }
  }
  const cut = (s: string) => (s.length > ANSWER_MAX ? `${s.slice(0, ANSWER_MAX)}\n\n…(생략)` : s);
  return out.slice(-limit).reverse().map((t) => ({ ...t, a: cut(t.a), steps: t.steps.slice(-20).map((s) => cut(s)) }));
}
