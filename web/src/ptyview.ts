// 오른쪽 창의 진짜 터미널 화면 (xterm.js).
// 서버의 pty(server/pty.ts)와 WebSocket으로 이어져서, 키 입력은 그대로 claude에게 가고
// 화면은 claude가 그린 그대로 나옵니다. 창을 다시 열면 서버가 지금까지의 출력을 되돌려 줍니다.
import "@xterm/xterm/css/xterm.css";
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal as XTerm } from "@xterm/xterm";

/** 오피스 색에 맞춘 터미널 테마 */
const THEME = {
  background: "#231f1c", foreground: "#e6ded2", cursor: "#9fd98f", cursorAccent: "#231f1c",
  selectionBackground: "#4a423a", black: "#231f1c", red: "#f0a8a2", green: "#9fd98f", yellow: "#e8c983",
  blue: "#8fc7d9", magenta: "#c9b6e4", cyan: "#8fc7d9", white: "#e6ded2", brightBlack: "#6f655b",
  brightRed: "#f5bdb8", brightGreen: "#b7e5a9", brightYellow: "#f2dca2", brightBlue: "#a9d8e6",
  brightMagenta: "#ddcdf2", brightCyan: "#a9d8e6", brightWhite: "#fff8ee",
};

/** 글자 크기 (참고 화면처럼 − 12px + 로 조절) */
const FONT_KEY = "aio.term.font";
const FONT_MIN = 9;
const FONT_MAX = 18;

export function loadFont(): number {
  const n = Number(localStorage.getItem(FONT_KEY) ?? 12);
  return Number.isFinite(n) ? Math.min(FONT_MAX, Math.max(FONT_MIN, n)) : 12;
}

export class PtyView {
  /** pty가 끝남 */
  onExit?: (code: number) => void;
  /** 화면이 붙어서 이제 입력을 보낼 수 있음 (기다리던 입력을 흘려보내는 데 씁니다) */
  onReady?: () => void;
  /** 연결이 끊김 (서버 재시작 등) */
  onClose?: () => void;

  private host: HTMLElement;
  private term: XTerm | null = null;
  private fit: FitAddon | null = null;
  private ws: WebSocket | null = null;

  private id: string | null = null;
  private font = (() => {
    try {
      return loadFont();
    } catch {
      return 12;
    }
  })();
  /** 붙는 중에 다른 세션으로 바뀌면 그때까지의 작업을 버리려고 */
  private seq = 0;

  constructor(host: HTMLElement) {
    this.host = host;
  }

  get current(): string | null {
    return this.id;
  }

  /** 지금 바로 입력을 보낼 수 있나 */
  get ready(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** 이 터미널에 붙습니다 (이미 붙어 있으면 아무것도 안 함) */
  async open(id: string, token: string): Promise<void> {
    if (this.id === id && this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.detach(); // detach()가 seq를 올리므로 그 뒤에 이번 작업의 번호를 받습니다
    const seq = ++this.seq;
    this.id = id;
    if (!this.term) {
      // xterm은 처음 터미널을 열 때만 받아 옵니다 (첫 화면을 가볍게)
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (seq !== this.seq) return;
      const term = new Terminal({
        theme: THEME, fontFamily: 'ui-monospace, "Cascadia Code", "D2Coding", Consolas, monospace',
        fontSize: this.font, lineHeight: 1.15, cursorBlink: true, scrollback: 5000, convertEol: false,
        allowProposedApi: true,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(this.host);
      term.onData((d) => this.send({ t: "i", d }));
      this.term = term;
      this.fit = fit;
    }
    this.term.reset();
    this.resize();
    const url = new URL(`/api/pty`, location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("id", id);
    url.searchParams.set("token", token);
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.addEventListener("message", (e) => {
      if (seq !== this.seq) return;
      const m = JSON.parse(String(e.data)) as { t: string; d?: string; buffer?: string; code?: number };
      if (m.t === "open") {
        if (m.buffer) this.term?.write(m.buffer);
        this.resize();
        // 글꼴이 다 그려진 뒤 한 번 더 맞춥니다 (처음에 칸 수가 모자라 줄이 접히는 것 방지)
        setTimeout(() => this.resize(), 150);
        this.term?.focus();
        this.onReady?.();
      } else if (m.t === "o" && m.d) this.term?.write(m.d);
      else if (m.t === "x") {
        this.term?.write(`\r\n\x1b[38;5;246m[터미널이 끝났어요 (코드 ${m.code})]\x1b[0m\r\n`);
        this.onExit?.(m.code ?? 0);
      }
    });
    ws.addEventListener("close", () => {
      if (seq === this.seq) this.onClose?.();
    });
    ws.addEventListener("error", () => {
      if (seq === this.seq) this.term?.write("\r\n\x1b[38;5;203m[연결이 끊겼어요]\x1b[0m\r\n");
    });
  }

  /** 창 크기에 맞춰 칸 수를 다시 재고 서버에도 알려 줍니다 */
  resize(): void {
    if (!this.term || !this.fit || !this.host.clientWidth || !this.host.clientHeight) return;
    try {
      this.fit.fit();
    } catch {
      // 화면에 없을 때: 다음 번에
    }
    this.send({ t: "r", cols: this.term.cols, rows: this.term.rows });
  }

  focus(): void {
    this.term?.focus();
  }

  get fontSize(): number {
    return this.font;
  }

  /** 글자 크기 바꾸기 (칸 수가 달라지므로 서버에도 알립니다) */
  setFontSize(px: number): void {
    this.font = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(px)));
    try {
      localStorage.setItem(FONT_KEY, String(this.font));
    } catch {
      // 기억만 안 됨
    }
    if (this.term) {
      this.term.options.fontSize = this.font;
      this.resize();
    }
  }

  /** 아래 입력줄에서 보낸 글을 터미널에 그대로 타이핑합니다 */
  type(text: string): void {
    this.send({ t: "i", d: text });
    this.term?.focus();
  }

  /** 보던 터미널에서 떨어집니다 (claude는 계속 돕니다) */
  detach(): void {
    this.seq++;
    this.ws?.close();
    this.ws = null;
    this.id = null;
  }

  dispose(): void {
    this.detach();
    this.term?.dispose();
    this.term = null;
    this.fit = null;
  }

  private send(m: { t: string; d?: string; cols?: number; rows?: number }): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
}
