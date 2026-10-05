// One-shot `claude -p` call for background jobs (memory summaries, Notion records).
// Runs with AI_OFFICE_INTERNAL=1 so the Office hooks ignore it, on an account that is not rate limited.
import { spawn } from "node:child_process";
import type { Accounts } from "./accounts.ts";

export interface OneShot {
  accounts: Accounts;
  home: string;
  claude?: string[];
}

export interface OneShotResult {
  ok: boolean;
  text: string | null;
  error?: string;
}

export function runClaude(
  deps: OneShot,
  opts: { prompt: string; stdin?: string; model?: string; maxTurns?: number; tools?: string[]; timeoutMs?: number },
): Promise<OneShotResult> {
  const account = deps.accounts.pickAvailable();
  if (!account) return Promise.resolve({ ok: false, text: null, error: "사용 가능한 Claude 계정이 없음 (모두 한도)" });
  const env: NodeJS.ProcessEnv = { ...process.env, AI_OFFICE_INTERNAL: "1" };
  const dir = deps.accounts.configDir(account);
  if (dir) env.CLAUDE_CONFIG_DIR = dir;
  else delete env.CLAUDE_CONFIG_DIR;
  const [cmd, ...pre] = deps.claude ?? [process.env.AI_OFFICE_CLAUDE ?? "claude"];
  const args = [...pre, "-p", "--model", opts.model ?? "haiku", "--output-format", "json", "--max-turns", String(opts.maxTurns ?? 1)];
  // --allowedTools is variadic, so the prompt goes in on stdin rather than as the last argument
  if (opts.tools?.length) args.push("--allowedTools", opts.tools.join(","));
  const input = opts.stdin === undefined ? opts.prompt : `${opts.prompt}\n\n${opts.stdin}`;
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: deps.home, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? 180_000);
    child.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
    child.stderr.setEncoding("utf8").on("data", (c: string) => (err += c));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, text: null, error: String(e) });
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out) as { result?: string; is_error?: boolean };
        resolve(j.is_error ? { ok: false, text: j.result ?? null, error: j.result ?? "claude error" } : { ok: true, text: j.result ?? "" });
      } catch {
        resolve(out ? { ok: true, text: out } : { ok: false, text: null, error: err.trim().slice(-300) || "claude 응답 없음" });
      }
    });
    child.stdin.end(input);
  });
}
