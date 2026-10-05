import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Notifier, renderMail } from "./notify.ts";
import type { NotifyConfig } from "./notify.ts";
import { buildMessage } from "./smtp.ts";
import type { SmtpConfig } from "./smtp.ts";
import { Store } from "./store.ts";

const config: NotifyConfig = { to: "me@example.com", batchMinutes: 60, permissionWaitMinutes: 10, repeatHours: 6, officeUrl: "http://office" };

/** fake `claude -p` answering like the Gmail sender; writes what it was asked to a file */
function fakeClaude(dir: string, answer: string) {
  const file = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(file, `import fs from "node:fs";let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{` +
    `fs.appendFileSync(${JSON.stringify(path.join(dir, "asked.txt"))}, d);` +
    `console.log(JSON.stringify({result: ${JSON.stringify(answer)}}))})`);
  return [process.execPath, file];
}

/** one-connection fake SMTP server (plain TCP); resolves with the DATA it received */
function fakeSmtp(): Promise<{ port: number; got: Promise<string>; close: () => void }> {
  return new Promise((ready) => {
    let resolveGot: (s: string) => void;
    const got = new Promise<string>((r) => (resolveGot = r));
    const server = net.createServer((sock) => {
      sock.setEncoding("utf8");
      let data = false;
      let body = "";
      let buf = "";
      sock.write("220 fake\r\n");
      sock.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\r\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (data) {
            if (line === ".") {
              data = false;
              resolveGot(body);
              sock.write("250 queued\r\n");
            } else body += line + "\n";
          } else if (line.startsWith("EHLO")) sock.write("250-fake\r\n250 AUTH LOGIN\r\n");
          else if (line === "AUTH LOGIN") sock.write("334 VXNlcm5hbWU6\r\n");
          else if (line === Buffer.from("u").toString("base64")) sock.write("334 UGFzc3dvcmQ6\r\n");
          else if (line === Buffer.from("p").toString("base64")) sock.write("235 ok\r\n");
          else if (line === "DATA") {
            data = true;
            sock.write("354 go\r\n");
          } else if (line === "QUIT") sock.end("221 bye\r\n");
          else sock.write("250 ok\r\n");
        }
      });
    });
    server.listen(0, "127.0.0.1", () => ready({ port: (server.address() as net.AddressInfo).port, got, close: () => server.close() }));
  });
}

function setup(answer: string, smtp: SmtpConfig | null = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-notify-"));
  const accounts = { pickAvailable: () => "main", configDir: () => undefined };
  const n = new Notifier({
    store: new Store(":memory:"), config, smtp: () => smtp,
    oneshot: { accounts: accounts as never, home: dir, claude: fakeClaude(dir, answer) },
  });
  return { dir, n, asked: () => fs.readFileSync(path.join(dir, "asked.txt"), "utf8"), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("a batch becomes one mail with every alert and the office link", () => {
  const m = renderMail([
    { id: "1", kind: "push", key: "push:a", title: "push 실패 (farm)", lines: ["원인: rejected"], floor: null, sessionId: null, ts: 0, mail: "pending" },
    { id: "2", kind: "limit", key: "limit:main", title: "main 계정 한도", lines: [], floor: null, sessionId: null, ts: 0, mail: "pending" },
  ], "http://office");
  assert.equal(m.subject, "[AI Office] push 실패 (farm) 외 1건");
  assert.match(m.body, /■ push 실패 .*\n  - 원인: rejected/);
  assert.match(m.body, /■ 한도 도달/);
  assert.match(m.body, /http:\/\/office/);
});

test("the same problem is mailed once until it is resolved", async () => {
  const t = setup('{"ok":true,"id":"m1"}');
  try {
    const seen: string[] = [];
    t.n.onAlert = (a) => seen.push(a.key);
    assert.ok(t.n.raise({ kind: "push", key: "push:s1", title: "push 실패" }));
    assert.equal(t.n.raise({ kind: "push", key: "push:s1", title: "push 실패" }), null);
    assert.ok(t.n.raise({ kind: "limit", key: "limit:main", title: "한도" }));
    assert.deepEqual(seen, ["push:s1", "limit:main"]); // browser gets each one right away
    assert.equal(await t.n.flush(), true);
    const asked = t.asked();
    assert.equal(asked.match(/send_message를 한 번/g)?.length, 1); // one mail for the batch
    assert.match(asked, /to = \["me@example.com"\]/);
    assert.match(asked, /<제목>\[AI Office\] push 실패 외 1건<\/제목>/);
    assert.deepEqual(t.n.view().recent.map((a) => [a.mail, a.via]), [["sent", "gmail"], ["sent", "gmail"]]);
    t.n.resolve("push:s1");
    assert.ok(t.n.raise({ kind: "push", key: "push:s1", title: "push 실패" }));
  } finally {
    t.done();
  }
});

test("Gmail unavailable: the SMTP fallback sends a UTF-8 mail", async () => {
  const smtp = await fakeSmtp();
  const t = setup('{"ok":false,"error":"no gmail"}', { host: "127.0.0.1", port: smtp.port, user: "u", pass: "p", from: "office@example.com", secure: false });
  try {
    t.n.raise({ kind: "no-account", key: "no-account", title: "사용 가능한 Claude 계정이 없어요", lines: ["리셋 예정: 15:00"] });
    assert.equal(await t.n.flush(), true);
    const data = await smtp.got;
    assert.match(data, /Subject: =\?UTF-8\?B\?/);
    const body = Buffer.from(data.split("\n\n")[1].replace(/\n/g, ""), "base64").toString("utf8");
    assert.match(body, /리셋 예정: 15:00/);
    assert.equal(t.n.view().recent[0].via, "smtp");
  } finally {
    smtp.close();
    t.done();
  }
});

test("both channels down: the alert is kept as failed with the reason", async () => {
  const t = setup('{"ok":false,"error":"no gmail"}');
  try {
    t.n.raise({ kind: "secret", key: "secret:s", title: "비밀정보 감지" });
    assert.equal(await t.n.flush(), false);
    const v = t.n.view();
    assert.equal(v.recent[0].mail, "failed");
    assert.match(v.recent[0].error ?? "", /SMTP 예비 설정 없음/);
    assert.equal(v.lastResult?.ok, false);
  } finally {
    t.done();
  }
});

test("a permission wait is mailed only if it lasts", async () => {
  const t = setup('{"ok":true}');
  try {
    const seen: string[] = [];
    t.n.onAlert = (a) => seen.push(a.key);
    t.n.waitThenRaise({ kind: "permission", key: "permission:a", title: "승인 대기" }, 30);
    t.n.waitThenRaise({ kind: "permission", key: "permission:b", title: "승인 대기" }, 30);
    t.n.resolve("permission:a"); // not active yet, but the wait is cancelled
    t.n.cancelWait("permission:a");
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(seen, ["permission:b"]);
  } finally {
    t.done();
  }
});

test("SMTP messages escape lone dots and encode the subject", () => {
  const m = buildMessage("a@x", "b@y", "한도 도달", "line\n.\nend");
  assert.match(m, /Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/);
  assert.match(m, /Content-Transfer-Encoding: base64/);
});
