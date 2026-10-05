// Office Node server: receives Claude Code hook events, keeps session state, streams it to the web UI.
//   POST /api/hook     hook payload (from server/hook.mjs)
//   GET  /api/events   Server-Sent Events: snapshot + updates
//   GET  /api/sessions current sessions (JSON)
//   GET  /*            built web UI (web/dist) when present
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerMessage, SessionView } from "../shared/types.ts";
import { Sessions } from "./sessions.ts";
import type { HookPayload } from "./sessions.ts";
import { Store } from "./store.ts";

export const PORT = Number(process.env.AI_OFFICE_PORT ?? 4848);
const HOST = process.env.AI_OFFICE_HOST ?? "127.0.0.1";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "web", "dist");
const MAX_BODY = 1_000_000;

const store = new Store();
const sessions = new Sessions(store.restore());
const clients = new Set<http.ServerResponse>();

function broadcast(msg: ServerMessage) {
  const data = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(data);
}

sessions.onChange((s) => {
  if ("removed" in s) {
    store.deleteSession(s.removed);
    broadcast({ type: "removed", id: s.removed });
  } else {
    store.saveSession(s as SessionView);
    broadcast({ type: "session", session: s as SessionView });
  }
});
setInterval(() => sessions.tick(), 30_000).unref();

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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (req.method === "POST" && url.pathname === "/api/hook") {
      const payload = JSON.parse(await readBody(req)) as HookPayload;
      res.writeHead(204).end();
      const now = Date.now();
      if (payload?.session_id && payload.hook_event_name) {
        store.logEvent(payload.session_id, payload.hook_event_name, payload.tool_name ?? null, payload.cwd ?? null, now);
        sessions.handle(payload, now);
      }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({ type: "snapshot", sessions: sessions.list() } satisfies ServerMessage)}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/sessions") {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify(sessions.list()));
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ ok: true, sessions: sessions.list().length }));
    }
    if (req.method === "GET") return serveStatic(req, res);
    res.writeHead(404).end();
  } catch (err) {
    if (!res.headersSent) res.writeHead(400, { "content-type": "text/plain" });
    res.end(String(err instanceof Error ? err.message : err));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[ai-office] http://${HOST}:${PORT}  (${sessions.list().length} sessions restored)`);
});
