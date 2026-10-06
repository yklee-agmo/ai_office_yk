import assert from "node:assert/strict";
import { test } from "node:test";
import type { MemorySummary } from "../shared/types.ts";
import { manualSection, parseSummaryJson, redact, renderMemory } from "./memory.ts";

const summary = (over: Partial<MemorySummary>): MemorySummary => ({
  id: "x", sessionId: "s", floor: "f", project: "farm", name: "보리", from: 0, to: new Date(2026, 9, 5).getTime(),
  title: "로그인 버그 수정", decisions: ["토큰 만료는 서버에서 검사"], progress: ["auth.ts 수정"], todo: ["테스트 추가"],
  notes: ["로컬 DB는 5433 포트"], createdAt: 0, ...over,
});

test("secrets are masked", () => {
  const out = redact("token: ghp_abcdefghijklmnopqrstuvwxyz0123456789 and password=hunter2hunter2 sk-ant-api03-abcdefghijklmnop");
  assert.ok(!out.includes("ghp_abc"));
  assert.ok(!out.includes("hunter2hunter2"));
  assert.ok(!out.includes("sk-ant-api03"));
});

test("the model answer is parsed even with text around the JSON", () => {
  const r = parseSummaryJson('요약입니다:\n{"title":"API 정리","decisions":["a"],"progress":[],"todo":["b","c"],"notes":[]}\n끝');
  assert.equal(r?.title, "API 정리");
  assert.deepEqual(r?.todo, ["b", "c"]);
  assert.equal(parseSummaryJson("no json"), null);
  assert.equal(parseSummaryJson('{"title":""}'), null);
});

test("memory.md keeps the manual notes and lists the newest work first", () => {
  const old = "# 프로젝트 기억\n\n## 결정사항\n- 옛날\n\n## 직접 메모\n- 배포는 금요일 금지\n- 담당: 이영규\n";
  const md = renderMemory("farm", [summary({ title: "새 작업" }), summary({ title: "이전 작업", todo: ["예전 일"] })], old);
  assert.match(md, /^# 프로젝트 기억 — farm/);
  assert.ok(md.indexOf("새 작업") < md.indexOf("이전 작업"));
  assert.match(md, /## 직접 메모\n- 배포는 금요일 금지\n- 담당: 이영규/);
  assert.ok(!md.includes("- 옛날")); // generated sections are rebuilt
  assert.match(md, /## 남은 일\n- 테스트 추가\n- 예전 일/);
  assert.match(md, /10-05 보리: 토큰 만료는 서버에서 검사/);
});

test("the manual notes survive but the nesting an older template left behind does not", () => {
  // what the old renderer produced: its header ended with the heading text, so each rewrite kept the whole
  // previous file under "직접 메모" - one more copy of memory.md inside memory.md every time
  const nested = [
    "# 프로젝트 기억 — farm", "", "> 자동 생성 ('## 직접 메모' 섹션만 유지)", "",
    "## 남은 일", "- 새 일", "", "## 최근 작업", "- 10-06 보리 — **최신 작업**", "",
    "## 직접 메모", "- 배포는 금요일 금지", "",
    "## 최근 작업", "- 10-01 보리 — **지난 작업**", "",
    "## 직접 메모", "- 배포는 금요일 금지", "",
  ].join("\n");
  assert.equal(manualSection(nested), "- 배포는 금요일 금지\n");

  const md = renderMemory("farm", [summary({ title: "새 작업" })], nested);
  assert.match(md, /## 직접 메모\n- 배포는 금요일 금지/);
  assert.equal(md.match(/## 직접 메모/g)?.length, 1);
  assert.equal(md.match(/## 최근 작업/g)?.length, 1);
  assert.ok(!md.includes("지난 작업"));
  // and it is now stable: rendering the result again changes nothing
  assert.equal(renderMemory("farm", [summary({ title: "새 작업" })], md), md);
});

test("the heading mentioned in the file's own header is not mistaken for the section", () => {
  const md = renderMemory("farm", [summary({})], null);
  assert.equal(manualSection(md), "(팀이 직접 남기는 메모. 이 섹션은 자동 정리 때도 그대로 유지됩니다.)\n");
  assert.equal(manualSection("# 기억\n\n## 결정사항\n- a\n"), null);
});

test("an empty project gets a valid skeleton", () => {
  const md = renderMemory("new", [], null);
  assert.match(md, /## 남은 일\n- \(아직 없음\)/);
  assert.match(md, /## 직접 메모\n/);
});

test("a quiet session is summarized into SQLite, .office/history, memory.md and the search index", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { Store } = await import("./store.ts");
  const { SearchIndex } = await import("./transcripts.ts");
  const { Memory } = await import("./memory.ts");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "office-mem-"));
  try {
    const root = path.join(tmp, "farm");
    fs.mkdirSync(path.join(root, ".office"), { recursive: true });
    fs.writeFileSync(path.join(root, ".office", "memory.md"), "## 직접 메모\n- 손으로 쓴 메모\n");
    const transcript = path.join(tmp, "t.jsonl");
    const line = (type: string, content: unknown, i: number) =>
      JSON.stringify({ type, timestamp: new Date(Date.UTC(2026, 9, 5, 1, i)).toISOString(), message: { id: `m${i}`, role: type, content } });
    fs.writeFileSync(transcript, [
      line("user", "로그인 버그 고쳐줘", 0), line("assistant", [{ type: "text", text: "auth.ts를 봤어요" }], 1),
      line("user", "테스트도 추가해", 2), line("assistant", [{ type: "text", text: "추가했어요" }], 3),
    ].join("\n") + "\n");
    // fake `claude -p --output-format json`: answers with a fixed summary, checks it got the digest on stdin
    const fake = path.join(tmp, "fake-claude.mjs");
    fs.writeFileSync(fake, `let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const ok=d.includes("로그인 버그");` +
      `console.log(JSON.stringify({result: ok ? '{"title":"로그인 버그 수정","decisions":["토큰은 서버에서 검사"],"progress":["auth.ts"],"todo":["E2E"],"notes":[]}' : "none"}))})`);
    const store = new Store(path.join(tmp, "office.db"));
    const index = new SearchIndex(store.raw);
    const floors = { get: (k: string) => (k === "f1" ? { key: "f1", name: "farm", cwd: root, number: 1 } : undefined) };
    const accounts = { pickAvailable: () => "main", configDir: () => undefined };
    const memory = new Memory({ store, index, home: tmp, floors: floors as never, accounts: accounts as never, claude: [process.execPath, fake] });
    const session = { id: "s1", floor: "f1", project: "farm", name: "보리", transcript } as never;
    memory.setSessionLookup(() => session);

    const m = await memory.summarize("s1");
    assert.equal(m?.title, "로그인 버그 수정");
    assert.equal(store.summaries("f1").length, 1);
    const md = fs.readFileSync(path.join(root, ".office", "memory.md"), "utf8");
    assert.match(md, /## 남은 일\n- E2E/);
    assert.match(md, /손으로 쓴 메모/);
    const hist = fs.readdirSync(path.join(root, ".office", "history"));
    assert.equal(hist.length, 1);
    assert.equal(index.search("토큰은 서버", { floor: "f1" })[0]?.kind, "summary");
    // nothing new in the transcript -> no second summary
    assert.equal(await memory.summarize("s1"), null);

    // another PC: a fresh DB picks the summary up from .office/history
    const store2 = new Store(path.join(tmp, "office2.db"));
    const memory2 = new Memory({ store: store2, index: new SearchIndex(store2.raw), home: tmp, floors: floors as never, accounts: accounts as never });
    assert.equal(memory2.importHistory("f1"), 1);
    assert.equal(memory2.importHistory("f1"), 0);
    store.raw.close();
    store2.raw.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
