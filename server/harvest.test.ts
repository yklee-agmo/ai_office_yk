import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Harvest, harvestKind, scanMedia } from "./harvest.ts";

test("media kinds by extension", () => {
  assert.equal(harvestKind("out/plot.PNG"), "image");
  assert.equal(harvestKind("render.mp4"), "video");
  assert.equal(harvestKind("scene.glb"), "model");
  assert.equal(harvestKind("report.pdf"), "doc");
  assert.equal(harvestKind("server.ts"), null);
});

test("end of turn: media changed since the prompt, outside dependency folders", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aio-harvest-"));
  try {
    const old = path.join(root, "old.png");
    fs.writeFileSync(old, "x");
    const past = (Date.now() - 3_600_000) / 1000;
    fs.utimesSync(old, past, past);
    fs.mkdirSync(path.join(root, "out", "renders"), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(root, "out", "renders", "frame.png"), "png");
    fs.writeFileSync(path.join(root, "out", "clip.mp4"), "mp4");
    fs.writeFileSync(path.join(root, "out", "notes.txt"), "not media");
    fs.writeFileSync(path.join(root, "node_modules", "pkg", "logo.png"), "dep");

    const h = new Harvest();
    assert.deepEqual(await h.endOfTurn("s1", root), []); // no prompt seen: nothing to compare with
    h.turnStarted("s1", Date.now() - 60_000);
    const files = await h.endOfTurn("s1", root);
    assert.deepEqual(files.map((f) => f.rel).sort(), ["out/clip.mp4", "out/renders/frame.png"]);
    assert.deepEqual(files.map((f) => f.kind).sort(), ["image", "video"]);

    const list = h.merge(undefined, files)!;
    assert.equal(list.length, 2);
    assert.equal(h.merge(list, files), null); // same files again: no change
    assert.equal((await scanMedia(root, 0)).length, 3); // old.png too, never node_modules
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
