#!/usr/bin/env node
// `ai-office` - the one command for users (installed by `npm link`, or `npm run office -- <command>`).
// It only wires the existing scripts together: hooks.mjs, service.mjs, accounts.mjs, memory.mjs.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { accountDirs } from "./accounts.mjs";
import * as hooks from "./hooks.mjs";
import * as service from "./service.mjs";
import * as shortcut from "./shortcut.mjs";
import * as statusline from "./statusline.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = () => service.officeHome();
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

const HELP = `AI Office - Claude Code 세션을 농장 오피스로 보여 주는 웹 앱

사용법: ai-office <명령> [인자]

  설치·관리
    install              처음 설치: 화면 빌드 + 모든 Claude 계정에 hook 등록 + 로그인 시 자동 시작 + 바탕화면 아이콘
    update               새 버전 받기 (git pull) + 다시 빌드 + hook 갱신 + 서버 재시작
    uninstall            자동 시작 해제, 서버 중지, hook 제거 (기록은 ~/.ai-office 에 남음)
    status               서버·자동 시작·hook·계정·노션·알림 설정 한눈에 보기

  서버
    open [--tab]         오피스 열기: 서버가 꺼져 있으면 켜고, 앱 창으로 (--tab: 기본 브라우저 탭)
    shortcut [remove]    바탕화면·시작 메뉴(Ubuntu: 앱 목록) 아이콘 만들기 / 지우기
    start | stop | restart
    logs                 서버 로그 마지막 50줄

  Claude 계정 (한도에 걸리면 다른 계정으로 이어서 작업)
    account list
    account add <이름>     계정 폴더 만들기 + hook 등록
    account login <이름>   그 계정으로 브라우저 로그인
    account remove <이름>

  기억 (지난 대화·요약)
    memory search "<키워드>" [--project <폴더>]
    memory show [--project <폴더>]     이 프로젝트의 .office/memory.md

  터미널 상태줄 (Claude Code 아래에 "🌾 보리 · 3F 프로젝트" - 이 터미널이 어느 캐릭터인지)
    statusline [install|uninstall]   기존 상태줄은 그대로 두고 뒤에 붙여요 (install 때 자동)

  노션·알림 설정 (사람마다 다른 값이라 ~/.ai-office 에 저장)
    notion init          노션 설정 파일 만들기 (~/.ai-office/notion.json) - 열어서 페이지 ID 채우기
    notify --to <메일>    알림 메일 받는 주소 (기본: git user.email)

자세한 설명: README.md`;

/** the folder the user ran the command in (npm run moves to the repo; INIT_CWD keeps the original) */
const userCwd = () => process.env.INIT_CWD ?? process.cwd();

function node(script, args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", script), ...args], { stdio: "inherit", cwd: userCwd() });
  if (r.status) process.exitCode = r.status;
  return r.status === 0;
}

function npm(args) {
  const r = spawnSync(NPM, args, { stdio: "inherit", cwd: ROOT, shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`npm ${args.join(" ")} 실패`);
}

/** hooks (and the farmer status line) for every Claude account on this PC (default + ~/.ai-office/accounts/*) */
function hooksAll(action) {
  for (const a of accountDirs()) {
    const file = hooks.settingsFile(a.dir);
    if (action === "install") {
      const r = hooks.install(file);
      console.log(`  ${a.name}: hook ${r.ok ? "설치됨" : "확인 필요"} (${file})`);
    } else {
      const r = hooks.uninstall(file);
      console.log(`  ${a.name}: ${r.removed ? `hook ${r.removed}개 제거` : "제거할 hook 없음"}`);
    }
  }
  statuslineAll(action);
}

function statuslineAll(action) {
  for (const a of accountDirs()) {
    const file = statusline.settingsFile(a.dir);
    if (action === "install") {
      const r = statusline.install(file);
      console.log(`  ${a.name}: 상태줄에 캐릭터 이름 ${r.ok ? "표시" : "확인 필요"}${r.previous ? " (기존 상태줄 유지)" : ""}`);
    } else {
      const r = statusline.uninstall(file);
      console.log(`  ${a.name}: ${r.removed ? "상태줄 원래대로" : "되돌릴 상태줄 없음"}`);
    }
  }
}

const mark = (ok) => (ok ? "✅" : "❌");

async function status() {
  const up = await service.health();
  console.log(`서버        ${mark(up)} http://127.0.0.1:${service.port()} ${up ? "응답 중" : "꺼져 있음 → ai-office start"}`);
  const auto = process.platform === "win32"
    ? fs.existsSync(service.startupFile()) || spawnSync("schtasks", ["/Query", "/TN", service.TASK], { windowsHide: true }).status === 0
    : fs.existsSync(service.unitFile());
  console.log(`자동 시작   ${mark(auto)} ${auto ? "로그인하면 서버가 켜져요" : "꺼져 있음 → ai-office install"}`);
  for (const a of accountDirs()) {
    const s = hooks.status(hooks.settingsFile(a.dir));
    const cred = fs.existsSync(path.join(a.dir, ".credentials.json"));
    const sl = statusline.status(statusline.settingsFile(a.dir)).ok;
    console.log(`계정 ${a.name.padEnd(8)}${mark(s.ok)} hook ${s.ok ? "정상" : s.badNode ? "Node 경로 없음 → ai-office install" : "없음/예전 폴더 → ai-office install"} · ${cred ? "로그인됨" : "로그인 필요"}` +
      ` · 상태줄 ${sl ? "캐릭터 이름 표시" : "없음 (ai-office statusline)"}`);
  }
  const notion = path.join(HOME(), "notion.json");
  const text = fs.existsSync(notion) ? fs.readFileSync(notion, "utf8") : null;
  const state = text === null ? "➖ 설정 안 함 (쓰려면 ai-office notion init)"
    : /<[^>]*페이지 ID>/.test(text) ? "➖ 파일은 있지만 페이지 ID를 아직 안 채움" : "✅ 설정됨";
  console.log(`노션        ${state} ${notion}`);
  let to = "";
  try {
    to = JSON.parse(fs.readFileSync(path.join(HOME(), "notify.json"), "utf8")).to ?? "";
  } catch { /* none */ }
  if (!to) to = spawnSync("git", ["config", "--global", "user.email"], { encoding: "utf8" }).stdout?.trim() ?? "";
  console.log(`알림 메일   ${to ? `✅ ${to}` : "➖ 받는 주소 없음 (ai-office notify --to <메일>)"}`);
  const sc = shortcut.status();
  console.log(`바탕화면    ${sc.current ? "✅ 아이콘 있음" : sc.files.length ? "⚠️ 예전 폴더를 가리켜요 → ai-office shortcut" : "➖ 아이콘 없음 → ai-office shortcut"}`);
  console.log(`기록 위치   ${HOME()}`);
}

/** Chromium-based browser that can open the office as an app window (no tabs / address bar) */
function appBrowser() {
  if (process.platform === "win32") {
    const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    const rel = [["Microsoft", "Edge", "Application", "msedge.exe"], ["Google", "Chrome", "Application", "chrome.exe"]];
    for (const r of rel) for (const root of roots) {
      const p = path.join(root, ...r);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  if (process.platform === "linux") {
    for (const b of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) {
      const r = spawnSync("which", [b], { encoding: "utf8" });
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
    }
  }
  return null;
}

/**
 * 화면 크기 (앱 창을 화면에 꽉 차게 열려고). 알아내지 못하면 null.
 * Wayland나 xdpyinfo가 없는 환경도 있어서 실패해도 조용히 넘어갑니다.
 */
function screenSize() {
  try {
    if (process.platform === "linux") {
      const x = spawnSync("xdpyinfo", [], { encoding: "utf8" });
      const m = x.status === 0 && /dimensions:\s+(\d+)x(\d+)/.exec(x.stdout ?? "");
      if (m) return { w: Number(m[1]), h: Number(m[2]) };
      const r = spawnSync("xrandr", ["--current"], { encoding: "utf8" });
      const m2 = r.status === 0 && /(\d+)x(\d+)\s+[\d.]+\*/.exec(r.stdout ?? "");
      if (m2) return { w: Number(m2[1]), h: Number(m2[2]) };
    }
    if (process.platform === "win32") {
      const ps = spawnSync("powershell", ["-NoProfile", "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; " +
        "$b=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; \"$($b.Width)x$($b.Height)\""],
        { encoding: "utf8", windowsHide: true });
      const m = ps.status === 0 && /(\d+)x(\d+)/.exec(ps.stdout ?? "");
      if (m) return { w: Number(m[1]), h: Number(m[2]) };
    }
  } catch {
    // 못 알아내면 그냥 최대화 옵션만 씁니다
  }
  return null;
}

/**
 * 앱 창을 띄울 때 쓰는 옵션: 화면에 꽉 차게.
 *
 * 크롬은 앱 창 크기를 프로필에 기억해 두고 (browser.app_window_placement) 명령줄 옵션보다 우선합니다.
 * 그래서 이미 띄워 둔 크롬이 있으면 --start-maximized가 무시되고 지난번 크기로 열립니다.
 * 오피스 전용 프로필을 따로 쓰면 그 기억도 우리 것이라, 처음엔 꽉 차게 열리고 그 뒤로도 그 상태를 지킵니다.
 */
export function appWindowFlags(url, size, profileDir) {
  const flags = [`--app=${url}`, "--start-maximized", "--no-first-run", "--no-default-browser-check"];
  if (profileDir) flags.push(`--user-data-dir=${profileDir}`);
  if (size) flags.push("--window-position=0,0", `--window-size=${size.w},${size.h}`);
  else flags.push("--window-size=1600,1000");
  return flags;
}

/**
 * 크롬은 앱 창 크기를 프로필(Preferences)에 적어 두고, 그걸 --window-size나 --start-maximized보다
 * 우선합니다. 그래서 한 번 작게 줄여 두면 다음부터 계속 작게 열립니다.
 * 오피스 전용 프로필이니, 열 때마다 그 기억을 화면 전체로 되돌려 둡니다.
 * 자리는 주소의 호스트에서 나옵니다: 127.0.0.1 → ["127"]["0"]["0"]["1_<경로>"]
 */
export function setFullScreenPlacement(prefsFile, url, size) {
  if (!size) return false;
  const u = new URL(url);
  const parts = u.hostname.split(".");
  const leaf = `${parts.pop()}_${u.pathname || "/"}`;
  let prefs = {};
  try {
    prefs = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
  } catch {
    prefs = {}; // 아직 없는 프로필
  }
  let at = (prefs.browser ??= {}).app_window_placement ??= {};
  for (const part of parts) at = at[part] ??= {};
  at[leaf] = { ...(at[leaf] ?? {}), left: 0, top: 0, right: size.w, bottom: size.h, maximized: true };
  fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
  fs.writeFileSync(prefsFile, JSON.stringify(prefs), "utf8");
  return true;
}

/** Open the office; start the server first when it is not answering (desktop shortcut runs this). */
async function openBrowser(args = []) {
  if (!(await service.health())) await service.startServer();
  const url = `http://127.0.0.1:${service.port()}`;
  const app = args.includes("--tab") ? null : appBrowser();
  const size = screenSize();
  if (app) {
    const profile = path.join(HOME(), "browser");
    fs.mkdirSync(profile, { recursive: true });
    try {
      setFullScreenPlacement(path.join(profile, "Default", "Preferences"), url, size);
    } catch {
      // 못 적어도 창 크기 옵션으로 화면은 채워집니다
    }
    spawn(app, appWindowFlags(url, size, profile), { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } else {
    const [cmd, cargs] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
    spawnSync(cmd, cargs, { stdio: "ignore", windowsHide: true });
  }
  console.log(url);
}

function notionInit() {
  const file = path.join(HOME(), "notion.json");
  if (fs.existsSync(file)) {
    console.log(`이미 있어요: ${file}`);
  } else {
    fs.mkdirSync(HOME(), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "config", "notion.example.json"), file);
    console.log(`만들었어요: ${file}`);
  }
  console.log(`이 파일을 열어 내 노션 페이지 ID(페이지 URL 끝 32자리)와 프로젝트 표를 채운 뒤,
오피스의 📒 노션 카드에서 [연결 확인]을 누르세요. 노션은 Claude 계정의 claude.ai 노션 커넥터로 접근해요.`);
}

function notifyTo(args) {
  const i = args.indexOf("--to");
  const to = i >= 0 ? args[i + 1] : undefined;
  if (!to || !/^[^\s@]+@[^\s@]+$/.test(to)) throw new Error("사용법: ai-office notify --to <메일 주소>");
  const file = path.join(HOME(), "notify.json");
  let cur = {};
  try {
    cur = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch { /* new */ }
  fs.mkdirSync(HOME(), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...cur, to }, null, 2) + "\n");
  console.log(`알림 메일 받는 주소: ${to} (${file}). 적용: ai-office restart`);
}

export async function main(args) {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case "install":
      console.log("1/4 화면 빌드");
      if (!fs.existsSync(path.join(ROOT, "node_modules"))) npm(["install"]);
      npm(["run", "build"]);
      console.log("2/4 Claude 계정에 hook 등록 (설정 파일은 먼저 백업)");
      hooksAll("install");
      console.log("3/4 자동 시작 등록 + 서버 시작");
      await service.main(["install"]);
      console.log("4/4 바탕화면 아이콘");
      try {
        shortcut.install();
      } catch (e) {
        console.log(`  아이콘을 만들지 못했어요 (${e instanceof Error ? e.message : e}) - 나중에: ai-office shortcut`);
      }
      console.log("\n설치 끝. 바탕화면의 AI Office 아이콘 또는 ai-office open / 상태: ai-office status");
      return;
    case "update": {
      const pull = spawnSync("git", ["pull", "--ff-only"], { stdio: "inherit", cwd: ROOT });
      if (pull.status !== 0) throw new Error("git pull 실패 (로컬 변경이 있으면 정리 후 다시)");
      npm(["install"]);
      npm(["run", "build"]);
      hooksAll("install");
      if (shortcut.status().files.length) shortcut.install(); // keep the icon pointing at this folder
      service.stopServer();
      await new Promise((r) => setTimeout(r, 800));
      await service.startServer();
      return;
    }
    case "uninstall":
      await service.main(["uninstall", "--stop"]);
      hooksAll("uninstall");
      shortcut.uninstall();
      console.log(`\n제거 끝. 기록(DB·계정 폴더·설정)은 ${HOME()} 에 남아 있어요. 필요 없으면 직접 지우세요.`);
      return;
    case "status":
    case undefined:
      if (cmd === undefined) console.log(HELP + "\n");
      return status();
    case "open":
      return openBrowser(rest);
    case "shortcut":
      return rest[0] === "remove" ? shortcut.uninstall() : void shortcut.install();
    case "start":
      return service.startServer();
    case "stop":
      return service.stopServer();
    case "restart":
      service.stopServer();
      await new Promise((r) => setTimeout(r, 800));
      return service.startServer();
    case "logs":
      return service.main(["logs"]);
    case "account":
      node("accounts.mjs", rest.length ? rest : ["list"]);
      return;
    case "memory":
      node("memory.mjs", rest);
      return;
    case "notion":
      if (rest[0] === "init") return notionInit();
      throw new Error("사용법: ai-office notion init");
    case "notify":
      return notifyTo(rest);
    case "statusline":
      if (rest[0] && rest[0] !== "install" && rest[0] !== "uninstall") throw new Error("사용법: ai-office statusline [install|uninstall]");
      return statuslineAll(rest[0] ?? "install");
    case "help":
    case "-h":
    case "--help":
      console.log(HELP);
      return;
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(path.resolve(process.argv[1]))).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`오류: ${e.message}`);
    process.exitCode = 1;
  });
}
