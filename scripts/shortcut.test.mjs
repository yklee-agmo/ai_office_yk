// node --test scripts/shortcut.test.mjs
// Pure builders only: no shortcut is created.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as sc from "./shortcut.mjs";

test("icoFromPng wraps the PNG in a one-image icon directory", () => {
  const png = fs.readFileSync(sc.ICON_PNG);
  const ico = sc.icoFromPng(png);
  assert.equal(ico.readUInt16LE(2), 1); // icon
  assert.equal(ico.readUInt16LE(4), 1); // one image
  assert.equal(ico.readUInt8(6), png.readUInt32BE(16)); // width
  assert.equal(ico.readUInt32LE(14), png.length);
  assert.equal(ico.readUInt32LE(18), 22);
  assert.ok(ico.subarray(22).equals(png));
  assert.throws(() => sc.icoFromPng(Buffer.from("not a png at all, really")), /not a PNG/);
});

test("openVbs runs `node office.mjs open` hidden, quotes doubled for VBScript", () => {
  const vbs = sc.openVbs({ node: "C:\Program Files\nodejs\node.exe", office: "C:\Users\Kim Lee\ai office\scripts\office.mjs", repo: "C:\Users\Kim Lee\ai office" });
  assert.match(vbs, /^sh\.CurrentDirectory = "C:\Users\Kim Lee\ai office"\r$/m);
  const run = vbs.split("\r\n").find((l) => l.startsWith("sh.Run "));
  assert.equal(run, 'sh.Run """C:\Program Files\nodejs\node.exe"" ""C:\Users\Kim Lee\ai office\scripts\office.mjs"" open", 0, False');
});

test("desktopEntry: Exec quotes paths with spaces and escapes per the spec", () => {
  const text = sc.desktopEntry({ node: "/usr/bin/node", office: "/home/kim/my repo/scripts/office.mjs", repo: "/home/kim/my repo", icon: "/home/kim/my repo/web/public/sprites/icon_star.png" });
  assert.match(text, /^\[Desktop Entry\]\nType=Application\n/);
  assert.match(text, /^Exec=\/usr\/bin\/node "\/home\/kim\/my repo\/scripts\/office\.mjs" open$/m);
  assert.match(text, /^Terminal=false$/m);
  assert.match(text, /^Icon=\/home\/kim\/my repo\/web\/public\/sprites\/icon_star\.png$/m);
  assert.equal(sc.desktopQuote('/a/$x"y'), '"/a/\\$x\\"y"');
  assert.equal(sc.desktopQuote("/plain/path"), "/plain/path");
});

test("app menu / start menu locations follow XDG_DATA_HOME and APPDATA", () => {
  assert.equal(sc.applicationsDir({ XDG_DATA_HOME: "/tmp/xdg" }).replaceAll("\\", "/"), "/tmp/xdg/applications");
  assert.equal(sc.startMenuDir({ APPDATA: "C:\\Users\\Kim\\AppData\\Roaming" }), "C:\\Users\\Kim\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs");
});
