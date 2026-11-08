// 오피스를 열 때 쓰는 브라우저 창 옵션 (화면에 꽉 차게).
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appWindowFlags, setFullScreenPlacement } from "./office.mjs";

test("화면 크기를 알면 그 크기로 꽉 채워 연다", () => {
  const flags = appWindowFlags("http://127.0.0.1:4848", { w: 2560, h: 1400 }, "/home/u/.ai-office/browser");
  assert.ok(flags.includes("--app=http://127.0.0.1:4848"));
  assert.ok(flags.includes("--start-maximized"));
  assert.ok(flags.includes("--window-position=0,0"));
  assert.ok(flags.includes("--window-size=2560,1400"));
  // 크롬이 앱 창 크기를 기억해 두고 옵션보다 우선하므로, 오피스 전용 프로필을 씁니다
  assert.ok(flags.includes("--user-data-dir=/home/u/.ai-office/browser"), flags.join(" "));
});

test("화면 크기를 못 알아내도 최대화로 연다", () => {
  const flags = appWindowFlags("http://x", null);
  assert.ok(flags.includes("--start-maximized"));
  assert.ok(flags.some((f) => f.startsWith("--window-size=")), flags.join(" "));
  assert.ok(!flags.some((f) => f.startsWith("--window-position=")), flags.join(" "));
});

test("프로필 자리를 안 주면 그 옵션은 빠진다 (브라우저 기본 프로필)", () => {
  const flags = appWindowFlags("http://x", null, null);
  assert.ok(!flags.some((f) => f.startsWith("--user-data-dir=")), flags.join(" "));
});

test("열 때마다 기억해 둔 창 크기를 화면 전체로 되돌린다", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aio-prefs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "Default", "Preferences");

  // 프로필이 아직 없을 때
  assert.equal(setFullScreenPlacement(file, "http://127.0.0.1:4848", { w: 1920, h: 1200 }), true);
  const first = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(first.browser.app_window_placement["127"]["0"]["0"]["1_/"],
    { left: 0, top: 0, right: 1920, bottom: 1200, maximized: true });

  // 사용자가 작게 줄여 둔 뒤에도 다시 화면 전체로
  first.browser.app_window_placement["127"]["0"]["0"]["1_/"] =
    { left: 300, top: 200, right: 1100, bottom: 800, maximized: false, work_area_right: 1920 };
  fs.writeFileSync(file, JSON.stringify(first));
  setFullScreenPlacement(file, "http://127.0.0.1:4848", { w: 1920, h: 1200 });
  const again = JSON.parse(fs.readFileSync(file, "utf8")).browser.app_window_placement["127"]["0"]["0"]["1_/"];
  assert.equal(again.right, 1920);
  assert.equal(again.bottom, 1200);
  assert.equal(again.maximized, true);
  assert.equal(again.work_area_right, 1920); // 크롬이 쓰던 다른 값은 건드리지 않습니다
});

test("화면 크기를 모르면 프로필을 건드리지 않는다", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aio-prefs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "Default", "Preferences");
  assert.equal(setFullScreenPlacement(file, "http://127.0.0.1:4848", null), false);
  assert.equal(fs.existsSync(file), false);
});
