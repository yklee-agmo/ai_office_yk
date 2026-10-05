// Pop-up in the middle of the screen: results and notes of 퇴근하기 / commit / push / 모두 저장, and the
// questions before them. One at a time; a newer one replaces the open one (its promise resolves null).
import "./modal.css";

export type Tone = "ok" | "warn" | "bad" | "info";
export interface ModalRow { icon?: string; label?: string; text: string; muted?: boolean }
export interface ModalAction<T extends string> { value: T; label: string; kind?: "primary" | "danger" }
export interface ModalSpec<T extends string> {
  title: string;
  tone?: Tone;
  /** title icon instead of the tone's */
  icon?: string;
  /** one or two lines under the title */
  lead?: string;
  rows?: ModalRow[];
  /** anything else to show (editors, lists ...), below the rows */
  body?: HTMLElement;
  /** wider box for long content */
  wide?: boolean;
  /** buttons, left to right; Esc / outside click / × resolve null */
  actions?: ModalAction<T>[];
}

const ICON: Record<Tone, string> = { ok: "✅", warn: "⚠️", bad: "⛔", info: "💬" };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

let close: ((v: null) => void) | null = null;

/** Show a pop-up; resolves with the clicked action's value, or null when dismissed. */
export function modal<T extends string>(spec: ModalSpec<T>): Promise<T | null> {
  close?.(null);
  const tone = spec.tone ?? "info";
  const back = el("div", "md-back");
  const box = el("div", `md md-${tone}${spec.wide ? " md-wide" : ""}`);
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  const head = el("div", "md-head");
  const x = el("button", "md-x", "×");
  x.type = "button";
  x.setAttribute("aria-label", "닫기");
  head.append(el("span", "md-icon", spec.icon ?? ICON[tone]), el("b", "md-title", spec.title), x);
  box.append(head);
  if (spec.lead) box.append(el("div", "md-lead", spec.lead));
  if (spec.rows?.length) {
    const list = el("ul", "md-rows");
    for (const r of spec.rows) {
      const li = el("li", r.muted ? "muted" : undefined);
      if (r.icon) li.append(el("span", "md-ri", r.icon));
      if (r.label) li.append(el("span", "md-rl", r.label));
      li.append(el("span", "md-rt", r.text));
      list.append(li);
    }
    box.append(list);
  }
  if (spec.body) box.append(spec.body);
  const acts = el("div", "md-acts");
  const actions = spec.actions?.length ? spec.actions : [{ value: "ok" as T, label: "확인", kind: "primary" as const }];
  box.append(acts);
  back.append(box);
  document.body.append(back);
  // the office keeps tracking the mouse under the pop-up: hide its hover tooltip / to-do badges meanwhile
  document.body.classList.add("md-open");

  return new Promise<T | null>((resolve) => {
    const done = (v: T | null) => {
      if (close !== finish) return;
      close = null;
      window.removeEventListener("keydown", onKey);
      back.remove();
      document.body.classList.remove("md-open");
      resolve(v);
    };
    const finish = (v: null) => done(v);
    close = finish;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done(null);
    };
    window.addEventListener("keydown", onKey);
    back.addEventListener("pointerdown", (e) => e.target === back && done(null));
    x.addEventListener("click", () => done(null));
    let first: HTMLButtonElement | null = null;
    for (const a of actions) {
      const b = el("button", `md-btn${a.kind ? ` ${a.kind}` : ""}`, a.label);
      b.type = "button";
      b.addEventListener("click", () => done(a.value));
      acts.append(b);
      if (a.kind === "primary" || !first) first = b;
    }
    first?.focus();
  });
}

/** A result to read (one 확인 button). */
export function notice(title: string, tone: Tone, lead?: string, rows?: ModalRow[]): Promise<unknown> {
  return modal({ title, tone, lead, rows });
}

/** A yes / no question. */
export async function ask(title: string, lead: string, ok: string, opts: { tone?: Tone; rows?: ModalRow[]; danger?: boolean } = {}): Promise<boolean> {
  const v = await modal({
    title, lead, tone: opts.tone ?? "info", rows: opts.rows,
    actions: [{ value: "cancel", label: "취소" }, { value: "ok", label: ok, kind: opts.danger ? "danger" : "primary" }],
  });
  return v === "ok";
}
