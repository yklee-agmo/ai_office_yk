// 목표 탭 ↔ CLAUDE.md 맞물림: 손으로 쓴 글도 읽어 내고, 고칠 때 다른 글은 건드리지 않아야 합니다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findFile, mergeTasks, parseTasks, readTasks, writeTasks } from "./tasks.ts";

test("우리 틀로 쓴 CLAUDE.md를 그대로 읽는다", () => {
  const doc = parseTasks(`# 목표

레이더로 장애물을 제대로 잡아내는 것.
두 줄도 됩니다.

## 세부 목표
- [x] 데이터 정리
- [ ] 거르개 튜닝

## 데이터 경로
- \`/data/radar/2026\` — 원본 로그
- \`/data/out\`
`);
  assert.equal(doc.goal, "레이더로 장애물을 제대로 잡아내는 것.\n두 줄도 됩니다.");
  assert.deepEqual(doc.subgoals, [
    { text: "데이터 정리", done: true },
    { text: "거르개 튜닝", done: false },
  ]);
  assert.deepEqual(doc.data, [
    { path: "/data/radar/2026", note: "원본 로그" },
    { path: "/data/out", note: "" },
  ]);
});

test("사람이 자유롭게 쓴 CLAUDE.md도 최종 목표로 올라온다", () => {
  const doc = parseTasks(`# 우리 프로젝트

사내 문서를 정리하는 도구를 만든다.

## 설치
npm install
`);
  assert.equal(doc.goal, "사내 문서를 정리하는 도구를 만든다.");
  assert.deepEqual(doc.subgoals, []);
  assert.deepEqual(doc.data, []);
});

test("제목이 조금 달라도 (할 일 / data) 알아본다", () => {
  const doc = parseTasks(`## 목표
빠르게 만들기

## 할 일
- 첫째
- [x] 둘째

## Data
- /mnt/raw: 원본
`);
  assert.equal(doc.goal, "빠르게 만들기");
  assert.deepEqual(doc.subgoals.map((s) => s.text), ["첫째", "둘째"]);
  assert.deepEqual(doc.data, [{ path: "/mnt/raw", note: "원본" }]);
});

test("고쳐 써도 다른 문단은 그대로 둔다", () => {
  const before = `# 목표

옛 목표

## 세부 목표
- [ ] 옛 항목

## 규칙
- 커밋 메시지는 한국어로
`;
  const after = mergeTasks(before, {
    goal: "새 목표",
    subgoals: [{ text: "새 항목", done: true }],
    data: [{ path: "/data/a b", note: "띄어쓰기 경로" }],
  });
  assert.match(after, /# 목표\n\n새 목표/);
  assert.match(after, /- \[x\] 새 항목/);
  assert.match(after, /- `\/data\/a b` — 띄어쓰기 경로/);
  assert.ok(!after.includes("옛 목표"), after);
  assert.ok(!after.includes("옛 항목"), after);
  // 우리가 모르는 문단은 글자 그대로 남아야 합니다
  assert.ok(after.includes("## 규칙"), after);
  assert.ok(after.includes("- 커밋 메시지는 한국어로"), after);
  // 다시 읽으면 같은 값이 나옵니다 (왕복)
  const back = parseTasks(after);
  assert.equal(back.goal, "새 목표");
  assert.deepEqual(back.subgoals, [{ text: "새 항목", done: true }]);
  assert.deepEqual(back.data, [{ path: "/data/a b", note: "띄어쓰기 경로" }]);
});

test("없던 문단은 뒤에 새로 붙인다", () => {
  const after = mergeTasks("# 우리 프로젝트\n\n설명만 있던 파일\n", {
    goal: "목표 생김", subgoals: [{ text: "하나", done: false }], data: [],
  });
  assert.ok(after.includes("# 목표"), after);
  assert.ok(after.includes("## 세부 목표"), after);
  assert.ok(after.includes("설명만 있던 파일"), after);
});

test("폴더에서 읽고 쓰기 (.claude/CLAUDE.md를 만든다)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aio-tasks-"));
  try {
    const empty = readTasks(dir);
    assert.equal(empty.exists, false);
    assert.equal(empty.goal, "");
    assert.equal(empty.file, path.join(dir, ".claude", "CLAUDE.md"));

    const saved = writeTasks(dir, { goal: "첫 목표", subgoals: [{ text: "ㄱ", done: false }], data: [] });
    assert.equal(saved.exists, true);
    assert.equal(saved.goal, "첫 목표");
    assert.ok(fs.existsSync(path.join(dir, ".claude", "CLAUDE.md")));

    // 손으로 고친 뒤에도 그대로 읽힙니다
    fs.appendFileSync(saved.file, "\n## 데이터 경로\n- `/tmp/x` — 손으로 추가\n");
    const again = readTasks(dir);
    assert.deepEqual(again.data, [{ path: "/tmp/x", note: "손으로 추가" }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("프로젝트 바로 밑의 CLAUDE.md가 있으면 그쪽을 쓴다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aio-tasks-"));
  try {
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# 목표\n\n루트 파일\n");
    assert.equal(findFile(dir), path.join(dir, "CLAUDE.md"));
    assert.equal(readTasks(dir).goal, "루트 파일");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
