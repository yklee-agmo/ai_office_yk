#!/usr/bin/env node
// Runs the Office Node server and the Vite dev server together (Ctrl+C stops both).
import { spawn } from "node:child_process";

const procs = [
  spawn(process.execPath, ["--watch", "server/index.ts"], { stdio: "inherit" }),
  spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["vite"], { stdio: "inherit", shell: process.platform === "win32" }),
];
const stop = () => {
  for (const p of procs) p.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const p of procs) p.on("exit", (code) => code && stop());
