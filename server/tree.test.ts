// 폴더 탭이 읽는 한 겹: 밖으로 못 나가고, 무거운 폴더는 건너뜁니다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readFileView, readTree, resolveIn, writeFileView } from "./tree.ts";

function setup(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aio-tree-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "README.md"), "hello");
  fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;");
  fs.writeFileSync(path.join(root, "src", "b.ts"), "export const b = 2;");
  return root;
}

test("한 겹을 읽고 폴더를 먼저 보여 준다", (t) => {
  const root = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const v = readTree(root);
  assert.deepEqual(v.entries.map((e) => e.name), ["src", "README.md"]); // node_modules·.git은 건너뜀
  assert.equal(v.entries[0].dir, true);
  assert.equal(v.entries[0].children, 2);
  assert.equal(v.entries[1].size, 5);
});

test("아래 겹은 상대 경로로 읽는다", (t) => {
  const root = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const v = readTree(root, "src");
  assert.deepEqual(v.entries.map((e) => e.rel), ["src/a.ts", "src/b.ts"]);
});

test("프로젝트 밖은 볼 수 없다", (t) => {
  const root = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(resolveIn(root, "../.."), null);
  assert.throws(() => readTree(root, "../.."), /밖/);
  assert.equal(resolveIn(root, "src"), path.join(root, "src"));
});

test("파일을 고쳐 쓰고, 그 사이에 바뀌었으면 막는다", (t) => {
  const root = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const v0 = readFileView(root, "README.md");
  assert.equal(v0.text, "hello");
  const v1 = writeFileView(root, "README.md", "hello\nworld\n", v0.mtime);
  assert.equal(v1.text, "hello\nworld\n");
  assert.equal(fs.readFileSync(path.join(root, "README.md"), "utf8"), "hello\nworld\n");
  // 그 사이에 누가(터미널의 claude 등) 고친 상황
  const file = path.join(root, "README.md");
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  assert.throws(() => writeFileView(root, "README.md", "덮어쓰기", v1.mtime), /바뀌었어요/);
  // mtime을 안 주면 그냥 씁니다
  assert.equal(writeFileView(root, "README.md", "덮어쓰기").text, "덮어쓰기");
});

test("프로젝트 밖·폴더·그림은 고칠 수 없다", (t) => {
  const root = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(() => writeFileView(root, "../밖.txt", "x"), /밖/);
  assert.throws(() => writeFileView(root, "src", "x"), /폴더/);
  fs.writeFileSync(path.join(root, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.throws(() => writeFileView(root, "a.png", "x"), /그림/);
});
