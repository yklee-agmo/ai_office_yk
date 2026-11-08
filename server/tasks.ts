// 층(프로젝트)의 목표를 CLAUDE.md와 맞물려 읽고 씁니다.
//
// 웹의 [목표] 탭이 보여 주는 세 가지 — 최종 목표 / 세부 목표 / 데이터 경로 — 는 따로 저장하지 않고
// 그 프로젝트의 CLAUDE.md 안에 그대로 들어 있습니다. 그래서
//   * 사용자가 CLAUDE.md를 손으로 쓰면 웹 화면에 그대로 올라오고,
//   * 웹에서 고치면 CLAUDE.md의 해당 문단만 바뀝니다 (나머지 글은 건드리지 않습니다).
// Claude Code가 읽는 파일이 곧 화면이라, 따로 동기화할 것이 없습니다.
import fs from "node:fs";
import path from "node:path";
import type { DataPath, SubGoal, TasksDoc, TasksView } from "../shared/types.ts";

export type { DataPath, SubGoal, TasksDoc, TasksView };

/** 우리가 쓰는 제목들 (읽을 때는 비슷한 이름도 받아 줍니다) */
export const HEADINGS = { goal: "# 목표", sub: "## 세부 목표", data: "## 데이터 경로" };
const GOAL_RE = /^(최종\s*목표|목표|goals?|objective)\s*$/i;
const SUB_RE = /^(세부\s*목표|세부|하위\s*목표|할\s*일|sub-?goals?|tasks|todo)\s*$/i;
const DATA_RE = /^(데이터\s*경로|데이터|자료\s*경로|data(\s*(path|paths|경로))?)\s*$/i;

interface Section {
  /** 제목 줄 번호 */
  at: number;
  level: number;
  title: string;
  /** 본문 줄 범위 [from, to) */
  from: number;
  to: number;
}

/** 파일을 "제목 + 본문" 조각으로 나눕니다 (본문은 다음 제목 직전까지) */
function sections(lines: string[]): Section[] {
  const out: Section[] = [];
  lines.forEach((line, i) => {
    const m = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (!m) return;
    if (out.length) out[out.length - 1].to = i;
    out.push({ at: i, level: m[1].length, title: m[2], from: i + 1, to: lines.length });
  });
  return out;
}

const find = (secs: Section[], re: RegExp) => secs.find((s) => re.test(s.title)) ?? null;

/** "- [x] 할 일" / "- 할 일" */
function parseSub(lines: string[]): SubGoal[] {
  const out: SubGoal[] = [];
  for (const raw of lines) {
    const m = /^\s*[-*+]\s+(?:\[([ xX])\]\s*)?(.*\S)\s*$/.exec(raw);
    if (!m) continue;
    out.push({ text: m[2], done: (m[1] ?? " ").toLowerCase() === "x" });
  }
  return out;
}

/** "- `/some/path` — 설명" / "- /some/path: 설명" / "- /some/path" */
function parseData(lines: string[]): DataPath[] {
  const out: DataPath[] = [];
  for (const raw of lines) {
    const m = /^\s*[-*+]\s+(.*\S)\s*$/.exec(raw);
    if (!m) continue;
    const body = m[1];
    const tick = /^`([^`]+)`\s*(?:[—–\-:]\s*)?(.*)$/.exec(body);
    if (tick) {
      out.push({ path: tick[1].trim(), note: tick[2].trim() });
      continue;
    }
    // "경로: 설명" / "경로 — 설명" / "경로 - 설명"
    const split = /^(\S+?)\s*[:：]?\s+(?:[—–\-]\s+)?(.*)$/.exec(body);
    if (split) out.push({ path: split[1].trim(), note: split[2].trim() });
    else out.push({ path: body.trim(), note: "" });
  }
  return out;
}

/** CLAUDE.md 글에서 목표·세부 목표·데이터 경로를 꺼냅니다 */
export function parseTasks(md: string): TasksDoc {
  const lines = md.split(/\r?\n/);
  const secs = sections(lines);
  const goalSec = find(secs, GOAL_RE);
  const subSec = find(secs, SUB_RE);
  const dataSec = find(secs, DATA_RE);
  // 목표 제목이 없으면, 맨 앞 글(첫 제목의 본문 또는 파일 머리)을 최종 목표로 봅니다
  const head = goalSec ?? (secs.length ? secs[0] : null);
  const goalLines = head
    ? lines.slice(head.from, head.to)
    : lines.slice(0, lines.findIndex((l) => /^#{1,6}\s/.test(l)) + 1 || lines.length);
  return {
    goal: goalLines.join("\n").trim(),
    subgoals: subSec ? parseSub(lines.slice(subSec.from, subSec.to)) : [],
    data: dataSec ? parseData(lines.slice(dataSec.from, dataSec.to)) : [],
  };
}

function render(next: TasksDoc): { goal: string[]; sub: string[]; data: string[] } {
  return {
    goal: next.goal.trim() ? ["", ...next.goal.trim().split(/\r?\n/), ""] : ["", ""],
    sub: ["", ...next.subgoals.filter((s) => s.text.trim())
      .map((s) => `- [${s.done ? "x" : " "}] ${s.text.trim()}`), ""],
    data: ["", ...next.data.filter((d) => d.path.trim())
      .map((d) => `- \`${d.path.trim()}\`${d.note.trim() ? ` — ${d.note.trim()}` : ""}`), ""],
  };
}

/**
 * 바뀐 값을 글에 다시 넣습니다. 해당 문단의 본문만 갈아 끼우고, 없으면 뒤에 붙입니다.
 * 목표와 상관없는 다른 글은 그대로 둡니다.
 */
export function mergeTasks(md: string, next: TasksDoc): string {
  let lines = md.split(/\r?\n/);
  const body = render(next);
  // 뒤쪽 문단부터 갈아 끼워야 앞 문단의 줄 번호가 밀리지 않습니다
  const order: [RegExp, string, string[]][] = [
    [GOAL_RE, HEADINGS.goal, body.goal],
    [SUB_RE, HEADINGS.sub, body.sub],
    [DATA_RE, HEADINGS.data, body.data],
  ];
  const found = order
    .map(([re, heading, text]) => ({ sec: find(sections(lines), re), heading, text }))
    .sort((a, b) => (b.sec?.at ?? -1) - (a.sec?.at ?? -1));
  for (const { sec, text } of found) {
    if (!sec) continue;
    lines = [...lines.slice(0, sec.from), ...text, ...lines.slice(sec.to)];
  }
  for (const { sec, heading, text } of [...found].reverse()) {
    // 없던 문단은 넣을 내용이 있을 때만 새로 만듭니다 (빈 제목만 남기지 않게)
    if (sec || !text.some((l) => l.trim())) continue;
    if (lines.length && lines[lines.length - 1].trim()) lines.push("");
    lines.push(heading, ...text);
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/** 이 폴더의 CLAUDE.md (있는 것 우선, 없으면 .claude/CLAUDE.md에 새로 씁니다) */
export function findFile(cwd: string): string {
  const inner = path.join(cwd, ".claude", "CLAUDE.md");
  const root = path.join(cwd, "CLAUDE.md");
  if (fs.existsSync(inner)) return inner;
  if (fs.existsSync(root)) return root;
  return inner;
}

export function readTasks(cwd: string): TasksView {
  const file = findFile(cwd);
  let md = "";
  let updatedAt: number | null = null;
  let exists = false;
  try {
    md = fs.readFileSync(file, "utf8");
    updatedAt = fs.statSync(file).mtimeMs;
    exists = true;
  } catch {
    // 아직 없는 프로젝트: 빈 틀을 보여 줍니다
  }
  const doc = parseTasks(md);
  const secs = sections(md.split(/\r?\n/));
  const known = secs.filter((s) => GOAL_RE.test(s.title) || SUB_RE.test(s.title) || DATA_RE.test(s.title));
  return { ...doc, file, exists, updatedAt, hasOther: secs.length > known.length };
}

export function writeTasks(cwd: string, next: TasksDoc): TasksView {
  const file = findFile(cwd);
  let md = "";
  try {
    md = fs.readFileSync(file, "utf8");
  } catch {
    md = "";
  }
  const out = mergeTasks(md, next);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, out, "utf8");
  fs.renameSync(tmp, file); // 쓰다 말아 파일이 깨지지 않게
  return readTasks(cwd);
}
