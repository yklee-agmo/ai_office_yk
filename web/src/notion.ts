// "📒 노션" header card: connector status, record mode, floor -> project mapping,
// this week's 주간보고 section, and the daily-log queue (send / skip).
import type { NotionEntry, NotionMode, NotionView } from "../../shared/types.ts";
import { setBtnLabel } from "./hdrbtn.ts";

export interface NotionApi {
  post<T>(url: string, body?: unknown): Promise<T>;
}

const MODES: [NotionMode, string, string][] = [
  ["confirm", "확인 후 기록", "세션 요약이 생기면 대기열에 쌓고, 여기서 [기록]을 눌러야 일일정리에 올라가요"],
  ["auto", "자동 기록", "세션 요약이 생기면 1분 뒤 오늘 일일정리 페이지 맨 아래에 바로 추가해요"],
  ["off", "끄기", "노션에 아무것도 기록하지 않아요"],
];
const STATUS: Record<NotionEntry["status"], string> = {
  pending: "대기", sending: "기록 중", sent: "기록됨", fallback: "전달 파일에 저장", skipped: "건너뜀",
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class NotionCard {
  private btn: HTMLButtonElement;
  private pop: HTMLElement;
  private body: HTMLElement;
  private view: NotionView | null = null;
  private weeklyText: HTMLElement | null = null;
  private weeklyFor: string | null = null;
  private busy = false;
  private api: NotionApi;
  private floor: () => string | null;
  /** preview → approve → send (notionapprove.ts) */
  private approve: (ids: string[]) => Promise<unknown>;

  constructor(slot: HTMLElement, api: NotionApi, floor: () => string | null, approve: (ids: string[]) => Promise<unknown>) {
    this.api = api;
    this.floor = floor;
    this.approve = approve;
    this.btn = el("button", "srch-btn");
    setBtnLabel(this.btn, "📒", "노션");
    this.btn.type = "button";
    slot.classList.add("srch-slot");
    slot.appendChild(this.btn);
    this.pop = el("div", "srch-pop ntn-pop");
    this.pop.hidden = true;
    this.body = el("div");
    this.pop.appendChild(this.body);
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

  update(v: NotionView) {
    this.view = v;
    const waiting = v.queue.filter((e) => e.status === "pending" || e.status === "fallback").length;
    const dot = v.mode === "off" ? "○" : v.connected === false ? "🔴" : v.connected ? "🟢" : "⚪";
    this.btn.title = v.connected === false ? `노션 연결 안 됨: ${v.error ?? ""}` : "노션 기록";
    setBtnLabel(this.btn, "📒", "노션", `${dot}${waiting ? ` ${waiting}` : ""}`);
    if (!this.pop.hidden) this.render();
  }

  private async act(fn: () => Promise<unknown>) {
    if (this.busy) return;
    this.busy = true;
    this.render();
    try {
      await fn();
    } catch (e) {
      alert(`노션 작업 실패: ${e}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private render() {
    const v = this.view;
    this.body.replaceChildren();
    if (!v) return;
    const floor = this.floor();

    if (!v.configured) {
      this.body.append(el("div", "ntn-hint",
        `노션 설정이 아직 없어요. 터미널에서 "ai-office notion init" 을 실행하고 ${v.configFile} 에 내 페이지 ID와 프로젝트 표를 채운 뒤 [연결 확인]을 누르세요.`));
    }

    // connection
    const conn = el("div", "ntn-row");
    const state = v.connected === null ? "아직 확인 안 함" : v.connected ? "연결됨" : `연결 안 됨 — ${v.error ?? ""}`;
    conn.append(el("span", `ntn-state ${v.connected ? "ok" : v.connected === false ? "bad" : ""}`, `노션 커넥터: ${state}`));
    const check = el("button", "ntn-mini", this.busy ? "확인 중…" : "연결 확인");
    check.disabled = this.busy;
    check.onclick = () => void this.act(() => this.api.post("/api/notion/check"));
    conn.append(check);
    this.body.append(conn);

    // mode
    const mode = el("div", "ntn-row");
    const sel = el("select");
    for (const [m, label] of MODES) sel.append(new Option(label, m, false, m === v.mode));
    sel.onchange = () => void this.act(() => this.api.post("/api/notion/mode", { mode: sel.value }));
    mode.append(el("span", "ntn-label", "기록 방식"), sel);
    this.body.append(mode, el("div", "ntn-hint", MODES.find((x) => x[0] === v.mode)?.[2] ?? ""));

    // this floor's project
    if (floor) {
      const map = el("div", "ntn-row");
      const ps = el("select");
      ps.append(new Option("노션 기록 안 함", ""));
      for (const p of v.projects) ps.append(new Option(`${p.no}. ${p.short}`, String(p.no), false, v.mapping[floor] === p.no));
      if (v.mapping[floor] == null) ps.value = "";
      ps.onchange = () => void this.act(() => this.api.post("/api/notion/map", { floor, no: ps.value ? Number(ps.value) : null }));
      map.append(el("span", "ntn-label", "이 층의 프로젝트"), ps);
      this.body.append(map);
      if (v.mapping[floor] != null) {
        const wk = el("div", "ntn-row");
        const b = el("button", "ntn-mini", "이번주 할 일 보기");
        b.onclick = () => void this.loadWeekly(floor);
        wk.append(b);
        this.body.append(wk);
        if (this.weeklyFor === floor && this.weeklyText) this.body.append(this.weeklyText);
      }
    }

    // queue
    const open = v.queue.filter((e) => e.status === "pending" || e.status === "fallback" || e.status === "sending");
    const head = el("div", "ntn-row");
    head.append(el("span", "ntn-label", `일일정리 대기열 (${open.length})`));
    if (open.some((e) => e.status !== "sending")) {
      const all = el("button", "ntn-mini primary", "모두 기록");
      all.disabled = this.busy;
      all.onclick = () => void this.act(() => this.approve(open.map((e) => e.id)));
      head.append(all);
    }
    this.body.append(head);
    const list = el("div", "srch-list");
    const shown = [...open, ...v.queue.filter((e) => !open.includes(e)).slice(0, 5)];
    if (!shown.length) list.append(el("div", "srch-empty", "노션 프로젝트 층의 세션이 요약되면 여기에 쌓여요"));
    for (const e of shown) list.append(this.entry(e));
    this.body.append(list);
  }

  private entry(e: NotionEntry): HTMLElement {
    const box = el("div", `srch-hit ntn-entry ${e.status}`);
    const meta = el("div", "srch-meta");
    meta.append(el("span", `srch-kind ${e.status === "sent" ? "summary" : ""}`, STATUS[e.status]), document.createTextNode(` ${e.date} · ${e.projectNo}. ${e.short}`));
    box.append(meta, el("pre", "ntn-md", e.markdown));
    if (e.error) box.append(el("div", "ntn-hint", `노션 실패: ${e.error} (프로젝트의 주간업무_전달.md에 남겼어요)`));
    if (e.status === "pending" || e.status === "fallback") {
      const row = el("div", "ntn-row");
      const send = el("button", "ntn-mini primary", e.status === "fallback" ? "다시 기록" : "기록");
      send.disabled = this.busy;
      send.onclick = () => void this.act(() => this.approve([e.id]));
      const skip = el("button", "ntn-mini", "건너뛰기");
      skip.disabled = this.busy;
      skip.onclick = () => void this.act(() => this.api.post("/api/notion/skip", { id: e.id }));
      row.append(send, skip);
      box.append(row);
    }
    return box;
  }

  private async loadWeekly(floor: string) {
    this.weeklyFor = floor;
    this.weeklyText = el("div", "ntn-hint", "주간보고 읽는 중… (30초쯤 걸려요)");
    this.render();
    try {
      const r = (await (await fetch(`/api/notion/weekly?floor=${encodeURIComponent(floor)}`)).json()) as {
        week: string; text: string | null; missing?: boolean; error?: string;
      };
      this.weeklyText = r.text
        ? el("pre", "ntn-md ntn-weekly", `${r.week}\n${r.text}`)
        : el("div", "ntn-hint", r.missing
          ? `${r.week} 주간보고 페이지가 아직 없어요. 주간보고는 work_manager에서 만들어요.`
          : `주간보고를 읽지 못했어요: ${r.error ?? "알 수 없음"}`);
    } catch (e) {
      this.weeklyText = el("div", "ntn-hint", `주간보고를 읽지 못했어요: ${e}`);
    }
    this.render();
  }
}
