// Claude account card (header) + popover: accounts, usage-limit status and the auto/manual switch mode.
import "./accounts.css";
import type { AccountView, SwitchMode } from "../../shared/types.ts";

export interface AccountsApi {
  setMode(mode: SwitchMode): Promise<void>;
  /** display name; "" = back to the folder name */
  setLabel(name: string, label: string): Promise<void>;
}

/** what the UI shows for an account: its label, else the folder name */
export function accountName(a: Pick<AccountView, "name" | "label">): string {
  return a.label || a.name;
}

const REFRESH_MS = 30_000;
const MODE_HINT: Record<SwitchMode, string> = {
  auto: "한도에 걸리면 다음 계정으로 바로 이어서 진행해요",
  manual: "한도에 걸리면 알려 주고, 패널에서 계정을 골라 이어가요",
};

function isLimited(a: AccountView, now = Date.now()): boolean {
  return a.limitedUntil != null && a.limitedUntil > now;
}

/** "HH:MM", prefixed with "M/D " when the time is not today. */
function untilText(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function planLabel(a: AccountView): string {
  if (!a.loggedIn) return "로그인 필요";
  const sub = (a.subscription ?? "").toLowerCase();
  const tier = (a.tier ?? "").toLowerCase();
  if (sub === "max") {
    if (tier.includes("max_20x")) return "Max 20x";
    if (tier.includes("max_5x")) return "Max 5x";
    return "Max";
  }
  if (sub === "pro") return "Pro";
  return a.subscription ?? "알 수 없음";
}

function statusText(a: AccountView): string {
  return isLimited(a) ? `⏳ ${untilText(a.limitedUntil as number)}까지 한도` : "사용 가능";
}

/** Options for a "switch account" picker (e.g. in the session panel). */
export function accountOptions(
  accounts: AccountView[],
  current: string | null,
): { name: string; label: string; disabled: boolean }[] {
  const now = Date.now();
  const opts = accounts.map((a) => {
    const limited = isLimited(a, now);
    const state = !a.loggedIn ? "로그인 필요" : limited ? `⏳ ${untilText(a.limitedUntil as number)}까지` : "사용 가능";
    const parts = [accountName(a)];
    if (a.loggedIn) parts.push(planLabel(a));
    parts.push(state);
    const label = parts.join(" · ") + (a.name === current ? " (현재)" : "");
    return { name: a.name, label, disabled: !a.loggedIn || limited };
  });
  // usable accounts first, then unusable, the current one last
  const rank = (o: { name: string; disabled: boolean }) => (o.name === current ? 2 : o.disabled ? 1 : 0);
  return opts.map((o, i) => ({ o, i })).sort((x, y) => rank(x.o) - rank(y.o) || x.i - y.i).map((x) => x.o);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

let seq = 0;

export class AccountsPanel {
  private api: AccountsApi;
  private slot: HTMLElement;
  private btn: HTMLButtonElement;
  private pop: HTMLElement;
  private list: HTMLElement;
  private radios: Record<SwitchMode, HTMLInputElement>;
  private hint: HTMLElement;
  private err: HTMLElement;

  private mode: SwitchMode = "auto";
  private accounts: AccountView[] = [];
  private pending = false;
  private isOpen = false;
  /** account whose name is being edited (the list is not re-rendered meanwhile) */
  private editing: string | null = null;
  /** live sessions per account on the floor being viewed: those accounts are shown as active */
  private here = new Map<string, number>();

  constructor(slot: HTMLElement, api: AccountsApi) {
    this.api = api;
    this.slot = slot;
    slot.classList.add("acc-slot");

    this.btn = el("button", "acc-sum");
    this.btn.type = "button";
    this.btn.setAttribute("aria-haspopup", "dialog");
    this.btn.setAttribute("aria-expanded", "false");
    this.btn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle();
    });
    slot.replaceChildren(this.btn);

    this.pop = el("div", "acc-pop");
    this.pop.setAttribute("role", "dialog");
    this.pop.setAttribute("aria-label", "Claude 계정");
    this.pop.hidden = true;

    const title = el("div", "acc-title", "Claude 계정");
    this.list = el("ul", "acc-list");

    const modeSec = el("div", "acc-mode");
    const seg = el("div", "acc-seg");
    seg.setAttribute("role", "radiogroup");
    const group = `acc-mode-${++seq}`;
    const mk = (m: SwitchMode, label: string) => {
      const lab = el("label", "acc-seg-opt");
      const input = el("input");
      input.type = "radio";
      input.name = group;
      input.value = m;
      input.addEventListener("change", () => {
        if (input.checked) void this.changeMode(m);
      });
      lab.append(input, el("span", undefined, label));
      seg.appendChild(lab);
      return input;
    };
    this.radios = { auto: mk("auto", "자동 전환"), manual: mk("manual", "수동 전환") };
    this.hint = el("div", "acc-hint");
    this.err = el("div", "acc-err");
    this.err.hidden = true;
    modeSec.append(seg, this.hint, this.err);

    const foot = el("div", "acc-foot");
    foot.append("계정 추가: ", el("code", undefined, "ai-office account add <이름>"), " → ",
      el("code", undefined, "ai-office account login <이름>"));

    this.pop.append(title, this.list, modeSec, foot);
    document.body.appendChild(this.pop);
    this.pop.addEventListener("click", (e) => e.stopPropagation());

    document.addEventListener("click", () => {
      if (this.isOpen) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) {
        this.close();
        this.btn.focus();
      }
    });
    window.addEventListener("resize", () => {
      if (this.isOpen) this.place();
    });
    setInterval(() => this.refresh(), REFRESH_MS);

    this.renderSummary();
    this.renderMode();
  }

  update(mode: SwitchMode, accounts: AccountView[]): void {
    this.accounts = accounts;
    if (!this.pending) this.mode = mode;
    this.refresh();
    if (!this.pending) this.renderMode();
  }

  /** accounts used by the live sessions of the floor on screen (call on floor change and session updates) */
  setFloorUse(here: Map<string, number>): void {
    const same = here.size === this.here.size && [...here].every(([k, v]) => this.here.get(k) === v);
    if (same) return;
    this.here = here;
    this.refresh();
  }

  private refresh() {
    this.renderSummary();
    if (this.isOpen && !this.editing) this.renderList();
  }

  private toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  private open() {
    this.isOpen = true;
    this.pop.hidden = false;
    this.btn.setAttribute("aria-expanded", "true");
    this.renderList();
    this.renderMode();
    this.place();
  }

  private close() {
    this.isOpen = false;
    this.editing = null;
    this.pop.hidden = true;
    this.btn.setAttribute("aria-expanded", "false");
  }

  /** Under the slot, kept inside the viewport (full width on mobile via CSS). */
  private place() {
    const r = this.slot.getBoundingClientRect();
    this.pop.style.top = `${Math.round(r.bottom + 8)}px`;
    if (window.innerWidth < 720) {
      this.pop.style.left = "";
      return;
    }
    const w = this.pop.offsetWidth;
    const left = Math.max(12, Math.min(r.left, window.innerWidth - w - 12));
    this.pop.style.left = `${Math.round(left)}px`;
  }

  private renderSummary() {
    const now = Date.now();
    const limited = this.accounts.filter((a) => isLimited(a, now)).length;
    const loggedOut = this.accounts.some((a) => !a.loggedIn);
    const parts: (Node | string)[] = [el("span", "hb-ic", "👤"), el("span", "hb-lbl", "계정"), ` ${this.accounts.length}`];
    // accounts working on this floor, in list order
    const active = this.accounts.filter((a) => this.here.get(a.name));
    for (const a of active.slice(0, 2)) {
      const chip = el("span", "acc-sum-on", accountName(a));
      chip.title = `이 층에서 ${accountName(a)} 계정 세션 ${this.here.get(a.name)}개`;
      parts.push(chip);
    }
    if (active.length > 2) parts.push(el("span", "acc-sum-more", `+${active.length - 2}`));
    if (limited) parts.push(el("span", "acc-sum-lim", ` · ⏳${limited}`));
    if (loggedOut) {
      const dot = el("span", "acc-reddot");
      dot.title = "로그인이 필요한 계정이 있어요";
      parts.push(dot);
    }
    this.btn.replaceChildren(...parts);
    this.btn.title = loggedOut ? "로그인이 필요한 계정이 있어요" : "Claude 계정 보기";
  }

  private renderList() {
    const now = Date.now();
    this.list.replaceChildren();
    if (!this.accounts.length) {
      this.list.appendChild(el("li", "acc-empty", "등록된 계정이 없어요"));
      return;
    }
    for (const a of this.accounts) {
      const onFloor = this.here.get(a.name) ?? 0;
      const li = el("li", "acc-row" + (onFloor ? " here" : ""));
      const top = el("div", "acc-row-top");
      const name = el("span", "acc-name", accountName(a));
      if (a.label) name.title = `폴더 이름: ${a.name}`;
      const edit = el("button", "acc-edit", "✏️");
      edit.type = "button";
      edit.title = "표시 이름 바꾸기";
      edit.setAttribute("aria-label", `${accountName(a)} 이름 바꾸기`);
      edit.addEventListener("click", () => this.editName(a, name, edit));
      top.append(name, edit);
      if (a.isDefault) top.appendChild(el("span", "acc-chip def", "기본"));
      const plan = el("span", "acc-chip plan" + (a.loggedIn ? "" : " off"), planLabel(a));
      top.appendChild(plan);

      const sub = el("div", "acc-row-sub");
      const email = el("span", "acc-email", a.email ?? "이메일 정보 없음");
      email.title = a.configDir;
      sub.appendChild(email);

      const bottom = el("div", "acc-row-bot");
      const limited = isLimited(a, now);
      const st = el("span", "acc-status " + (!a.loggedIn ? "off" : limited ? "lim" : "ok"),
        a.loggedIn ? statusText(a) : "사용 불가");
      const count = el("span", "acc-sessions");
      if (onFloor) count.append(el("span", "acc-here", `이 층 ${onFloor}`), " · ");
      count.append(`전체 ${a.sessions}`);
      bottom.append(st, count);

      li.append(top, sub, bottom);
      this.list.appendChild(li);
    }
  }

  /** inline rename: Enter saves, Esc / blur without change cancels, empty = folder name */
  private editName(a: AccountView, name: HTMLElement, edit: HTMLElement) {
    this.editing = a.name;
    const input = el("input", "acc-name-input");
    input.value = accountName(a);
    input.maxLength = 30;
    input.placeholder = a.name;
    input.setAttribute("aria-label", "계정 표시 이름");
    name.replaceWith(input);
    edit.hidden = true;
    input.focus();
    input.select();
    let done = false;
    const finish = async (save: boolean) => {
      if (done) return;
      done = true;
      const text = input.value.trim();
      if (save && text !== accountName(a)) {
        input.disabled = true;
        try {
          await this.api.setLabel(a.name, text);
          a.label = text && text !== a.name ? text : null; // the server push follows
        } catch (e) {
          this.err.textContent = `이름을 바꾸지 못했어요: ${e instanceof Error ? e.message : String(e)}`;
          this.err.hidden = false;
        }
      }
      this.editing = null;
      this.renderSummary();
      this.renderList();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // Esc must not close the whole popover
      if (e.key === "Enter") void finish(true);
      else if (e.key === "Escape") void finish(false);
    });
    input.addEventListener("blur", () => void finish(true));
  }

  private renderMode() {
    this.radios.auto.checked = this.mode === "auto";
    this.radios.manual.checked = this.mode === "manual";
    this.radios.auto.disabled = this.radios.manual.disabled = this.pending;
    this.hint.textContent = MODE_HINT[this.mode];
    this.pop.classList.toggle("pending", this.pending);
  }

  private async changeMode(m: SwitchMode) {
    if (this.pending || m === this.mode) return;
    const prev = this.mode;
    this.pending = true;
    this.err.hidden = true;
    this.mode = m;
    this.renderMode();
    try {
      await this.api.setMode(m);
    } catch (e) {
      this.mode = prev;
      this.err.textContent = `전환 방식을 바꾸지 못했어요: ${e instanceof Error ? e.message : String(e)}`;
      this.err.hidden = false;
    } finally {
      this.pending = false;
      this.renderMode();
    }
  }
}
