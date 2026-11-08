// "Next things to do" over a farmer whose turn finished: a row of icon badges above its head (answer to
// read, commit, push, Notion) and, on click, a pop-up with what it is about and the button that does it.
import "./todos.css";
import { notice } from "./modal.ts";
import type { SessionView, TodoItem } from "../../shared/types.ts";

export interface TodoApi {
  /** POST /api/sessions/:id/todo { key } */
  run(sessionId: string, key: TodoItem["key"]): Promise<{ message: string }>;
  /** open the detail panel (read the whole answer, write the next instruction) */
  open(s: SessionView): void;
  /** Notion: preview → approve → send (pop-up); resolves with what happened */
  notion(s: SessionView): Promise<"sent" | "skipped" | "none">;
}

export interface Anchor { s: SessionView; x: number; y: number }

const META: Record<TodoItem["key"], { icon: string; title: string }> = {
  reply: { icon: "💬", title: "답변 완료" },
  commit: { icon: "📝", title: "커밋할 변경" },
  push: { icon: "🚚", title: "push 대기" },
  notion: { icon: "📒", title: "노션 기록 대기" },
};
const SNOOZE_MS = 30 * 60_000;
const SNOOZE_KEY = "ai-office.todo-snooze";

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

interface Card { el: HTMLElement; sig: string; s: SessionView; items: TodoItem[] }

export class TodoLayer {
  private host: HTMLElement;
  private api: TodoApi;
  private cards = new Map<string, Card>();
  /** session whose pop-up is open */
  private openId: string | null = null;
  /** button in progress / last result per session */
  private status = new Map<string, { busy?: TodoItem["key"]; text?: string; bad?: boolean }>();
  /** "나중에": `${sessionId}:${key}` -> hidden until */
  private snoozed: Record<string, number> = {};

  constructor(host: HTMLElement, api: TodoApi) {
    this.api = api;
    this.host = document.createElement("div");
    this.host.className = "todos";
    host.appendChild(this.host);
    try {
      this.snoozed = JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? "{}") as Record<string, number>;
    } catch {
      this.snoozed = {};
    }
    this.host.addEventListener("click", (e) => void this.onClick(e));
    // click anywhere else closes the pop-up
    window.addEventListener("pointerdown", (e) => {
      if (this.openId && !(e.target as HTMLElement).closest?.(".td")) this.toggle(null);
    });
    window.addEventListener("keydown", (e) => e.key === "Escape" && this.toggle(null));
  }

  private visible(s: SessionView): TodoItem[] {
    const now = Date.now();
    return (s.todos ?? []).filter((t) => !(this.snoozed[`${s.id}:${t.key}`] > now));
  }

  /** Every frame: farmers on screen with their head position (screen px). */
  place(anchors: Anchor[]) {
    const seen = new Set<string>();
    for (const a of anchors) {
      const items = this.visible(a.s);
      if (!items.length) continue;
      seen.add(a.s.id);
      let c = this.cards.get(a.s.id);
      if (!c) {
        c = { el: document.createElement("div"), sig: "", s: a.s, items };
        c.el.className = "td";
        c.el.dataset.id = a.s.id;
        this.host.appendChild(c.el);
        this.cards.set(a.s.id, c);
      }
      c.s = a.s;
      c.items = items;
      const st = this.status.get(a.s.id);
      const sig = JSON.stringify([items, st, this.openId === a.s.id, a.s.managed]);
      if (sig !== c.sig) {
        c.sig = sig;
        c.el.innerHTML = this.html(a.s, items);
        c.el.classList.toggle("open", this.openId === a.s.id);
      }
      c.el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y)}px)`;
      // the pop-up fits in the room above the badges, or opens downwards near the top edge
      const above = a.y - 56;
      const below = above < 240;
      c.el.classList.toggle("below", below);
      // (anchors are canvas coordinates, so the room is the office column - not the whole window)
      const roomW = this.host.clientWidth || window.innerWidth;
      const roomH = this.host.clientHeight || window.innerHeight;
      c.el.style.setProperty("--room", `${Math.max(160, below ? roomH - a.y - 24 : above)}px`);
      // ... and slides sideways to stay inside the office column next to its left / right edge
      c.el.style.setProperty("--roomw", `${roomW}px`);
      const half = Math.min(300, roomW - 24) / 2;
      const dx = Math.max(0, 12 + half - a.x) - Math.max(0, a.x + half + 12 - roomW);
      c.el.style.setProperty("--dx", `${Math.round(dx)}px`);
    }
    for (const [id, c] of this.cards) {
      if (seen.has(id)) continue;
      c.el.remove();
      this.cards.delete(id);
      if (this.openId === id) this.openId = null;
    }
  }

  private html(s: SessionView, items: TodoItem[]): string {
    const badges = items.map((t) =>
      `<span class="td-badge td-${t.key}" title="${esc(META[t.key].title)}">${META[t.key].icon}</span>`).join("");
    let html = `<button class="td-badges" type="button" data-act="toggle" aria-label="${esc(s.name)}의 다음 할 일 ${items.length}개">` +
      `${badges}<span class="td-count">${items.length}</span></button>`;
    if (this.openId !== s.id) return html;
    const st = this.status.get(s.id);
    const rows = items.map((t) => {
      const busy = st?.busy === t.key;
      const dis = st?.busy ? " disabled" : "";
      const btn = (act: string, label: string, cls = "") =>
        `<button class="td-btn ${cls}" type="button" data-act="${act}" data-key="${t.key}"${dis}>${label}</button>`;
      const acts: string[] = [];
      if (t.key === "reply") {
        acts.push(btn("open", s.managed ? "답장하기" : "자세히", "primary"), btn("run", "확인"));
      } else {
        if (t.action) acts.push(btn("run", busy ? "하는 중…" : esc(t.action), "primary"));
        if (t.ask) acts.push(btn("copy", "요청문 복사", t.action ? "" : "primary"));
        acts.push(btn("snooze", "나중에"));
      }
      const ask = t.ask && !t.action ? `<div class="td-ask">claude에게 붙여넣기: “${esc(t.ask)}”</div>` : "";
      return `<li class="td-item td-${t.key}"><div class="td-head"><span class="td-icon">${META[t.key].icon}</span>` +
        `<b>${esc(META[t.key].title)}</b></div><div class="td-detail">${esc(t.detail)}</div>${ask}` +
        `<div class="td-acts">${acts.join("")}</div></li>`;
    }).join("");
    const note = st?.text ? `<div class="td-note${st.bad ? " bad" : ""}">${esc(st.text)}</div>` : "";
    return `${html}<div class="td-pop" role="dialog"><div class="td-title">${esc(s.name)} · 다음 할 일</div>` +
      `<ul>${rows}</ul>${note}</div>`;
  }

  private toggle(id: string | null) {
    this.openId = this.openId === id ? null : id;
    for (const [cid, c] of this.cards) {
      c.sig = ""; // re-render with / without the pop-up
      c.el.style.zIndex = cid === this.openId ? "2" : "";
    }
  }

  private async onClick(e: MouseEvent) {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
    const card = b?.closest<HTMLElement>(".td");
    const c = card ? this.cards.get(card.dataset.id ?? "") : undefined;
    if (!b || !c || b.disabled) return;
    const id = c.s.id;
    const key = b.dataset.key as TodoItem["key"] | undefined;
    const item = c.items.find((t) => t.key === key);
    switch (b.dataset.act) {
      case "toggle":
        return this.toggle(id);
      case "open":
        this.api.open(c.s);
        return this.toggle(null);
      case "snooze":
        if (!key) return;
        this.snoozed[`${id}:${key}`] = Date.now() + SNOOZE_MS;
        try {
          localStorage.setItem(SNOOZE_KEY, JSON.stringify(this.snoozed));
        } catch {
          // private window: snooze for this page only
        }
        c.sig = "";
        return;
      case "copy":
        if (!item?.ask) return;
        try {
          await navigator.clipboard.writeText(item.ask);
          this.status.set(id, { text: "요청문을 복사했어요. 터미널의 claude에 붙여넣어 주세요." });
        } catch {
          this.status.set(id, { text: `복사하지 못했어요. 직접 입력해 주세요: ${item.ask}`, bad: true });
        }
        return;
      case "run": {
        if (!key) return;
        this.status.set(id, { busy: key });
        if (key === "notion") {
          const r = await this.api.notion(c.s);
          this.status.set(id, { text: r === "sent" ? "노션에 올렸어요" : r === "none" ? "올릴 기록이 없어요" : "올리지 않았어요" });
          if (r === "sent") void notice(`${c.s.name} · 노션에 올렸어요`, "ok");
          return;
        }
        try {
          const r = await this.api.run(id, key);
          this.status.set(id, { text: r.message });
          if (key !== "reply") void notice(`${c.s.name} · ${META[key].title}`, "ok", r.message);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.status.set(id, { text: msg, bad: true });
          void notice(`${c.s.name} · ${META[key].title} 실패`, "bad", msg);
        }
        return;
      }
    }
  }
}
