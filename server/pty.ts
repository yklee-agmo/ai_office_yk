// 웹 오른쪽 창에서 돌아가는 진짜 터미널.
// 실제 pty에 `claude`를 띄우므로 터미널에서 쓰는 것과 똑같이 동작합니다 (TUI·권한 확인·슬래시 명령 전부).
// 새로 시작할 때는 --session-id로 세션 id를 우리가 정해 두기 때문에, hook으로 올라오는 농부와
// 이 터미널이 같은 id로 이어집니다. 이미 다른 터미널에서 돌던 세션은 --resume으로 이어받습니다.
import crypto from "node:crypto";
import ptyLib from "@homebridge/node-pty-prebuilt-multiarch";
import type { IPty } from "@homebridge/node-pty-prebuilt-multiarch";
import type { TerminalView } from "../shared/types.ts";
import type { Accounts } from "./accounts.ts";

/** 다시 붙었을 때 화면을 되살리려고 들고 있는 출력 (글자 수) */
const SCROLLBACK = 200_000;
/** 동시에 띄울 수 있는 터미널 수 (실수로 수십 개가 뜨지 않게) */
const MAX_TERMS = 8;
const DEFAULT_SIZE = { cols: 100, rows: 30 };

export type PtyMessage = { t: "o"; d: string } | { t: "x"; code: number };

interface Term {
  meta: TerminalView;
  p: IPty;
  buf: string;
  subs: Set<(m: PtyMessage) => void>;
}

export interface TerminalOpts {
  cwd: string;
  floor: string;
  /** true = 내 셸을 그대로 띄웁니다 (기본). false = claude를 바로 띄웁니다. */
  shell?: boolean;
  account?: string | null;
  /** 이어받을 Claude 세션 id (있으면 claude --resume) */
  resume?: string | null;
  /**
   * 원본 claude가 아직 돌고 있을 때. 대화를 복제해서(--fork-session) 새 세션 id로 엽니다.
   * (한 세션을 두 프로세스가 동시에 쓰면 기록이 엉키므로, 살아 있는 세션은 이렇게만 이어받습니다.)
   */
  fork?: boolean;
  cols?: number;
  rows?: number;
}

export class Terminals {
  /** 목록이 바뀜 (새 터미널·종료) */
  onChange?: () => void;

  private terms = new Map<string, Term>();
  private accounts: Accounts;
  private claude: string[];

  constructor(deps: { accounts: Accounts; claude?: string[] }) {
    this.accounts = deps.accounts;
    this.claude = deps.claude ?? [process.env.AI_OFFICE_CLAUDE ?? "claude"];
    for (const sig of ["exit", "SIGINT", "SIGTERM"] as const) {
      process.once(sig, () => this.killAll());
    }
  }

  list(): TerminalView[] {
    return [...this.terms.values()].map((t) => t.meta);
  }

  get(id: string): TerminalView | undefined {
    return this.terms.get(id)?.meta;
  }

  /** 다시 붙었을 때 되돌려 줄 지금까지의 출력 */
  buffer(id: string): string {
    return this.terms.get(id)?.buf ?? "";
  }

  /**
   * 터미널 하나를 띄웁니다.
   * resume이 있으면 그 세션을 이어받고(id 그대로), 없으면 새 세션 id를 만들어 --session-id로 넘깁니다.
   */
  create(opts: TerminalOpts): TerminalView {
    const live = [...this.terms.values()].filter((t) => t.meta.exitCode === null);
    if (live.length >= MAX_TERMS) throw new Error(`터미널은 ${MAX_TERMS}개까지 열 수 있어요. 쓰지 않는 창을 먼저 닫아 주세요.`);
    // 셸 터미널은 claude 세션이 아니라서 id를 따로 씁니다 (sh-...)
    const shell = opts.shell !== false && !opts.resume;
    // 복제(fork)는 새 세션 id로 돕니다. --session-id가 --fork-session보다 우선이라 id를 우리가 정할 수 있어요.
    const fork = !!(opts.resume && opts.fork);
    const id = shell ? `sh-${crypto.randomUUID()}` : fork || !opts.resume ? crypto.randomUUID() : opts.resume;
    const old = this.terms.get(id);
    if (old?.meta.exitCode === null) return old.meta; // 이미 열려 있으면 그 창을 씁니다
    if (old) this.terms.delete(id);

    const account = opts.account ?? null;
    const env: NodeJS.ProcessEnv = { ...process.env };
    const dir = account ? this.accounts.configDir(account) : undefined;
    if (dir) env.CLAUDE_CONFIG_DIR = dir;
    else delete env.CLAUDE_CONFIG_DIR;
    delete env.AI_OFFICE_INTERNAL; // hook이 돌아야 농부가 나타납니다

    const args = fork
      ? ["--session-id", id, "--resume", opts.resume!, "--fork-session"]
      : opts.resume
        ? ["--resume", id]
        : ["--session-id", id];
    const cols = opts.cols ?? DEFAULT_SIZE.cols;
    const rows = opts.rows ?? DEFAULT_SIZE.rows;
    const win = process.platform === "win32";
    const [cmd, ...pre] = this.claude;
    // 셸은 내 로그인 셸 그대로 (별명·PATH·프롬프트가 터미널 창과 똑같이 나옵니다).
    // claude를 바로 띄울 때는, Windows의 claude가 .cmd 스크립트라 cmd.exe를 거칩니다.
    const file = shell ? (win ? (process.env.COMSPEC ?? "cmd.exe") : process.env.SHELL || "/bin/bash") : win ? (process.env.COMSPEC ?? "cmd.exe") : cmd;
    const argv = shell ? [] : win ? ["/c", cmd, ...pre, ...args] : [...pre, ...args];
    if (shell) env.AI_OFFICE_TERMINAL = "1"; // 셸 안에서 "여기는 오피스 터미널"임을 알 수 있게

    const p = ptyLib.spawn(file, argv, { name: "xterm-256color", cols, rows, cwd: opts.cwd, env });
    const meta: TerminalView = {
      id, kind: shell ? "shell" : "claude", cwd: opts.cwd, floor: opts.floor, account, cols, rows, pid: p.pid,
      startedAt: Date.now(), exitCode: null, resumed: !!opts.resume, forkedFrom: fork ? opts.resume! : null,
    };
    const term: Term = { meta, p, buf: "", subs: new Set() };
    this.terms.set(id, term);
    p.onData((d) => {
      term.buf = (term.buf + d).slice(-SCROLLBACK);
      for (const fn of term.subs) fn({ t: "o", d });
    });
    p.onExit(({ exitCode }) => {
      meta.exitCode = exitCode ?? 0;
      for (const fn of term.subs) fn({ t: "x", code: meta.exitCode });
      this.onChange?.();
    });
    this.onChange?.();
    return meta;
  }

  /** 키 입력 */
  write(id: string, data: string): void {
    const t = this.terms.get(id);
    if (t && t.meta.exitCode === null) t.p.write(data);
  }

  /** 창 크기 (xterm의 fit 결과) */
  resize(id: string, cols: number, rows: number): void {
    const t = this.terms.get(id);
    if (!t || t.meta.exitCode !== null) return;
    const c = Math.max(20, Math.min(400, Math.round(cols)));
    const r = Math.max(5, Math.min(200, Math.round(rows)));
    if (c === t.meta.cols && r === t.meta.rows) return;
    t.meta.cols = c;
    t.meta.rows = r;
    try {
      t.p.resize(c, r);
    } catch {
      // 방금 끝난 프로세스: 무시
    }
  }

  /** 출력 받기. 돌려주는 함수를 부르면 구독이 끊깁니다. */
  subscribe(id: string, fn: (m: PtyMessage) => void): () => void {
    const t = this.terms.get(id);
    if (!t) return () => {};
    t.subs.add(fn);
    return () => t.subs.delete(fn);
  }

  /** 창 닫기 (claude 종료) */
  kill(id: string): boolean {
    const t = this.terms.get(id);
    if (!t) return false;
    if (t.meta.exitCode === null) {
      try {
        t.p.kill();
      } catch {
        // 이미 죽음
      }
    }
    this.terms.delete(id);
    this.onChange?.();
    return true;
  }

  killAll(): void {
    for (const id of [...this.terms.keys()]) {
      const t = this.terms.get(id);
      try {
        if (t && t.meta.exitCode === null) t.p.kill();
      } catch {
        // 서버가 내려가는 중: 무시
      }
    }
    this.terms.clear();
  }
}
