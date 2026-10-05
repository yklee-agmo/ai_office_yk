// "🔔 알림" header card: where alert mails go, how they are delivered, recent alerts, test mail,
// and browser notifications for alerts while the office is open.
import type { AlertView, NotifyView } from "../../shared/types.ts";
import { setBtnLabel } from "./hdrbtn.ts";

export interface NotifyApi {
  post<T>(url: string, body?: unknown): Promise<T>;
}

const MAIL: Record<AlertView["mail"], string> = { pending: "메일 대기", sent: "메일 보냄", failed: "메일 실패" };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function stamp(ts: number) {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export class NotifyCard {
  private btn: HTMLButtonElement;
  private pop: HTMLElement;
  private view: NotifyView | null = null;
  private busy = false;
  private note = "";
  private api: NotifyApi;

  constructor(slot: HTMLElement, api: NotifyApi) {
    this.api = api;
    this.btn = el("button", "srch-btn");
    setBtnLabel(this.btn, "🔔", "알림");
    this.btn.type = "button";
    slot.classList.add("srch-slot");
    slot.appendChild(this.btn);
    this.pop = el("div", "srch-pop ntn-pop");
    this.pop.hidden = true;
    document.body.appendChild(this.pop);
    this.btn.addEventListener("click", () => {
      this.pop.hidden = !this.pop.hidden;
      if (!this.pop.hidden) {
        const r = slot.getBoundingClientRect();
        this.pop.style.top = `${r.bottom + 8}px`;
        this.pop.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - this.pop.offsetWidth - 12))}px`;
        this.render();
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (!this.pop.hidden && !this.pop.contains(e.target as Node) && !slot.contains(e.target as Node)) this.pop.hidden = true;
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.pop.hidden = true;
    });
  }

  update(v: NotifyView) {
    this.view = v;
    const failed = v.recent.filter((a) => a.mail === "failed" && a.kind !== "test").length;
    setBtnLabel(this.btn, "🔔", "알림", failed ? "⚠" : "");
    if (!this.pop.hidden) this.render();
  }

  /** a new alert: show it as a browser notification */
  show(a: AlertView) {
    if (a.kind === "test" || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      new Notification(`AI Office · ${a.title}`, { body: a.lines.join("\n"), tag: a.key });
    } catch {
      // some browsers only allow notifications from a service worker
    }
  }

  private async act(fn: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.render();
    try {
      await fn();
    } catch (e) {
      this.note = `실패: ${e}`;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private render() {
    const v = this.view;
    this.pop.replaceChildren();
    if (!v) return;

    const to = el("div", "ntn-row");
    const input = el("input");
    input.type = "email";
    input.value = v.to;
    input.className = "ntf-to";
    const save = el("button", "ntn-mini", "저장");
    save.onclick = () => void this.act(async () => {
      await this.api.post("/api/notify/to", { to: input.value });
      this.note = "받는 주소를 저장했어요";
    });
    to.append(el("span", "ntn-label", "받는 주소"), input, save);
    this.pop.append(to);

    this.pop.append(el("div", "ntn-hint",
      `발송: Gmail 커넥터 (Claude 계정) → 안 되면 SMTP 예비 ${v.smtp ? "✅ 설정됨" : "❌ 없음 (~/.ai-office/secrets.json)"}`));
    if (v.lastResult) {
      this.pop.append(el("div", `ntn-state ${v.lastResult.ok ? "ok" : "bad"}`,
        `마지막 발송 ${stamp(v.lastResult.at)}: ${v.lastResult.ok ? `성공 (${v.lastResult.via})` : `실패 — ${v.lastResult.error ?? ""}`}`));
    }

    const row = el("div", "ntn-row");
    const test = el("button", "ntn-mini primary", this.busy ? "보내는 중… (30초쯤)" : "테스트 메일 보내기");
    test.disabled = this.busy;
    test.onclick = () => void this.act(async () => {
      const r = await this.api.post<{ ok: boolean; via?: string; error?: string }>("/api/notify/test");
      this.note = r.ok ? `테스트 메일을 보냈어요 (${r.via}). 메일함을 확인하세요.` : `테스트 메일 실패: ${r.error ?? ""}`;
    });
    row.append(test);
    if (typeof Notification !== "undefined" && Notification.permission !== "granted") {
      const allow = el("button", "ntn-mini", Notification.permission === "denied" ? "브라우저 알림 차단됨" : "브라우저 알림 켜기");
      allow.disabled = Notification.permission === "denied";
      allow.onclick = () => void Notification.requestPermission().then(() => this.render());
      row.append(allow);
    }
    this.pop.append(row);
    if (this.note) this.pop.append(el("div", "ntn-hint", this.note));

    this.pop.append(el("div", "ntn-label", "최근 알림"));
    const list = el("div", "srch-list");
    if (!v.recent.length) list.append(el("div", "srch-empty", "아직 알림이 없어요. 한도·push 실패·비밀정보·오래 기다리는 승인을 알려 드려요."));
    for (const a of v.recent) {
      const box = el("div", "srch-hit");
      const meta = el("div", "srch-meta");
      meta.append(el("span", `srch-kind ${a.mail === "sent" ? "summary" : ""}`, MAIL[a.mail]), document.createTextNode(` ${stamp(a.ts)}${a.via ? ` · ${a.via}` : ""}`));
      box.append(meta, el("div", "srch-text", [a.title, ...a.lines].join("\n")));
      if (a.error) box.append(el("div", "ntn-hint", a.error));
      list.append(box);
    }
    this.pop.append(list);
  }
}
