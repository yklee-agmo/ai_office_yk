// Local SQLite (per PC cache, see docs/SPEC.md 3.1): sessions + raw hook event log.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SessionView } from "../shared/types.ts";

export const OFFICE_HOME = process.env.AI_OFFICE_HOME ?? path.join(os.homedir(), ".ai-office");
const RESTORE_WINDOW_MS = 12 * 60 * 60_000;

export class Store {
  private db: DatabaseSync;

  constructor(file = path.join(OFFICE_HOME, "office.db")) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, event TEXT NOT NULL,
        tool TEXT, cwd TEXT, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id, ts);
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

  /** Sessions that were alive recently (server restart keeps the office populated). */
  restore(now = Date.now()): SessionView[] {
    const rows = this.db.prepare("SELECT data FROM sessions WHERE updated_at > ?")
      .all(now - RESTORE_WINDOW_MS) as { data: string }[];
    return rows
      .map((r) => JSON.parse(r.data) as SessionView)
      .filter((s) => s.state !== "ended")
      .map((s) => ({ ...s, apprentices: [], levelUpAt: null }));
  }
}
