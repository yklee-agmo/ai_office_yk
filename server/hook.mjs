#!/usr/bin/env node
// Claude Code hook -> AI Office. Registered for every hook event by `npm run hooks:install`.
// Reads the hook JSON from stdin and forwards it to the local Office Node server.
// Must never get in Claude's way: no stdout, always exit 0, gives up after a short timeout.
import http from "node:http";

const PORT = Number(process.env.AI_OFFICE_PORT ?? 4848);
const TIMEOUT_MS = 800;

let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (body += c));
process.stdin.on("end", () => {
  if (!body.trim()) process.exit(0);
  try {
    // which Claude account (config dir) this session runs on
    const payload = JSON.parse(body);
    payload.office_config_dir = process.env.CLAUDE_CONFIG_DIR ?? null;
    body = JSON.stringify(payload);
  } catch {
    // forward as is
  }
  const req = http.request(
    { host: "127.0.0.1", port: PORT, path: "/api/hook", method: "POST", timeout: TIMEOUT_MS,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
    (res) => { res.resume(); res.on("end", () => process.exit(0)); },
  );
  req.on("timeout", () => { req.destroy(); process.exit(0); });
  req.on("error", () => process.exit(0));
  req.end(body);
});
setTimeout(() => process.exit(0), TIMEOUT_MS * 2).unref();
