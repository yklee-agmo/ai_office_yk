import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FloorView, MemorySummary } from "../shared/types.ts";
import { isoWeek, loadConfig, matchProject, Notion, renderEntry } from "./notion.ts";
import type { NotionConfig } from "./notion.ts";
import { Store } from "./store.ts";

// a team table like the one in ~/.ai-office/notion.json (fake page IDs)
const config: NotionConfig = {
  pages: { owner: "owner00000000000000000000000000", weekly: "weekly0000000000000000000000000", daily: "3d54a2561dae80958657ecab28fe6f33" },
  projects: [
    { no: 1, name: "과수 환경 내 레이더를 이용한 이동 및 고정 물체 검출", short: "레이더", pageId: "p1", location: "", match: ["radar_base_obstacle_detection", "20260902"] },
    { no: 2, name: "과수 환경 내 깊이 추정 학습 모델 개발", short: "깊이추정", pageId: "p2", location: "", match: ["depth_estimation"] },
    { no: 3, name: "과수 환경 내 2차원 영역 분할 및 Out-of-Distribution 모델 개발", short: "영역분할-OOD", pageId: "p3", location: "", match: ["seg_ood_agmo"] },
  ],
};

test("the template in the repo counts as not configured", () => {
  assert.equal(loadConfig(path.join(import.meta.dirname, "..", "config", "notion.example.json")), null);
  assert.equal(loadConfig(path.join(os.tmpdir(), "no-such-notion.json")), null);
});

test("ISO week labels match the 주간보고 page titles", () => {
  assert.equal(isoWeek(new Date(2026, 8, 28).getTime()), "2026-W40"); // Mon
  assert.equal(isoWeek(new Date(2026, 9, 2).getTime()), "2026-W40"); // Fri
  assert.equal(isoWeek(new Date(2026, 9, 5).getTime()), "2026-W41");
  assert.equal(isoWeek(new Date(2027, 0, 1).getTime()), "2026-W53");
});

test("a floor maps to its project by folder name", () => {
  const f = (cwd: string, name = path.basename(cwd)): FloorView => ({ key: `local:${cwd}`, name, cwd, number: 1 });
  assert.equal(matchProject(config.projects, f("/home/yklee/agmo/radar_base_obstacle_detection/20260902"))?.no, 1);
  assert.equal(matchProject(config.projects, f("/home/oem/yklee/seg_ood_agmo"))?.short, "영역분할-OOD");
  assert.equal(matchProject(config.projects, f("C:/Users/lee/Desktop/ai_office_yk")), null);
});

test("daily-log entries follow the team format", () => {
  const md = renderEntry({ short: "깊이추정" }, {
    title: "보드 실측", progress: ["e2e 26.4 fps"],
    to: new Date(2026, 9, 2, 11, 27).getTime(),
  });
  assert.equal(md, "- [11:27] 깊이추정 · 보드 실측 — e2e 26.4 fps");
});

function setup(answer: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "office-notion-"));
  const root = path.join(tmp, "seg_ood_agmo");
  fs.mkdirSync(root);
  const fake = path.join(tmp, "fake-claude.mjs");
  // records the prompt it got, answers like `claude -p --output-format json`
  fs.writeFileSync(fake, `import fs from "node:fs";let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{` +
    `fs.appendFileSync(${JSON.stringify(path.join(tmp, "prompts.txt"))}, d + "=====END=====");` +
    `console.log(JSON.stringify({result: ${JSON.stringify(answer)}}))})`);
  const store = new Store(":memory:");
  const floor: FloorView = { key: "github.com/x/seg_ood_agmo", name: "seg_ood_agmo", cwd: root, number: 1 };
  const floors = { get: (k: string) => (k === floor.key ? floor : undefined), list: () => [floor] };
  const accounts = { pickAvailable: () => "main", configDir: () => undefined };
  const notion = new Notion({
    store, floors: floors as never, config: config as NotionConfig,
    oneshot: { accounts: accounts as never, home: tmp, claude: [process.execPath, fake] },
  });
  const summary = (id: string, over: Partial<MemorySummary> = {}): MemorySummary => ({
    id, sessionId: "s", floor: floor.key, project: "seg", name: "보리", from: 0, to: new Date(2026, 9, 5, 15, 0).getTime(),
    title: "평가지표 정리", decisions: ["주지표 4개"], progress: ["문서 작성"], todo: ["ONNX"], notes: [], createdAt: 0, ...over,
  });
  return { tmp, root, notion, summary, prompts: () => fs.readFileSync(path.join(tmp, "prompts.txt"), "utf8") };
}

test("confirm mode queues entries; sending appends them to the day's page by ID", async () => {
  const t = setup('{"ok":true,"created":false,"page":"https://notion"}');
  try {
    assert.equal(t.notion.mode, "confirm");
    assert.equal(t.notion.onSummary(t.summary("a", { progress: [] })), null); // nothing done -> no log
    const e = t.notion.onSummary(t.summary("a"))!;
    assert.equal(e.markdown, "- [15:00] 영역분할-OOD · 평가지표 정리 — 문서 작성");
    assert.equal(t.notion.onSummary(t.summary("a")), null); // same summary only once
    assert.equal(t.notion.view().queue[0].status, "pending");
    const r = await t.notion.send();
    assert.deepEqual(r, { sent: 1, fallback: 0 }, JSON.stringify(t.notion.view().queue[0]));
    assert.equal(t.notion.view().queue[0].status, "sent");
    assert.equal(t.notion.view().connected, true);
    const p = t.prompts();
    assert.match(p, /3d54a2561dae80958657ecab28fe6f33/); // 일일정리 by ID
    assert.match(p, /"2026-10-05"/);
    assert.match(p, /insert_content/);
    assert.ok(!fs.existsSync(path.join(t.root, "주간업무_전달.md")));
  } finally {
    fs.rmSync(t.tmp, { recursive: true, force: true });
  }
});

test("preview shows the day's lines; the approved (edited) text is what gets written", async () => {
  const t = setup('{"ok":true,"created":false,"page":"https://notion"}');
  try {
    const a = t.notion.onSummary(t.summary("a"))!;
    const b = t.notion.onSummary(t.summary("b", { title: "두 번째", to: new Date(2026, 9, 5, 16, 30).getTime() }))!;
    const [g] = t.notion.preview([a.id, b.id]);
    assert.equal(g.date, "2026-10-05");
    assert.deepEqual(g.ids, [a.id, b.id]);
    assert.equal(g.markdown.split("\n").length, 2);
    assert.deepEqual(await t.notion.send(g.ids, { "2026-10-05": "- [16:30] 영역분할-OOD · 하루 정리 (고쳐 씀)" }), { sent: 2, fallback: 0 });
    assert.match(t.prompts(), /하루 정리 \(고쳐 씀\)/);
    assert.doesNotMatch(t.prompts(), /두 번째/);
    assert.deepEqual(t.notion.preview([a.id, b.id]), []); // sent: nothing left to approve
  } finally {
    fs.rmSync(t.tmp, { recursive: true, force: true });
  }
});

test("Notion unreachable: the entry goes to 주간업무_전달.md with the week and project header", async () => {
  const t = setup('{"ok":false,"error":"no notion tool"}');
  try {
    t.notion.onSummary(t.summary("a"));
    t.notion.onSummary(t.summary("b", { title: "두 번째", to: new Date(2026, 9, 5, 16, 30).getTime() }));
    assert.deepEqual(await t.notion.send(), { sent: 0, fallback: 2 });
    const md = fs.readFileSync(path.join(t.root, "주간업무_전달.md"), "utf8");
    assert.equal(md.match(/^# 2026-W41 · 3\. 영역분할-OOD$/gm)?.length, 1);
    assert.ok(md.indexOf("[15:00]") < md.indexOf("[16:30]"));
    const v = t.notion.view();
    assert.equal(v.connected, false);
    assert.equal(v.queue.every((e) => e.status === "fallback"), true);
    t.notion.skip(v.queue[0].id);
    assert.equal(t.notion.view().queue.filter((e) => e.status === "skipped").length, 1);
  } finally {
    fs.rmSync(t.tmp, { recursive: true, force: true });
  }
});

test("projects that are not in the Notion table, or turned off, are not logged", () => {
  const t = setup("{}");
  try {
    t.notion.setMapping("github.com/x/seg_ood_agmo", null);
    assert.equal(t.notion.onSummary(t.summary("a")), null);
    t.notion.setMapping("github.com/x/seg_ood_agmo", 2);
    assert.equal(t.notion.onSummary(t.summary("b"))?.short, "깊이추정");
    t.notion.setMode("off");
    assert.equal(t.notion.onSummary(t.summary("c")), null);
  } finally {
    fs.rmSync(t.tmp, { recursive: true, force: true });
  }
});
