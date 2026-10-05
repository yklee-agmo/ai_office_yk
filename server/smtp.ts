// Minimal SMTP client (no dependencies) for the e-mail fallback: implicit TLS (465) or plain (tests),
// AUTH LOGIN, one plain-text UTF-8 message. Used only when the Gmail connector cannot be reached.
import net from "node:net";
import tls from "node:tls";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from?: string;
  /** default true (port 465). false = plain TCP, for tests only */
  secure?: boolean;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

export function buildMessage(from: string, to: string, subject: string, body: string, date = new Date()): string {
  const lines = b64(body.replace(/\r?\n/g, "\r\n")).match(/.{1,76}/g) ?? [];
  return [
    `From: AI Office <${from}>`,
    `To: <${to}>`,
    `Subject: ${header(subject)}`,
    `Date: ${date.toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...lines,
  ].join("\r\n");
}

export function sendSmtp(cfg: SmtpConfig, to: string, subject: string, body: string, timeoutMs = 20_000): Promise<void> {
  const from = cfg.from ?? cfg.user;
  return new Promise((resolve, reject) => {
    const socket: net.Socket = cfg.secure === false
      ? net.connect(cfg.port, cfg.host)
      : tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host });
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, () => fail(new Error("SMTP 시간 초과")));
    let buf = "";
    let done = false;
    const waiters: ((line: string) => void)[] = [];
    const fail = (e: Error) => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(e);
    };
    socket.on("error", fail);
    socket.on("data", (chunk: string) => {
      buf += chunk;
      // a reply ends with a line "NNN text" (no dash after the code)
      const m = /(^|\r\n)(\d{3}) [^\r\n]*\r\n$/.exec(buf);
      if (!m) return;
      const reply = buf;
      buf = "";
      waiters.shift()?.(reply);
    });
    const expect = (code: string) => new Promise<string>((ok, no) => {
      waiters.push((reply) => {
        const last = reply.trimEnd().split("\r\n").pop() ?? "";
        if (last.startsWith(code)) ok(reply);
        else no(new Error(`SMTP: ${last.replace(cfg.pass, "***")}`));
      });
    });
    const cmd = (line: string, code: string) => {
      const p = expect(code);
      socket.write(`${line}\r\n`);
      return p;
    };
    (async () => {
      await expect("220");
      await cmd("EHLO ai-office", "250");
      await cmd("AUTH LOGIN", "334");
      await cmd(b64(cfg.user), "334");
      await cmd(b64(cfg.pass), "235");
      await cmd(`MAIL FROM:<${from}>`, "250");
      await cmd(`RCPT TO:<${to}>`, "250");
      await cmd("DATA", "354");
      const data = buildMessage(from, to, subject, body).replace(/\r\n\./g, "\r\n..");
      await cmd(`${data}\r\n.`, "250");
      socket.write("QUIT\r\n");
      done = true;
      socket.end();
      resolve();
    })().catch(fail);
  });
}
