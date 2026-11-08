// 파일 관계 그래프: import 줄을 읽어 누가 누구를 쓰는지, 무엇이 중요한지.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildDepGraph, parseImports } from "./depgraph.ts";

test("자바스크립트·타입스크립트 import 줄을 읽는다", () => {
  const got = parseImports(`
import fs from "node:fs";
import { a, b } from './util.ts';
import "./side-effect.css";
export { x } from "../shared/types.ts";
const y = require("./old");
void import("./lazy.ts");
`, false);
  assert.deepEqual(got, ["node:fs", "./util.ts", "../shared/types.ts", "./side-effect.css", "./old", "./lazy.ts"]);
});

test("파이썬 import 줄을 읽는다", () => {
  const got = parseImports(`
import os, sys
from .helpers import load
from pkg.sub import thing as t
import numpy as np
`, true);
  assert.ok(got.includes("os") && got.includes("sys"), got.join(","));
  assert.ok(got.includes(".helpers") && got.includes("pkg.sub") && got.includes("numpy"), got.join(","));
});

function setup(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aio-dep-"));
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return root;
}

test("상대 경로를 실제 파일로 잇고, 바깥 꾸러미는 세기만 한다", (t) => {
  const root = setup({
    "src/app.ts": `import { helper } from "./util.ts";\nimport React from "react";\n`,
    "src/util.ts": `export const helper = 1;\n`,
    "src/extra.ts": `import { helper } from "./util";\n`, // 확장자 없이 써도 찾습니다
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const g = buildDepGraph(root);
  assert.equal(g.files, 3);
  assert.deepEqual(g.edges.map((e) => `${e.from}>${e.to}`).sort(),
    ["src/app.ts>src/util.ts", "src/extra.ts>src/util.ts"]);
  assert.deepEqual(g.packages, [{ name: "react", count: 1 }]);
  // 남이 두 번 가져다 쓰는 util.ts가 가장 중요합니다
  assert.equal(g.nodes[0].rel, "src/util.ts");
  assert.equal(g.nodes[0].in, 2);
  assert.equal(g.nodes.find((n) => n.rel === "src/app.ts")!.out, 1);
});

test("파이썬도 모듈 이름으로 잇는다", (t) => {
  const root = setup({
    "main.py": "from pkg.core import run\nimport os\n",
    "pkg/__init__.py": "",
    "pkg/core.py": "from .util import x\n",
    "pkg/util.py": "x = 1\n",
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const g = buildDepGraph(root);
  assert.deepEqual(g.edges.map((e) => `${e.from}>${e.to}`).sort(),
    ["main.py>pkg/core.py", "pkg/core.py>pkg/util.py"]);
});

test("node_modules 같은 무거운 폴더는 보지 않는다", (t) => {
  const root = setup({
    "a.ts": "import './b.ts';\n",
    "b.ts": "",
    "node_modules/x/index.js": "module.exports = 1;",
    "dist/bundle.js": "",
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const g = buildDepGraph(root);
  assert.deepEqual(g.nodes.map((n) => n.rel).sort(), ["a.ts", "b.ts"]);
});
