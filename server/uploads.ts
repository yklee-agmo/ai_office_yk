// 웹에서 고른(또는 끌어다 놓은) 파일을 이 PC에 받아 둡니다.
// 브라우저는 파일의 진짜 경로를 알려 주지 않기 때문에, 받아서 저장한 뒤 그 경로를 터미널에 넣어 줍니다.
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";

/** 한 번에 받을 수 있는 크기 */
export const MAX_UPLOAD = 50 * 1024 * 1024;
/** 올린 파일을 지우는 기준 (하루 지난 폴더) */
const KEEP_MS = 24 * 60 * 60_000;

/** 파일 이름에서 경로·수상한 글자를 지웁니다 (올린 이름을 그대로 믿지 않음) */
export function safeName(name: string): string {
  const base = path.basename(name).replace(/[\u0000-\u001f]/g, "");
  const clean = base.replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+/, "").trim();
  return clean.slice(0, 120) || "file";
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export class Uploads {
  private dir: string;

  constructor(home: string) {
    this.dir = path.join(home, "uploads");
  }

  get folder(): string {
    return this.dir;
  }

  /** 요청 본문을 그대로 파일로 받습니다. 돌려주는 건 저장된 절대 경로. */
  receive(req: http.IncomingMessage, name: string): Promise<{ path: string; size: number }> {
    const day = new Date().toISOString().slice(0, 10);
    const folder = path.join(this.dir, day);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${stamp()}-${safeName(name)}`);
    return new Promise((resolve, reject) => {
      const out = fs.createWriteStream(file);
      let size = 0;
      let failed = false;
      const fail = (e: Error) => {
        if (failed) return;
        failed = true;
        out.destroy();
        fs.rm(file, { force: true }, () => reject(e));
      };
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_UPLOAD) {
          req.destroy();
          fail(new Error(`파일이 너무 커요 (최대 ${Math.round(MAX_UPLOAD / 1024 / 1024)}MB)`));
        }
      });
      req.on("error", fail);
      out.on("error", fail);
      out.on("finish", () => {
        if (!failed) resolve({ path: file, size });
      });
      req.pipe(out);
    });
  }

  /** 하루 지난 폴더는 지웁니다 (서버가 가끔 부릅니다) */
  prune(now = Date.now()): number {
    let gone = 0;
    let days: string[] = [];
    try {
      days = fs.readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const day of days) {
      const p = path.join(this.dir, day);
      try {
        if (now - fs.statSync(p).mtimeMs < KEEP_MS) continue;
        fs.rmSync(p, { recursive: true, force: true });
        gone++;
      } catch {
        // 다음에 다시
      }
    }
    return gone;
  }
}
