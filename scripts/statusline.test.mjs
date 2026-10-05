import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as sl from "./statusline.mjs";
import { NODE } from "./hooks.mjs";

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aio-statusline-"));
  process.env.AI_OFFICE_HOME = path.join(dir, "office");
  return { dir, file: path.join(dir, "claude", "settings.json") };
}
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

test("install keeps the previous status line, re-install does not lose it, uninstall puts it back", () => {
  const { dir, file } = tmp();
  try {
    const prev = { type: "command", command: "node other-statusline.cjs", padding: 1 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ model: "x", statusLine: prev }));

    const r = sl.install(file);
    assert.equal(r.ok, true);
    assert.equal(r.previous, prev.command);
    assert.ok(r.backup && fs.existsSync(r.backup));
    const s = read(file);
    assert.match(s.statusLine.command, /scripts\/statusline\.mjs"$/);
    assert.equal(s.statusLine.padding, 1);
    assert.equal(s.model, "x", "other settings stay");

    sl.install(file); // again: our own line must not become "previous"
    assert.equal(sl.status(file).previous, prev.command);

    assert.equal(sl.uninstall(file).removed, true);
    assert.deepEqual(read(file).statusLine, prev);
    assert.equal(sl.uninstall(file).removed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("without an earlier status line, uninstall removes ours", () => {
  const { dir, file } = tmp();
  try {
    sl.install(file);
    assert.equal(sl.status(file).previous, null);
    sl.uninstall(file);
    assert.equal(read(file).statusLine, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the label names the farmer and its floor", () => {
  const sessions = [{ id: "a", name: "보리", floor: "k" }, { id: "b", name: "콩이", floor: "z" }];
  const floors = [{ key: "k", name: "ai_office", number: 3 }];
  assert.equal(sl.label("a", sessions, floors), "🌾 보리 · 3F ai_office");
  assert.equal(sl.label("b", sessions, floors), "🌾 콩이");
  assert.equal(sl.label("c", sessions, floors), null);
  assert.equal(sl.label("a", null, null), null, "office down");
});

test("the status line runs the absolute node; a bare node is reported as not ok", () => {
  const { dir, file } = tmp();
  try {
    sl.install(file);
    const s = read(file);
    assert.ok(s.statusLine.command.startsWith(`"${NODE}" `));
    s.statusLine.command = `node "${sl.SCRIPT}"`;
    fs.writeFileSync(file, JSON.stringify(s));
    assert.equal(sl.status(file).installed, true);
    assert.equal(sl.status(file).ok, false);
    assert.equal(sl.install(file).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
