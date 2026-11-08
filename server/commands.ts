// 프로젝트마다 자주 쓰는 명령을 모아 두는 폴더: <프로젝트>/.claude/commands/
//
//   이름.md  → Claude Code 슬래시 명령 (claude 안에서 /이름 으로 실행되는 그 파일 그대로)
//   이름.sh  → 셸 명령 (터미널에서 바로 실행)
//
// 즉 새로 만든 형식이 아니라 Claude Code가 이미 쓰는 폴더라, 손으로 넣어 둔 파일도 그대로 보입니다.
import fs from "node:fs";
import path from "node:path";
import type { CommandItem, CommandKind } from "../shared/types.ts";

/** 이름에 쓸 수 있는 글자 (경로를 벗어나지 못하게) */
const NAME_RE = /^[\w가-힣][\w가-힣 .-]{0,59}$/;
const MAX_BODY = 100_000;

export function commandsDir(cwd: string): string {
  return path.join(cwd, ".claude", "commands");
}

function describe(kind: CommandKind, body: string): string {
  const lines = body.split(/\r?\n/);
  if (kind === "md") {
    // YAML 머리말의 description, 없으면 첫 글줄
    if (lines[0]?.trim() === "---") {
      const end = lines.indexOf("---", 1);
      const hit = lines.slice(1, end < 0 ? lines.length : end)
        .find((l) => /^description\s*:/i.test(l));
      if (hit) return hit.split(":").slice(1).join(":").trim().replace(/^["']|["']$/g, "");
      return (lines.slice(end + 1).find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim();
    }
    return (lines.find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim();
  }
  const hit = lines.find((l) => l.trim().startsWith("#") && !l.startsWith("#!"));
  return hit ? hit.replace(/^#\s*/, "").trim() : "";
}

/** 셸 명령은 한 줄짜리면 그 줄을 그대로 터미널에 넣습니다 (뭐가 도는지 보이게) */
function shellRun(file: string, body: string): string {
  const lines = body.split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (lines.length === 1) return lines[0];
  return `bash ${/[\s'"]/.test(file) ? `'${file.replace(/'/g, `'\\''`)}'` : file}`;
}

function toItem(dir: string, entry: string): CommandItem | null {
  const ext = path.extname(entry).toLowerCase();
  const kind: CommandKind | null = ext === ".md" ? "md" : ext === ".sh" ? "sh" : null;
  if (!kind) return null;
  const file = path.join(dir, entry);
  let body = "";
  let updatedAt = 0;
  try {
    body = fs.readFileSync(file, "utf8");
    updatedAt = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const name = entry.slice(0, -ext.length);
  return {
    name, kind, file, body, updatedAt,
    description: describe(kind, body),
    run: kind === "md" ? `/${name}` : shellRun(file, body),
  };
}

/** 폴더 안의 명령들 (이름 순) */
export function listCommands(cwd: string): CommandItem[] {
  const dir = commandsDir(cwd);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .map((e) => toItem(dir, e))
    .filter((x): x is CommandItem => !!x)
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

export function writeCommand(cwd: string, input: { name: string; kind: CommandKind; body: string }): CommandItem {
  const name = input.name.trim();
  if (!NAME_RE.test(name)) throw new Error("이름에는 글자·숫자·밑줄·점·빗금 없는 이름만 쓸 수 있어요");
  if (input.kind !== "md" && input.kind !== "sh") throw new Error("종류는 md 또는 sh예요");
  if (input.body.length > MAX_BODY) throw new Error("내용이 너무 길어요");
  const dir = commandsDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.${input.kind}`);
  if (path.dirname(file) !== dir) throw new Error("이름이 올바르지 않아요");
  fs.writeFileSync(file, input.body.endsWith("\n") ? input.body : `${input.body}\n`, "utf8");
  if (input.kind === "sh") {
    try {
      fs.chmodSync(file, 0o755);
    } catch {
      // 권한을 못 바꿔도 bash <파일>로 돌아갑니다
    }
  }
  return toItem(dir, path.basename(file))!;
}

export function deleteCommand(cwd: string, name: string, kind: CommandKind): boolean {
  if (!NAME_RE.test(name.trim())) return false;
  const dir = commandsDir(cwd);
  const file = path.join(dir, `${name.trim()}.${kind}`);
  if (path.dirname(file) !== dir) return false;
  try {
    fs.rmSync(file);
    return true;
  } catch {
    return false;
  }
}
