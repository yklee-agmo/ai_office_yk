// node --test scripts/service.test.mjs
// Pure builders only: nothing is registered, written or started.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import * as svc from "./service.mjs";

const WIN = {
  node: "C:\\Program Files\\nodejs\\node.exe",
  server: "C:\\Users\\Kim Lee\\ai office\\server\\index.ts",
  repo: "C:\\Users\\Kim Lee\\ai office",
  log: "C:\\Users\\Kim Lee\\.ai-office\\server.log",
};

test("cmdLine quotes every path inside cmd /c \"...\"", () => {
  assert.equal(
    svc.cmdLine(WIN),
    'cmd /c ""C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Kim Lee\\ai office\\server\\index.ts" >> "C:\\Users\\Kim Lee\\.ai-office\\server.log" 2>&1"',
  );
  assert.throws(() => svc.cmdLine({ ...WIN, repo: "x", server: "C:\\100%\\index.ts" }), /not supported/);
});

test("vbsScript doubles quotes, sets cwd/env, runs hidden without waiting", () => {
  const vbs = svc.vbsScript({ ...WIN, env: { AI_OFFICE_PORT: "5000" } });
  assert.match(vbs, /^sh\.CurrentDirectory = "C:\\Users\\Kim Lee\\ai office"\r$/m);
  assert.match(vbs, /^sh\.Environment\("Process"\)\("AI_OFFICE_PORT"\) = "5000"\r$/m);
  const runLine = vbs.split("\r\n").find((l) => l.startsWith("sh.Run "));
  assert.equal(
    runLine,
    'sh.Run "cmd /c """"C:\\Program Files\\nodejs\\node.exe"" ""C:\\Users\\Kim Lee\\ai office\\server\\index.ts"" >> ""C:\\Users\\Kim Lee\\.ai-office\\server.log"" 2>&1""", 0, False',
  );
  assert.ok(!svc.vbsScript(WIN).includes("Environment"), "no env lines when none set");
  assert.equal(svc.vbsString('a"b'), '"a""b"');
});

test("vbsBytes is UTF-16LE with BOM", () => {
  const b = svc.vbsBytes("한");
  assert.deepEqual([...b.subarray(0, 2)], [0xff, 0xfe]);
  assert.equal(b.subarray(2).toString("utf16le"), "한");
});

test("schtasksArgs is a plain argv for a per-user logon task", () => {
  const vbs = "C:\\Users\\Kim Lee\\.ai-office\\start-server.vbs";
  assert.deepEqual(svc.schtasksArgs(vbs), [
    "/Create", "/F", "/TN", "AI Office", "/SC", "ONLOGON", "/RL", "LIMITED",
    "/TR", 'wscript.exe "C:\\Users\\Kim Lee\\.ai-office\\start-server.vbs"',
  ]);
});

test("startupFile lives in the user's Startup folder", () => {
  assert.equal(
    svc.startupFile({ APPDATA: "C:\\Users\\Kim\\AppData\\Roaming" }),
    "C:\\Users\\Kim\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\AI Office.vbs",
  );
});

test("systemdUnit: ExecStart quoting, Environment, Restart, logs", () => {
  const unit = svc.systemdUnit({
    node: "/usr/bin/node",
    server: "/home/kim/ai office/server/index.ts",
    repo: "/home/kim/ai office",
    log: "/home/kim/.ai-office/server.log",
    env: { AI_OFFICE_PORT: "5000", AI_OFFICE_HOME: "/data/my office" },
  });
  const lines = unit.split("\n");
  assert.ok(lines.includes('ExecStart=/usr/bin/node "/home/kim/ai office/server/index.ts"'));
  assert.ok(lines.includes('WorkingDirectory="/home/kim/ai office"'));
  assert.ok(lines.includes("Environment=AI_OFFICE_PORT=5000"));
  assert.ok(lines.includes('Environment="AI_OFFICE_HOME=/data/my office"'));
  assert.ok(lines.includes("Restart=on-failure"));
  assert.ok(lines.includes("RestartSec=5"));
  assert.ok(lines.includes("StandardOutput=append:/home/kim/.ai-office/server.log"));
  assert.ok(lines.includes("StandardError=append:/home/kim/.ai-office/server.log"));
  assert.ok(lines.includes("WantedBy=default.target"));
  assert.ok(lines.some((l) => l.startsWith("Description=")));
  const bare = svc.systemdUnit({ node: "/n", server: "/s", repo: "/r", log: "/l" });
  assert.ok(!bare.includes("Environment="), "no Environment lines when none set");
  assert.equal(svc.systemdQuote("/a/100%"), "/a/100%%");
  assert.equal(svc.systemdQuote('/a b/"x"'), '"/a b/\\"x\\""');
});

test("log path and env follow AI_OFFICE_HOME / AI_OFFICE_PORT", () => {
  const home = path.join(os.tmpdir(), "office home");
  assert.equal(svc.logFile({ AI_OFFICE_HOME: home }), path.join(path.resolve(home), "server.log"));
  assert.equal(svc.vbsFile({ AI_OFFICE_HOME: home }), path.join(path.resolve(home), "start-server.vbs"));
  assert.equal(svc.logFile({}), path.join(os.homedir(), ".ai-office", "server.log"));
  assert.equal(svc.port({}), 4848);
  assert.equal(svc.port({ AI_OFFICE_PORT: "5000" }), 5000);
  assert.deepEqual(svc.serviceEnv({ AI_OFFICE_PORT: "5000", PATH: "x" }), { AI_OFFICE_PORT: "5000" });
});

test("parseNetstat finds LISTENING pids on the port only", () => {
  const text = [
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    127.0.0.1:4848         0.0.0.0:0              LISTENING       1234",
    "  TCP    127.0.0.1:48480        0.0.0.0:0              LISTENING       999",
    "  TCP    127.0.0.1:4848         127.0.0.1:50000        ESTABLISHED     1234",
    "  TCP    [::]:4848              [::]:0                 LISTENING       1234",
  ].join("\r\n");
  assert.deepEqual(svc.parseNetstat(text, 4848), [1234]);
});

test("tail keeps the last n lines", () => {
  assert.equal(svc.tail("a\nb\nc\n", 2), "b\nc");
});
