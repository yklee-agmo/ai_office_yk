#!/usr/bin/env node
// Claude Code SessionStart hook -> project memory. Registered by `npm run hooks:install`
// (synchronous, matcher "startup|resume|clear|compact").
// Prints <project root>/.office/memory.md to stdout; Claude Code adds SessionStart stdout to the
// session context. Must never get in Claude's way: fs only (no network, no child processes),
// any error -> no output, always exit 0.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MAX_CHARS = 12000;
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "memory.mjs").replaceAll("\\", "/");

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const exists = (p) => {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
};
const memoryOf = (root) => path.join(root, ".office", "memory.md");

/** main repo root of a worktree whose `.git` is a file "gitdir: <main>/.git/worktrees/<x>", else null */
function worktreeMainRoot(dir) {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, ".git"), "utf8"));
    if (!m) return null;
    const gitdir = path.resolve(dir, m[1]);
    const parts = gitdir.split(/[\\/]+/);
    const i = parts.lastIndexOf("worktrees");
    if (i < 1 || parts[i - 1] !== ".git") return null;
    return path.dirname(path.resolve(gitdir, "..", "..")); // <main>/.git/worktrees/x -> <main>
  } catch {
    return null;
  }
}

/**
 * Project root for `cwd`: the nearest ancestor containing `.office/memory.md` or `.git`.
 * For a git worktree without its own memory file, the main checkout's memory is used.
 * @returns {{ root: string, file: string } | null} file = memory.md path (may not exist yet)
 */
export function findProject(cwd) {
  let dir = path.resolve(cwd);
  for (;;) {
    if (isFile(memoryOf(dir))) return { root: dir, file: memoryOf(dir) };
    const git = path.join(dir, ".git");
    if (exists(git)) {
      if (isFile(git)) {
        const main = worktreeMainRoot(dir);
        if (main && isFile(memoryOf(main))) return { root: main, file: memoryOf(main) };
      }
      return { root: dir, file: memoryOf(dir) };
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** absolute path of the project's existing .office/memory.md, or null */
export function findMemoryFile(cwd) {
  const p = findProject(cwd);
  return p && isFile(p.file) ? p.file : null;
}

/** cut to `max` chars at a line boundary, noting where the full file is */
export function truncate(text, file, max = MAX_CHARS) {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const nl = cut.lastIndexOf("\n");
  if (nl > 0) cut = cut.slice(0, nl);
  return `${cut.replace(/\s+$/, "")}\n…(생략됨 — 전체: ${file.replaceAll("\\", "/")})`;
}

/** hook stdout for a session in `cwd`, or "" when there is no memory */
export function render(cwd) {
  const file = findMemoryFile(cwd);
  if (!file) return "";
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
  if (!text.trim()) return "";
  return [
    "# 프로젝트 기억 (AI Office: .office/memory.md)",
    `더 오래된 기억 검색: node "${CLI}" search "<키워드>"`,
    "",
    truncate(text.trimEnd(), file),
    "",
  ].join("\n");
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href) {
  try {
    if (!process.env.AI_OFFICE_INTERNAL) {
      const input = JSON.parse(fs.readFileSync(0, "utf8"));
      const cwd = typeof input?.cwd === "string" && input.cwd ? input.cwd : process.cwd();
      const out = render(cwd);
      if (out) fs.writeSync(1, out);
    }
  } catch {
    // never fail the session
  }
  process.exit(0);
}
