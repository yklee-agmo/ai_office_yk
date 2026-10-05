#!/usr/bin/env node
// Project memory from the shell (for people and for Claude itself).
//   node scripts/memory.mjs search "<query>" [--project <path>] [--limit N]
//   node scripts/memory.mjs show [--project <path>]
// search asks the local AI Office server (port $AI_OFFICE_PORT, default 4848);
// show prints <project root>/.office/memory.md (same root discovery as the SessionStart hook).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findMemoryFile, findProject } from "../server/memory-hook.mjs";

const PORT = Number(process.env.AI_OFFICE_PORT ?? 4848);
const USAGE = `사용법:
  node scripts/memory.mjs search "<검색어>" [--project <경로>] [--limit N]
  node scripts/memory.mjs show [--project <경로>]`;

/** split argv into positionals and --flags */
export function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      opts[k] = v ?? argv[++i];
    } else pos.push(a);
  }
  return { pos, opts };
}

const pad = (n) => String(n).padStart(2, "0");
/** one result line: `MM-DD HH:MM  <name>  [<role|요약>]  <snippet>` */
export function formatResult(r) {
  const d = new Date(typeof r.ts === "string" && /^\d+$/.test(r.ts) ? Number(r.ts) : r.ts);
  const when = Number.isNaN(d.getTime()) ? "--:-- --:--" : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const tag = r.kind === "summary" ? "요약" : r.role || r.kind || "?";
  const snippet = String(r.snippet ?? "").replace(/\s+/g, " ").trim();
  return `${when}  ${r.name ?? "?"}  [${tag}]  ${snippet}`;
}

async function search(query, project, limit) {
  const url = new URL(`http://127.0.0.1:${PORT}/api/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("cwd", project);
  if (limit) url.searchParams.set("limit", String(limit));
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    console.error(`AI Office 서버가 꺼져 있어요 (127.0.0.1:${PORT}). 확인: npm run service:status`);
    return 1;
  }
  if (!res.ok) {
    console.error(`검색 실패: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
    return 1;
  }
  const { results = [] } = await res.json();
  if (results.length === 0) {
    console.log(`"${query}" 검색 결과가 없어요.`);
    return 0;
  }
  for (const r of results) console.log(formatResult(r));
  return 0;
}

function show(project) {
  const file = findMemoryFile(project);
  if (!file) {
    const p = findProject(project);
    console.error(p ? `아직 기억 파일이 없어요: ${p.file}` : `프로젝트(.git 또는 .office/memory.md)를 찾지 못했어요: ${project}`);
    return 1;
  }
  process.stdout.write(fs.readFileSync(file, "utf8"));
  return 0;
}

async function main(argv) {
  const { pos, opts } = parseArgs(argv);
  const project = path.resolve(opts.project ?? process.cwd());
  const [cmd, ...rest] = pos;
  if (cmd === "search" && rest.length) {
    const limit = opts.limit ? Number(opts.limit) : undefined;
    return search(rest.join(" "), project, Number.isFinite(limit) && limit > 0 ? limit : undefined);
  }
  if (cmd === "show") return show(project);
  console.error(USAGE);
  return 1;
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code));
}
