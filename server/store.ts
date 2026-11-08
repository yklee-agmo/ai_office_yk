// Local SQLite (per PC cache, see docs/SPEC.md 3.1): sessions + raw hook event log.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FloorView, MemorySummary, SessionView } from "../shared/types.ts";

export const OFFICE_HOME = process.env.AI_OFFICE_HOME ?? path.join(os.homedir(), ".ai-office");
const RESTORE_WINDOW_MS = 12 * 60 * 60_000;
/** indexed transcript messages are kept longer than the session rows: searching old work is the point */
const MESSAGE_DAYS = 90;
/** VACUUM only when this much space would come back (it blocks: node:sqlite is synchronous) */
const VACUUM_MIN_BYTES = 8 * 1024 * 1024;
/** the WAL file is truncated back to this after a checkpoint instead of staying at its high-water mark */
const WAL_LIMIT_BYTES = 8 * 1024 * 1024;

export interface PruneCounts {
  sessions: number; events: number; messages: number; summaryOffsets: number; alerts: number; notionEntries: number;
}

export class Store {
  private db: DatabaseSync;

  constructor(file = path.join(OFFICE_HOME, "office.db")) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA journal_size_limit = ${WAL_LIMIT_BYTES};
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, event TEXT NOT NULL,
        tool TEXT, cwd TEXT, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id, ts);
      CREATE TABLE IF NOT EXISTS managed (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS summaries (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, floor TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS summaries_floor ON summaries(floor, created_at);
      CREATE TABLE IF NOT EXISTS floors (
        key TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL, number INTEGER NOT NULL);
    `);
  }

  saveSession(s: SessionView) {
    this.db.prepare("INSERT INTO sessions(id, data, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .run(s.id, JSON.stringify(s), s.updatedAt);
  }

  deleteSession(id: string) {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  logEvent(sessionId: string, event: string, tool: string | null, cwd: string | null, ts: number) {
    this.db.prepare("INSERT INTO events(session_id, event, tool, cwd, ts) VALUES (?, ?, ?, ?, ?)")
      .run(sessionId, event, tool, cwd, ts);
  }

  saveFloor(f: FloorView) {
    this.db.prepare("INSERT OR REPLACE INTO floors(key, name, cwd, number) VALUES (?, ?, ?, ?)")
      .run(f.key, f.name, f.cwd, f.number);
  }

  deleteFloor(key: string) {
    this.db.prepare("DELETE FROM floors WHERE key = ?").run(key);
  }

  /** floor key -> last time one of its sessions was heard from (floor sweeping) */
  floorActivity(): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of this.db.prepare("SELECT data, updated_at FROM sessions").all() as { data: string; updated_at: number }[]) {
      try {
        const floor = (JSON.parse(r.data) as SessionView).floor;
        if (floor) out.set(floor, Math.max(out.get(floor) ?? 0, r.updated_at));
      } catch { /* a half-written row: it only moves the sweep earlier */ }
    }
    return out;
  }

  /** floors that left a summary behind (their memory is worth keeping) */
  floorsWithSummaries(): Set<string> {
    return new Set((this.db.prepare("SELECT DISTINCT floor FROM summaries").all() as { floor: string }[]).map((r) => r.floor));
  }

  loadFloors(): FloorView[] {
    return this.db.prepare("SELECT key, name, cwd, number FROM floors ORDER BY number").all() as unknown as FloorView[];
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string) {
    this.db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)").run(key, value);
  }

  /** true when the summary was new */
  saveSummary(m: MemorySummary): boolean {
    const r = this.db.prepare("INSERT OR IGNORE INTO summaries(id, session_id, floor, data, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(m.id, m.sessionId, m.floor, JSON.stringify(m), m.createdAt);
    return Number(r.changes) > 0;
  }

  summaries(floor: string, limit = 50): MemorySummary[] {
    return (this.db.prepare("SELECT data FROM summaries WHERE floor = ? ORDER BY created_at DESC LIMIT ?")
      .all(floor, limit) as { data: string }[]).map((r) => JSON.parse(r.data) as MemorySummary);
  }

  /** raw handle for modules that keep their own tables (search index) */
  get raw() {
    return this.db;
  }

  /** Web-launched session metadata (worktree, branch, mode) - survives server restarts. */
  saveManaged(m: { id: string }) {
    this.db.prepare("INSERT OR REPLACE INTO managed(id, data) VALUES (?, ?)").run(m.id, JSON.stringify(m));
  }

  loadManaged(): { id: string }[] {
    return (this.db.prepare("SELECT data FROM managed").all() as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  /** Recent hook events of a session, newest first (detail panel timeline). */
  events(sessionId: string, limit = 30): { event: string; tool: string | null; ts: number }[] {
    return this.db.prepare("SELECT event, tool, ts FROM events WHERE session_id = ? ORDER BY ts DESC, id DESC LIMIT ?")
      .all(sessionId, limit) as { event: string; tool: string | null; ts: number }[];
  }

  /** 기간 안의 모든 hook 이벤트 (그래프 탭: 세션별 상태 구간을 만듭니다) */
  eventsBetween(from: number, to: number, limit = 50_000): { id: string; event: string; tool: string | null; ts: number }[] {
    return this.db.prepare(
      "SELECT session_id AS id, event, tool, ts FROM events WHERE ts >= ? AND ts <= ? ORDER BY ts ASC, id ASC LIMIT ?",
    ).all(from, to, limit) as { id: string; event: string; tool: string | null; ts: number }[];
  }

  /** Sessions that were alive recently (server restart keeps the office populated). */
  /** Any earlier record of a session (also ended / old ones): a resumed session keeps its farmer and XP. */
  loadSession(id: string): SessionView | undefined {
    const row = this.db.prepare("SELECT data FROM sessions WHERE id = ?").get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as SessionView) : undefined;
  }

  /** tables other modules own (search index, alerts, Notion queue) exist only after they are constructed */
  private has(table: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(table);
  }

  /**
   * Forget what nobody needs any more. Sessions, their events and the bookkeeping that hangs off them go
   * after `days`; indexed transcript messages live longer (MESSAGE_DAYS) because searching old work is the
   * whole point of the index. Without this the search index grows forever - see docs/SPEC.md 3.1.
   */
  prune(days = 30, now = Date.now(), messageDays = MESSAGE_DAYS): PruneCounts {
    const dayMs = 24 * 60 * 60_000;
    const before = now - days * dayMs;
    const n = (r: { changes: number | bigint }) => Number(r.changes);

    // the sessions that go: their summary offset goes with them (a resume starts a fresh summary)
    const gone = (this.db.prepare("SELECT id FROM sessions WHERE updated_at < ?").all(before) as { id: string }[])
      .map((r) => r.id);
    const counts: PruneCounts = {
      sessions: n(this.db.prepare("DELETE FROM sessions WHERE updated_at < ?").run(before)),
      events: n(this.db.prepare("DELETE FROM events WHERE ts < ?").run(before)),
      messages: 0, summaryOffsets: 0, alerts: 0, notionEntries: 0,
    };
    const dropSetting = this.db.prepare("DELETE FROM settings WHERE key = ?");
    for (const id of gone) counts.summaryOffsets += n(dropSetting.run(`summary-offset:${id}`));

    // Indexed messages go per session, never per row: dropping a session's messages and its read offset
    // together is what keeps the two consistent (a half-pruned session would be indexed twice).
    if (this.has("memory_fts") && this.has("transcript_offsets")) {
      const stale = (this.db.prepare(
        "SELECT session_id FROM memory_fts WHERE kind = 'message' GROUP BY session_id HAVING MAX(ts) < ?")
        .all(now - messageDays * dayMs) as { session_id: string }[]).map((r) => r.session_id);
      const dropMessages = this.db.prepare("DELETE FROM memory_fts WHERE session_id = ? AND kind = 'message'");
      const dropOffset = this.db.prepare("DELETE FROM transcript_offsets WHERE session_id = ?");
      for (const id of stale) {
        counts.messages += n(dropMessages.run(id));
        dropOffset.run(id);
      }
    }

    // mailed alerts, and the "this problem is already known" markers behind them
    if (this.has("alerts")) counts.alerts = n(this.db.prepare("DELETE FROM alerts WHERE ts < ?").run(before));
    for (const r of this.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'alert-active:%'")
      .all() as { key: string; value: string }[]) {
      let since = 0;
      try { since = Number((JSON.parse(r.value) as { since?: number } | null)?.since ?? 0); } catch { /* broken row: drop it */ }
      if (since < before) dropSetting.run(r.key);
    }

    // Notion records that reached their final state (still-pending ones wait for the user)
    if (this.has("notion_queue")) {
      counts.notionEntries = n(this.db.prepare(
        "DELETE FROM notion_queue WHERE created_at < ? AND status IN ('sent', 'skipped')").run(before));
    }
    return counts;
  }

  /**
   * Give the freed space back: fold the WAL into the database file, then rebuild it when enough pages are
   * free. VACUUM blocks the server (node:sqlite is synchronous), so it only runs when it is worth it.
   */
  compact(minFreeBytes = VACUUM_MIN_BYTES): { vacuumed: boolean; freedBytes: number } {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const one = (pragma: string) => Number(Object.values(this.db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0] ?? 0);
    const freedBytes = one("freelist_count") * one("page_size");
    if (freedBytes < minFreeBytes) return { vacuumed: false, freedBytes };
    this.db.exec("VACUUM");
    return { vacuumed: true, freedBytes };
  }

  restore(now = Date.now()): SessionView[] {
    const rows = this.db.prepare("SELECT data FROM sessions WHERE updated_at > ?")
      .all(now - RESTORE_WINDOW_MS) as { data: string }[];
    return rows
      .map((r) => JSON.parse(r.data) as SessionView)
      .filter((s) => s.state !== "ended")
      .map((s) => ({ ...s, floor: s.floor ?? "", apprentices: [], levelUpAt: null }));
  }
}
