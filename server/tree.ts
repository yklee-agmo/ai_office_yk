// 프로젝트 폴더 구조를 한 겹씩 읽어 줍니다 (웹의 [폴더] 탭이 그래프로 그립니다).
// 큰 저장소에서도 가볍도록 한 번에 한 겹만, 그리고 무거운 폴더(.git, node_modules …)는 건너뜁니다.
import fs from "node:fs";
import path from "node:path";
import type { FileView, TreeEntry, TreeView } from "../shared/types.ts";

/** 열어도 쓸모없고 무겁기만 한 폴더 */
const SKIP = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", ".nuxt", ".venv", "venv", "__pycache__",
  ".mypy_cache", ".pytest_cache", ".ruff_cache", ".cache", "target", ".gradle", ".idea", ".DS_Store",
]);
/** 한 겹에서 보여 줄 최대 개수 (넘치면 잘라내고 몇 개 더 있는지 알려 줍니다) */
const MAX_ENTRIES = 300;

/** cwd 밖으로 나가지 못하게 막고, 실제 경로를 돌려줍니다 */
export function resolveIn(root: string, rel: string): string | null {
  const base = path.resolve(root);
  const full = path.resolve(base, rel || ".");
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

/** 한 겹 읽기 */
export function readTree(root: string, rel = ""): TreeView {
  const dir = resolveIn(root, rel);
  if (!dir) throw new Error("폴더 밖은 볼 수 없어요");
  let dirents: fs.Dirent[] = [];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    throw new Error(`폴더를 읽지 못했어요: ${e instanceof Error ? e.message : e}`);
  }
  const all = dirents.filter((d) => !(d.isDirectory() && SKIP.has(d.name)));
  const entries: TreeEntry[] = all.slice(0, MAX_ENTRIES).map((d) => {
    const full = path.join(dir, d.name);
    const isDir = d.isDirectory();
    let size = 0;
    let children = 0;
    try {
      if (isDir) children = fs.readdirSync(full).filter((n) => !SKIP.has(n)).length;
      else size = fs.statSync(full).size;
    } catch {
      // 권한이 없는 것도 그냥 보여 줍니다
    }
    return { name: d.name, dir: isDir, size, children, rel: path.posix.join(rel.split(path.sep).join("/"), d.name) };
  });
  // 폴더 먼저, 그다음 이름 순
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "ko"));
  return { root, rel, path: dir, entries, more: Math.max(0, all.length - entries.length) };
}

/** 글로 열어 보기에는 너무 큰 파일 */
const MAX_TEXT = 2 * 1024 * 1024;
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".ico"]);
const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp", ".ico": "image/x-icon",
};

export function imageMime(rel: string): string | null {
  return MIME[path.extname(rel).toLowerCase()] ?? null;
}

/** 파일 열어 보기 (글은 그대로, 그림은 주소만, 나머지는 "열 수 없음") */
export function readFileView(root: string, rel: string): FileView {
  const full = resolveIn(root, rel);
  if (!full) throw new Error("프로젝트 밖은 볼 수 없어요");
  const stat = fs.statSync(full);
  if (stat.isDirectory()) throw new Error("폴더는 열 수 없어요");
  const ext = path.extname(rel).toLowerCase();
  const base = { rel, path: full, size: stat.size, mtime: stat.mtimeMs, kind: "text" as FileView["kind"] };
  if (IMAGE_EXT.has(ext) && ext !== ".svg") return { ...base, kind: "image", text: null, lines: 0 };
  if (stat.size > MAX_TEXT) return { ...base, kind: "big", text: null, lines: 0 };
  const buf = fs.readFileSync(full);
  // 앞쪽에 0바이트가 있으면 글이 아닙니다
  if (buf.subarray(0, 8000).includes(0)) return { ...base, kind: "binary", text: null, lines: 0 };
  const text = buf.toString("utf8");
  return { ...base, kind: "text", text, lines: text.split(/\r?\n/).length };
}

/**
 * 파일 고쳐 쓰기. 글 파일만, 프로젝트 안쪽만.
 * mtime을 받으면 그 사이에 누가 고쳤는지 확인하고, 다르면 덮어쓰지 않습니다.
 */
export function writeFileView(root: string, rel: string, text: string, mtime?: number): FileView {
  const full = resolveIn(root, rel);
  if (!full) throw new Error("프로젝트 밖은 고칠 수 없어요");
  if (text.length > MAX_TEXT) throw new Error("내용이 너무 커요");
  let before: fs.Stats | null = null;
  try {
    before = fs.statSync(full);
  } catch {
    before = null; // 새 파일
  }
  if (before?.isDirectory()) throw new Error("폴더는 고칠 수 없어요");
  if (before && imageMime(rel)) throw new Error("그림 파일은 고칠 수 없어요");
  if (before && mtime && Math.abs(before.mtimeMs - mtime) > 1) {
    throw new Error("그 사이에 파일이 바뀌었어요. [다시 읽기] 뒤에 고쳐 주세요.");
  }
  const tmp = `${full}.aio-tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, full); // 쓰다 말아 파일이 깨지지 않게
  return readFileView(root, rel);
}
