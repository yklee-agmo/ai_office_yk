// 웹 터미널(server/pty.ts): 진짜 pty를 쓰지만 claude 대신 가짜 스크립트를 띄워서
// 인자(--session-id)·계정 설정·입력·크기·종료가 제대로 오가는지만 봅니다. Claude 사용량 없음.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Accounts } from "./accounts.ts";
import { Store } from "./store.ts";
import { Terminals } from "./pty.ts";

const FAKE = `
process.stdout.write("ARGS " + JSON.stringify(process.argv.slice(2)) + " DIR " + (process.env.CLAUDE_CONFIG_DIR ?? "none") + "\\r\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  if (d.includes("q")) process.exit(7);
  process.stdout.write("GOT:" + d.trim() + "\\r\\n");
});
setTimeout(() => process.exit(0), 10000);
`;

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aio-pty-"));
  const home = path.join(base, "office");
  const second = path.join(home, "accounts", "second");
  fs.mkdirSync(second, { recursive: true });
  fs.writeFileSync(path.join(second, ".credentials.json"), JSON.stringify({ claudeAiOauth: { subscriptionType: "max" } }));
  const fake = path.join(base, "fake-claude.mjs");
  fs.writeFileSync(fake, FAKE);
  const store = new Store(path.join(home, "office.db"));
  const accounts = new Accounts(store, home, path.join(base, "claude-default"));
  const terminals = new Terminals({ accounts, claude: [process.execPath, fake] });
  return { base, home, terminals, cleanup: () => { terminals.killAll(); fs.rmSync(base, { recursive: true, force: true }); } };
}

/** 버퍼에 원하는 글자가 나타날 때까지 (못 나오면 실패) */
async function until(t: Terminals, id: string, want: string, ms = 8000): Promise<string> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const buf = t.buffer(id);
    if (buf.includes(want)) return buf;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`"${want}"가 나오지 않았어요: ${JSON.stringify(t.buffer(id).slice(-200))}`);
}

test("새 터미널은 --session-id로 뜨고, 계정의 설정 폴더를 쓴다", async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const meta = s.terminals.create({ cwd: s.base, floor: "f", shell: false, account: "second", cols: 90, rows: 24 });
  assert.equal(meta.exitCode, null);
  assert.equal(meta.resumed, false);
  assert.equal(meta.forkedFrom, null);
  assert.match(meta.id, /^[0-9a-f-]{36}$/);
  const buf = await until(s.terminals, meta.id, "ARGS");
  assert.ok(buf.includes(`"--session-id"`), buf);
  assert.ok(buf.includes(meta.id), buf);
  assert.ok(buf.includes(path.join(s.home, "accounts", "second")), buf);
  assert.deepEqual(s.terminals.list().map((x) => x.id), [meta.id]);
});

test("이어받기는 --resume으로 같은 세션 id를 쓴다", async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const id = "11111111-2222-3333-4444-555555555555";
  const meta = s.terminals.create({ cwd: s.base, floor: "f", resume: id });
  assert.equal(meta.id, id);
  assert.equal(meta.resumed, true);
  assert.equal(meta.forkedFrom, null);
  const buf = await until(s.terminals, id, "ARGS");
  assert.ok(buf.includes(`["--resume","${id}"]`), buf);
});

test("원본이 돌고 있으면 대화를 복제해 새 세션 id로 연다 (--fork-session)", async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const old = "11111111-2222-3333-4444-555555555555";
  const meta = s.terminals.create({ cwd: s.base, floor: "f", resume: old, fork: true });
  assert.notEqual(meta.id, old);
  assert.equal(meta.forkedFrom, old);
  assert.equal(meta.resumed, true);
  const buf = await until(s.terminals, meta.id, "ARGS");
  // --session-id가 --fork-session보다 우선이라 복제본의 id도 우리가 정합니다
  assert.ok(buf.includes(`["--session-id","${meta.id}","--resume","${old}","--fork-session"]`), buf);
});

test("키 입력이 그대로 전달되고, 출력은 구독자에게 간다", async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const meta = s.terminals.create({ cwd: s.base, floor: "f", shell: false });
  await until(s.terminals, meta.id, "ARGS");
  let got = "";
  const off = s.terminals.subscribe(meta.id, (m) => {
    if (m.t === "o") got += m.d;
  });
  s.terminals.write(meta.id, "hello\r");
  await until(s.terminals, meta.id, "GOT:hello");
  off();
  assert.ok(got.includes("GOT:hello"), got);
  // 구독을 끊으면 더 받지 않습니다
  const before = got;
  s.terminals.write(meta.id, "again\r");
  await until(s.terminals, meta.id, "GOT:again");
  assert.equal(got, before);
});

test("창 크기는 범위 안으로 맞춘다", async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const meta = s.terminals.create({ cwd: s.base, floor: "f", shell: false, cols: 80, rows: 24 });
  s.terminals.resize(meta.id, 120, 40);
  assert.deepEqual([meta.cols, meta.rows], [120, 40]);
  s.terminals.resize(meta.id, 5, 1000); // 너무 작거나 큰 값은 잘라 냅니다
  assert.deepEqual([meta.cols, meta.rows], [20, 200]);
});

test("끝난 터미널은 exitCode가 남고, 닫으면 목록에서 사라진다", async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const meta = s.terminals.create({ cwd: s.base, floor: "f", shell: false });
  await until(s.terminals, meta.id, "ARGS");
  let exit: number | null = null;
  s.terminals.subscribe(meta.id, (m) => {
    if (m.t === "x") exit = m.code;
  });
  s.terminals.write(meta.id, "q\r"); // 가짜 claude는 q를 보면 7로 끝납니다
  const end = Date.now() + 8000;
  while (Date.now() < end && meta.exitCode === null) await new Promise((r) => setTimeout(r, 50));
  assert.equal(meta.exitCode, 7);
  assert.equal(exit, 7);
  assert.equal(s.terminals.kill(meta.id), true);
  assert.deepEqual(s.terminals.list(), []);
});

test("기본은 내 셸을 그대로 띄운다 (별명 claude1/claude2가 먹히는 진짜 터미널)", { skip: process.platform === "win32" }, async (t) => {
  const s = setup();
  t.after(s.cleanup);
  const before = process.env.SHELL;
  process.env.SHELL = "/bin/sh";
  try {
    const meta = s.terminals.create({ cwd: s.base, floor: "f" });
    assert.equal(meta.kind, "shell");
    assert.ok(meta.id.startsWith("sh-"), meta.id);
    assert.equal(meta.account, null); // 계정을 안 고르면 내 설정 그대로 (별명이 스스로 고름)
    s.terminals.write(meta.id, "echo HELLO-FROM-SHELL\r");
    await until(s.terminals, meta.id, "HELLO-FROM-SHELL");
  } finally {
    if (before === undefined) delete process.env.SHELL;
    else process.env.SHELL = before;
  }
});
