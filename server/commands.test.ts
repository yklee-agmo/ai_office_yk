// 명령 폴더(.claude/commands): 손으로 넣어 둔 파일도 읽고, 웹에서 만든 것도 같은 폴더에 들어갑니다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commandsDir, deleteCommand, listCommands, writeCommand } from "./commands.ts";

function setup(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aio-cmd-"));
  fs.mkdirSync(path.join(dir, ".claude", "commands"), { recursive: true });
  return dir;
}

test("손으로 넣어 둔 슬래시 명령(.md)을 읽는다", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(commandsDir(cwd), "리뷰.md"),
    "---\ndescription: 바뀐 코드 훑어보기\n---\n\n바뀐 파일을 읽고 문제를 찾아 줘.\n");
  const [c] = listCommands(cwd);
  assert.equal(c.name, "리뷰");
  assert.equal(c.kind, "md");
  assert.equal(c.description, "바뀐 코드 훑어보기");
  assert.equal(c.run, "/리뷰"); // claude 안에서 그대로 쓰는 슬래시 명령
});

test("머리말이 없으면 첫 줄을 설명으로 쓴다", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(commandsDir(cwd), "test.md"), "# 테스트 돌리기\n\nnpm test를 돌리고 결과를 알려 줘.\n");
  assert.equal(listCommands(cwd)[0].description, "테스트 돌리기");
});

test("셸 명령(.sh): 한 줄이면 그 줄을 그대로 터미널에 넣는다", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(commandsDir(cwd), "dev.sh"), "#!/bin/bash\n# 개발 서버 띄우기\nnpm run dev\n");
  const [c] = listCommands(cwd);
  assert.equal(c.kind, "sh");
  assert.equal(c.description, "개발 서버 띄우기");
  assert.equal(c.run, "npm run dev");
});

test("셸 명령이 여러 줄이면 파일을 실행한다", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(commandsDir(cwd), "build.sh"), "npm run build\nnpm test\n");
  assert.equal(listCommands(cwd)[0].run, `bash ${path.join(commandsDir(cwd), "build.sh")}`);
});

test("웹에서 만들고 지우기", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const made = writeCommand(cwd, { name: "배포", kind: "sh", body: "# 배포\nnpm run deploy" });
  assert.equal(made.run, "npm run deploy");
  assert.ok(fs.existsSync(made.file));
  assert.equal(listCommands(cwd).length, 1);
  assert.equal(deleteCommand(cwd, "배포", "sh"), true);
  assert.equal(listCommands(cwd).length, 0);
});

test("폴더 밖으로 나가는 이름은 막는다", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const bad of ["../밖", "a/b", "", " "]) {
    assert.throws(() => writeCommand(cwd, { name: bad, kind: "sh", body: "echo hi" }), /이름/);
  }
  assert.equal(deleteCommand(cwd, "../x", "sh"), false);
});

test("md도 sh도 아닌 파일은 무시한다", (t) => {
  const cwd = setup();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(commandsDir(cwd), "메모.txt"), "그냥 메모");
  assert.deepEqual(listCommands(cwd), []);
});
