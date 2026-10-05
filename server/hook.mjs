#!/usr/bin/env node
// Claude Code hook -> AI Office. Registered for every hook event by `npm run hooks:install`.
// Reads the hook JSON from stdin and forwards it to the local Office Node server.
// Must never get in Claude's way: no stdout, always exit 0, gives up after a short timeout.
// When the server is not running the event is appended to ~/.ai-office/spool.jsonl and replayed
// by the server when it starts, so activity is not lost while it is down.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.AI_OFFICE_PORT ?? 4848);
const HOME = process.env.AI_OFFICE_HOME ?? path.join(os.homedir(), ".ai-office");
const SPOOL = path.join(HOME, "spool.jsonl");
const SPOOL_MAX = 20 * 1024 * 1024;
const TIMEOUT_MS = 800;

// the server's own helper runs (memory summaries) must not show up as sessions
if (process.env.AI_OFFICE_INTERNAL) process.exit(0);

let body = "";
let done = false;

function spool() {
  try {
    fs.mkdirSync(HOME, { recursive: true });
    if (fs.existsSync(SPOOL) && fs.statSync(SPOOL).size > SPOOL_MAX) return;
    fs.appendFileSync(SPOOL, body.replace(/\r?\n/g, " ") + "\n");
  } catch {
    // never fail the hook
  }
}

function finish(sent) {
  if (done) return;
  done = true;
  if (!sent) spool();
  process.exit(0);
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (body += c));
process.stdin.on("end", () => {
  if (!body.trim()) process.exit(0);
  try {
    const payload = JSON.parse(body);
    // which Claude account (config dir) this session runs on
    payload.office_config_dir = process.env.CLAUDE_CONFIG_DIR ?? null;
    // the claude process of this session: the office checks it is still running (closed windows send no SessionEnd)
    payload.office_pid = Number(process.env.CLAUDE_PID) || null;
    // when it happened + an id, so a replayed / retried event is applied once and in order
    payload.office_ts = Date.now();
    payload.office_eid = crypto.randomUUID();
    body = JSON.stringify(payload);
  } catch {
    // forward as is
  }
  const req = http.request(
    { host: "127.0.0.1", port: PORT, path: "/api/hook", method: "POST", timeout: TIMEOUT_MS,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
    (res) => {
      res.resume();
      res.on("end", () => finish(res.statusCode !== undefined && res.statusCode < 500));
    },
  );
  req.on("timeout", () => {
    req.destroy();
    finish(false);
  });
  req.on("error", () => finish(false));
  req.end(body);
});
setTimeout(() => finish(false), TIMEOUT_MS * 2).unref();
