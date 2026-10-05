#!/usr/bin/env node
// Plays fake Claude Code hook events against a local server so the office can be checked
// without real sessions:  node scripts/demo.mjs [--fast]
// Use a throwaway server so the demo does not end up in your real office data:
//   AI_OFFICE_HOME=/tmp/aio-demo AI_OFFICE_PORT=4849 node server/index.ts
//   AI_OFFICE_PORT=4849 node scripts/demo.mjs
const PORT = Number(process.env.AI_OFFICE_PORT ?? 4848);
const FAST = process.argv.includes("--fast");
const wait = (ms) => new Promise((r) => setTimeout(r, FAST ? ms / 10 : ms));

async function send(session_id, hook_event_name, extra = {}) {
  await fetch(`http://127.0.0.1:${PORT}/api/hook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_id, hook_event_name, cwd: extra.cwd ?? "C:/work/ai_office_yk", ...extra }),
  });
}

const tools = [
  ["Read", { file_path: "docs/SPEC.md" }], ["Edit", { file_path: "server/index.ts" }],
  ["Bash", { command: "npm test" }], ["Grep", { pattern: "Farmer" }], ["Write", { file_path: "web/src/office.ts" }],
];

async function session(id, cwd, turns, opts = {}) {
  await send(id, "SessionStart", { cwd, source: "startup" });
  await wait(2500);
  for (let t = 0; t < turns; t++) {
    await send(id, "UserPromptSubmit", { cwd, prompt: opts.prompt ?? "로그인 API 버그 고쳐줘" });
    await wait(3000);
    if (opts.subagents) {
      for (let i = 0; i < opts.subagents; i++) {
        const type = ["Explore", "Plan", "general-purpose"][i % 3];
        await send(id, "PreToolUse", { cwd, tool_name: "Agent", tool_use_id: `${id}-agent${i}`,
          tool_input: { subagent_type: type, description: `${type} 작업` } });
        await send(id, "SubagentStart", { cwd, agent_id: `${id}-a${i}`, agent_type: type });
        await wait(600);
      }
    }
    for (let i = 0; i < 6; i++) {
      const [tool_name, tool_input] = tools[(i + t) % tools.length];
      await send(id, "PreToolUse", { cwd, tool_name, tool_input });
      await wait(1800);
      await send(id, "PostToolUse", { cwd, tool_name, tool_input });
    }
    if (opts.subagents) {
      for (let i = 0; i < opts.subagents; i++) {
        await send(id, "SubagentStop", { cwd, agent_id: `${id}-a${i}`, agent_type: "x" });
        await wait(1500);
      }
    }
    if (opts.permission) {
      await send(id, "PermissionRequest", { cwd, tool_name: "Bash" });
      await wait(5000);
    }
    await send(id, "Stop", { cwd });
    await wait(6000);
  }
  if (opts.rateLimit) await send(id, "StopFailure", { cwd, error_type: "rate_limit" });
  if (opts.end) {
    await wait(4000);
    await send(id, "SessionEnd", { cwd, reason: "prompt_input_exit" });
  }
}

const runs = [
  session("demo-1", "C:/work/ai_office_yk", 3, { subagents: 3 }),
  (async () => { await wait(1500); await session("demo-2", "C:/work/farm-sensor", 2, { permission: true }); })(),
  (async () => { await wait(3000); await session("demo-3", "/home/lee/research/m2mamba", 2, { rateLimit: true }); })(),
  (async () => { await wait(5000); await session("demo-4", "C:/work/agmo-web", 1, { end: true }); })(),
];
await Promise.all(runs);
console.log("demo finished");
