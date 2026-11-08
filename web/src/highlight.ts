// 파일 창의 코드 색칠. highlight.js를 파일을 처음 열 때만 받아옵니다 (첫 화면은 그대로 가볍게).
// 색은 오피스 색감에 맞춰 highlight.css에서 따로 정합니다.

/** 확장자 → highlight.js 언어 이름 (없으면 글 생김새로 짐작) */
const BY_EXT: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", pyi: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", cs: "csharp", swift: "swift",
  php: "php", lua: "lua", pl: "perl", r: "r", scala: "scala", dart: "dart",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  json: "json", jsonc: "json", ipynb: "json", json5: "json",
  yml: "yaml", yaml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini", env: "bash",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml",
  css: "css", scss: "scss", less: "less",
  sql: "sql", graphql: "graphql", gql: "graphql", proto: "protobuf",
  dockerfile: "dockerfile", makefile: "makefile", mk: "makefile", gradle: "groovy", tf: "terraform",
};
/** 이름만 보고 아는 파일 */
const BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile", makefile: "makefile", ".gitignore": "bash", ".env": "bash",
  "package.json": "json", "tsconfig.json": "json",
};

type Hljs = import("highlight.js").HLJSApi;
let loading: Promise<Hljs> | null = null;

/** 처음 쓸 때 한 번만 받아옵니다 */
async function load(): Promise<Hljs> {
  loading ??= import("highlight.js/lib/common").then((m) => (m.default ?? m) as unknown as Hljs);
  return loading;
}

export function languageOf(rel: string): string | null {
  const name = rel.split("/").pop() ?? "";
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  const ext = lower.includes(".") ? lower.split(".").pop()! : "";
  return BY_EXT[ext] ?? null;
}

function esc(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/**
 * 코드를 색칠한 HTML로. 아는 언어면 그 문법으로, 모르면 짐작해서.
 * 색칠에 실패해도 글은 그대로 보여 줍니다.
 */
export async function highlight(code: string, rel: string): Promise<{ html: string; language: string | null }> {
  const lang = languageOf(rel);
  try {
    const hljs = await load();
    if (lang && hljs.getLanguage(lang)) {
      return { html: hljs.highlight(code, { language: lang, ignoreIllegals: true }).value, language: lang };
    }
    const auto = hljs.highlightAuto(code);
    return { html: auto.value, language: auto.language ?? null };
  } catch {
    return { html: esc(code), language: lang };
  }
}
