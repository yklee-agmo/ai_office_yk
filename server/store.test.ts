import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionView } from "../shared/types.ts";
import { Store } from "./store.ts";
import { SearchIndex } from "./transcripts.ts";

const DAY = 24 * 60 * 60_000;
const NOW = new Date(2026, 9, 6).getTime();

const session = (id: string, updatedAt: number): SessionView => ({
  id, name: "보리", roman: "bori", color: 0x88cc77, project: "farm", cwd: "/tmp/farm", floor: "f1",
  state: "ended", zone: "outdoor", level: 1, activeMs: 0, toolCalls: 0, tool: null, bubble: null,
  apprentices: [], startedAt: updatedAt, updatedAt, levelUpAt: null,
});

/** memory_fts rows are written by SearchIndex; tests put them in directly to control their age */
function indexMessage(store: Store, sessionId: string, ts: number, text: string) {
  store.raw.prepare("INSERT INTO memory_fts(text, session_id, floor, role, ts, name, kind, ref) " +
    "VALUES (?, ?, 'f1', 'user', ?, '보리', 'message', NULL)").run(text, sessionId, ts);
  store.raw.prepare("INSERT OR REPLACE INTO transcript_offsets(session_id, path, offset) VALUES (?, '/tmp/t.jsonl', 10)")
    .run(sessionId);
}

test("prune forgets old sessions, events and everything hanging off them", () => {
  const store = new Store(":memory:");
  try {
    store.raw.exec("CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, key TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL)");
    store.raw.exec("CREATE TABLE IF NOT EXISTS notion_queue (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL)");
    new SearchIndex(store.raw);

    store.saveSession(session("old", NOW - 40 * DAY));
    store.saveSession(session("recent", NOW - 2 * DAY));
    store.logEvent("old", "Stop", null, null, NOW - 40 * DAY);
    store.logEvent("recent", "Stop", null, null, NOW - 2 * DAY);
    store.setSetting("summary-offset:old", "500");
    store.setSetting("summary-offset:recent", "700");
    store.setSetting("alert-active:limit:main", JSON.stringify({ since: NOW - 40 * DAY }));
    store.setSetting("alert-active:limit:second", JSON.stringify({ since: NOW - 1 * DAY }));
    store.setSetting("notion-mode", "confirm"); // plain settings are never touched
    store.raw.prepare("INSERT INTO alerts(id, key, ts, data) VALUES ('a1', 'k', ?, '{}')").run(NOW - 40 * DAY);
    store.raw.prepare("INSERT INTO alerts(id, key, ts, data) VALUES ('a2', 'k', ?, '{}')").run(NOW - 1 * DAY);
    store.raw.prepare("INSERT INTO notion_queue(id, created_at, status, data) VALUES ('n1', ?, 'sent', '{}')").run(NOW - 40 * DAY);
    store.raw.prepare("INSERT INTO notion_queue(id, created_at, status, data) VALUES ('n2', ?, 'pending', '{}')").run(NOW - 40 * DAY);

    const c = store.prune(30, NOW);
    assert.equal(c.sessions, 1);
    assert.equal(c.events, 1);
    assert.equal(c.summaryOffsets, 1);
    assert.equal(c.alerts, 1);
    assert.equal(c.notionEntries, 1); // the pending record waits for the user
    assert.equal(store.loadSession("old"), undefined);
    assert.ok(store.loadSession("recent"));
    assert.equal(store.getSetting("summary-offset:old"), null);
    assert.equal(store.getSetting("summary-offset:recent"), "700");
    assert.equal(store.getSetting("alert-active:limit:main"), null);
    assert.ok(store.getSetting("alert-active:limit:second"));
    assert.equal(store.getSetting("notion-mode"), "confirm");
  } finally {
    store.raw.close();
  }
});

test("the search index is pruned per session, together with its read offset", () => {
  const store = new Store(":memory:");
  try {
    new SearchIndex(store.raw);
    indexMessage(store, "ancient", NOW - 200 * DAY, "옛날 대화");
    indexMessage(store, "long-runner", NOW - 200 * DAY, "오래된 첫 메시지");
    indexMessage(store, "long-runner", NOW - 1 * DAY, "어제 쓴 메시지");

    const c = store.prune(30, NOW);
    assert.equal(c.messages, 1);
    const left = store.raw.prepare("SELECT session_id FROM memory_fts WHERE kind = 'message'").all() as { session_id: string }[];
    assert.deepEqual([...new Set(left.map((r) => r.session_id))], ["long-runner"]);
    // a session still being written to keeps its offset: dropping it would index the transcript twice
    const offsets = store.raw.prepare("SELECT session_id FROM transcript_offsets").all() as { session_id: string }[];
    assert.deepEqual(offsets.map((r) => r.session_id), ["long-runner"]);
    // messages younger than 90 days stay even when their session row is long gone
    assert.equal(store.prune(30, NOW).messages, 0);
  } finally {
    store.raw.close();
  }
});

test("prune runs before the other modules made their tables", () => {
  const store = new Store(":memory:");
  try {
    store.saveSession(session("old", NOW - 40 * DAY));
    const c = store.prune(30, NOW); // no memory_fts / alerts / notion_queue yet
    assert.equal(c.sessions, 1);
    assert.equal(c.messages, 0);
  } finally {
    store.raw.close();
  }
});

test("compact folds the WAL in and only rebuilds the file when it is worth it", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "office-store-"));
  const file = path.join(tmp, "office.db");
  try {
    const store = new Store(file);
    store.raw.exec("BEGIN");
    for (let i = 0; i < 4000; i++) store.logEvent(`s${i}`, "PreToolUse", "Bash", "/tmp/farm", NOW - 40 * DAY);
    store.raw.exec("COMMIT");
    assert.ok(store.compact().freedBytes >= 0);
    assert.ok(fs.statSync(`${file}-wal`).size < 1024, "a truncating checkpoint empties the WAL file");

    store.prune(30, NOW);
    const big = store.compact(1024);
    assert.equal(big.vacuumed, true);
    assert.equal(store.compact(1024).vacuumed, false); // nothing left to reclaim
    store.raw.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
