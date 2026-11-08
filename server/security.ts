// The web UI can start `claude` processes, so other websites open in the same browser must not be able
// to call the API: mutating requests need the per-start token (readable only by same-origin pages)
// and an allowed Origin. The hook endpoint only accepts non-browser callers.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";

export class Guard {
  readonly token = crypto.randomBytes(24).toString("hex");
  private origins: Set<string>;

  constructor(port: number, home: string, devPorts: number[] = [5173]) {
    this.origins = new Set(
      [port, ...devPorts].flatMap((p) => [`http://127.0.0.1:${p}`, `http://localhost:${p}`]),
    );
    try {
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, "token"), this.token, { mode: 0o600 });
    } catch {
      // the token file is a convenience for scripts; the server works without it
    }
  }

  private header(req: http.IncomingMessage, name: string): string | undefined {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  }

  /** Browser requests carry Origin / Sec-Fetch-Site; the Claude Code hook (Node) does not. */
  isBrowser(req: http.IncomingMessage): boolean {
    return Boolean(this.header(req, "origin") || this.header(req, "sec-fetch-site"));
  }

  /** Reads (token, state) are fine for same-origin pages and non-browser clients. */
  canRead(req: http.IncomingMessage): boolean {
    const site = this.header(req, "sec-fetch-site");
    const origin = this.header(req, "origin");
    if (origin && !this.origins.has(origin)) return false;
    return !site || site === "same-origin" || site === "none";
  }

  /**
   * WebSocket upgrade (the terminal): browsers can not set headers on a WebSocket, so the token comes
   * in the query string. Same rules otherwise - an allowed Origin and the per-start token.
   */
  canSocket(req: http.IncomingMessage, token: string | null): boolean {
    const origin = this.header(req, "origin");
    if (origin && !this.origins.has(origin)) return false;
    const a = Buffer.from(token ?? "");
    const b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** Writes need an allowed (or absent) Origin and the token header. */
  canWrite(req: http.IncomingMessage): boolean {
    const origin = this.header(req, "origin");
    if (origin && !this.origins.has(origin)) return false;
    const given = this.header(req, "x-office-token") ?? "";
    const a = Buffer.from(given);
    const b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}
