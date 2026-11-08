// 파일 사이의 "가져다 쓰는" 관계를 읽어 그래프로 만듭니다 (웹 [그래프] 탭).
// 파서를 붙이지 않고 import/require/from 줄만 훑습니다 — 100% 정확하진 않지만 프로젝트 구조를
// 한눈에 보는 데는 충분하고, 큰 저장소에서도 몇백 ms면 끝납니다.
import fs from "node:fs";
import path from "node:path";
import type { DepEdge, DepGraph, DepNode } from "../shared/types.ts";

/** 들여다보지 않을 폴더 (tree.ts와 같은 기준) */
const SKIP = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", ".nuxt", ".venv", "venv", "__pycache__",
  ".mypy_cache", ".pytest_cache", ".ruff_cache", ".cache", "target", ".gradle", ".idea",
]);
/** 읽을 파일 */
const CODE = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".py", ".pyi"]);
/** 너무 큰 파일은 훑지 않습니다 */
const MAX_FILE = 1024 * 1024;
export const MAX_FILES = 1500;
/** 화면에 그릴 노드 수 (넘치면 중요한 것부터) */
export const MAX_NODES = 260;

const isPy = (f: string) => f.endsWith(".py") || f.endsWith(".pyi");

/** 소스에서 "가져다 쓰는 것"의 이름만 뽑습니다 */
export function parseImports(text: string, py: boolean): string[] {
  const out: string[] = [];
  if (py) {
    // 한 줄씩만 봅니다 (\s에 줄바꿈이 들어가면 다음 줄까지 삼켜 버립니다)
    for (const m of text.matchAll(/^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]/gm)) out.push(m[1]);
    for (const m of text.matchAll(/^[ \t]*import[ \t]+([^\n#]+)/gm)) {
      for (const part of m[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0].trim();
        if (/^[.\w]+$/.test(name)) out.push(name);
      }
    }
    return out;
  }
  for (const m of text.matchAll(/(?:^|[\s;])(?:import|export)\s[^;'"]*?from\s*["']([^"']+)["']/g)) out.push(m[1]);
  for (const m of text.matchAll(/(?:^|[\s;])import\s*["']([^"']+)["']/g)) out.push(m[1]);
  for (const m of text.matchAll(/\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]);
  return out;
}

/** 폴더를 훑어 코드 파일 목록을 만듭니다 */
function walk(root: string, rel = "", out: string[] = []): string[] {
  if (out.length >= MAX_FILES) return out;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= MAX_FILES) break;
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(root, child, out);
    } else if (CODE.has(path.extname(e.name).toLowerCase())) {
      out.push(child);
    }
  }
  return out;
}

/** 상대 경로 import를 실제 파일로 (확장자·index를 차례로 시도) */
function resolveJs(from: string, spec: string, files: Set<string>): string | null {
  if (!spec.startsWith(".")) return null; // 바깥 꾸러미
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  const tries = [base];
  for (const ext of [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs"]) tries.push(base + ext);
  for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs"]) tries.push(`${base}/index${ext}`);
  // "./x.js"로 쓰고 실제로는 x.ts인 경우도 받아 줍니다
  const swapped = base.replace(/\.js$/, "");
  for (const ext of [".ts", ".tsx"]) tries.push(swapped + ext);
  return tries.find((t) => files.has(t)) ?? null;
}

/** 파이썬 모듈 이름을 파일로 */
function resolvePy(from: string, spec: string, files: Set<string>): string | null {
  const dir = path.posix.dirname(from);
  let base: string;
  if (spec.startsWith(".")) {
    const up = spec.match(/^\.+/)![0].length - 1;
    const rest = spec.slice(up + 1).replace(/\./g, "/");
    base = path.posix.normalize(path.posix.join(dir, "../".repeat(up), rest));
  } else {
    base = spec.replace(/\./g, "/");
  }
  for (const t of [`${base}.py`, `${base}/__init__.py`]) if (files.has(t)) return t;
  // 저장소 어디에 있든 같은 이름의 모듈이면 이어 줍니다 (src/ 아래 같은 경우)
  const tail = `${base.split("/").pop()}.py`;
  for (const f of files) if (f.endsWith(`/${tail}`)) return f;
  return null;
}

/**
 * 프로젝트의 파일 관계 그래프.
 * 중요도 = 이 파일을 가져다 쓰는 파일 수(주) + 내보내는 관계와 크기(부).
 */
export function buildDepGraph(root: string): DepGraph {
  const list = walk(root);
  const files = new Set(list);
  const nodes = new Map<string, DepNode>();
  const edges: DepEdge[] = [];
  const external = new Map<string, number>();

  for (const rel of list) {
    const full = path.join(root, rel);
    let size = 0;
    let text = "";
    try {
      const st = fs.statSync(full);
      size = st.size;
      text = st.size > MAX_FILE ? "" : fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    nodes.set(rel, {
      rel, name: rel.split("/").pop() ?? rel, dir: path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel),
      size, lines: text ? text.split(/\r?\n/).length : 0, out: 0, in: 0, score: 0, external: 0,
    });
    for (const spec of parseImports(text, isPy(rel))) {
      const to = isPy(rel) ? resolvePy(rel, spec, files) : resolveJs(rel, spec, files);
      if (!to || to === rel) {
        if (!spec.startsWith(".")) external.set(spec, (external.get(spec) ?? 0) + 1);
        continue;
      }
      edges.push({ from: rel, to });
    }
  }
  // 같은 짝은 한 번만
  const seen = new Set<string>();
  const uniq = edges.filter((e) => {
    const k = `${e.from}>${e.to}`;
    if (seen.has(k) || !nodes.has(e.from) || !nodes.has(e.to)) return false;
    seen.add(k);
    return true;
  });
  for (const e of uniq) {
    nodes.get(e.from)!.out += 1;
    nodes.get(e.to)!.in += 1;
  }
  for (const n of nodes.values()) {
    // 남이 많이 쓰는 파일일수록 중요합니다. 크기는 거들기만 합니다.
    n.score = n.in * 3 + n.out + Math.log10(Math.max(1, n.size)) ;
  }

  // 너무 많으면 중요한 것부터 자릅니다 (혼자 떨어진 파일보다 이어진 파일을 먼저)
  const all = [...nodes.values()].sort((a, b) => b.score - a.score);
  const keep = new Set(all.slice(0, MAX_NODES).map((n) => n.rel));
  return {
    root,
    nodes: all.filter((n) => keep.has(n.rel)),
    edges: uniq.filter((e) => keep.has(e.from) && keep.has(e.to)),
    more: Math.max(0, all.length - keep.size),
    files: list.length,
    /** 자주 쓰는 바깥 꾸러미 (참고용) */
    packages: [...external].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count })),
  };
}
