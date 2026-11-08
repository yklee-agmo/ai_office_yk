// [그래프] 탭: 오피스 화면이 못 보여 주는 "지나간 시간"을 봅니다.
//  위: 세션별 활동 띠 (언제 일했고, 언제 사람을 기다렸는지) — 띠를 누르면 그 세션의 기록으로
//  아래: 시간대별 도구 호출·일한 시간 막대, 계정별 시간, 주간보고용 복사
import type { GraphLane, GraphView } from "../../shared/types.ts";
import { Pane, esc } from "./ccpanes.ts";
import type { CcApi, CcCtx } from "./ccpanes.ts";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 상태별 띠 색 (오피스 구역 색과 맞춤) */
const BAND: Record<string, string> = {
  working: "#8ccb8a", thinking: "#8fb3e8", waiting: "#f2c14e",
  done: "#5f564e", idle: "#4a423a", resting: "#3a332d", ended: "#2b2622",
};
const BAND_LABEL: Record<string, string> = {
  working: "작업", thinking: "계획", waiting: "확인 기다림", done: "완료 후 대기",
  idle: "대기", resting: "쉼", ended: "종료",
};

export function hm(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min}분`;
  return `${Math.floor(min / 60)}시간 ${min % 60}분`;
}
function clock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
function day(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
const hex = (c: number) => "#" + ((c >>> 0) & 0xffffff).toString(16).padStart(6, "0");

export class GraphPane extends Pane {
  private range: "today" | "week" = "today";
  private hereOnly = true;
  private data: GraphView | null = null;
  private busy = "";
  private msg = "";
  private seq = 0;
  private floor: string | null = null;

  constructor(api: CcApi) {
    super(api, "cc-graph");
    // 보고 있는 동안에는 가끔 새로 읽습니다
    setInterval(() => {
      if (!this.el.hidden && !this.busy) void this.load(false);
    }, 30_000);
  }

  update(ctx: CcCtx): void {
    const moved = ctx.floor !== this.floor;
    this.ctx = ctx;
    if (!moved && this.data) return;
    this.floor = ctx.floor;
    this.draw();
    void this.load(true);
  }

  private async load(show: boolean): Promise<void> {
    const seq = ++this.seq;
    if (show) this.busy = "읽는 중…";
    this.draw();
    try {
      const v = await this.api.graph(this.range, this.hereOnly ? this.ctx?.floor ?? null : null);
      if (seq !== this.seq) return;
      this.data = v;
      this.msg = "";
    } catch (e) {
      this.msg = errMsg(e);
    } finally {
      this.busy = "";
      this.draw();
    }
  }

  /** 세션 하나의 띠 (가로 100%를 기간으로 나눠서) */
  private laneRow(lane: GraphLane, from: number, to: number): string {
    const span = Math.max(1, to - from);
    const bars = lane.spans.map((s) => {
      const left = ((s.from - from) / span) * 100;
      const width = Math.max(0.35, ((s.to - s.from) / span) * 100);
      const title = `${BAND_LABEL[s.state] ?? s.state} · ${clock(s.from)}~${clock(s.to)} (${hm(s.to - s.from)})`;
      return `<i class="gp-band" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%;background:${BAND[s.state] ?? "#4a423a"}"` +
        ` title="${esc(title)}" data-at="${s.from}"></i>`;
    }).join("");
    return `<div class="gp-lane" data-id="${esc(lane.id)}" title="누르면 이 세션의 기록으로">` +
      `<div class="gp-who"><span class="gp-dot" style="background:${hex(lane.color)}"></span>` +
        `<b>${esc(lane.name)}</b><span class="cc-dim">${esc(lane.project)}</span></div>` +
      `<div class="gp-track">${bars}</div>` +
      `<div class="gp-num">${hm(lane.activeMs)}${lane.blockedMs > 60_000 ? `<span class="gp-blocked"> +${hm(lane.blockedMs)}</span>` : ""}</div>` +
    `</div>`;
  }

  /** 막대 한 줄 */
  private bars(values: number[], labels: string[], fmt: (n: number) => string, color: string): string {
    const max = Math.max(1, ...values);
    return `<div class="gp-bars">` + values.map((v, i) =>
      `<i style="height:${Math.max(2, (v / max) * 100).toFixed(1)}%;background:${color}"` +
      ` title="${esc(labels[i])} · ${esc(fmt(v))}"></i>`).join("") + `</div>`;
  }

  protected draw(): void {
    const d = this.data;
    const head =
      `<div class="gp-top">` +
        `<div class="gp-seg"><button class="gp-tb${this.range === "today" ? " on" : ""}" type="button" data-act="today">오늘</button>` +
        `<button class="gp-tb${this.range === "week" ? " on" : ""}" type="button" data-act="week">이번 주</button></div>` +
        `<label class="cc-chk"><input type="checkbox" data-act="scope"${this.hereOnly ? " checked" : ""}> 이 층만</label>` +
        `<span class="cc-grow"></span>` +
        `<button class="cc-mini" type="button" data-act="copy">보고용 복사</button>` +
      `</div>`;
    if (!d) {
      this.el.innerHTML = head + this.empty(this.busy || this.msg || "읽는 중…");
      return;
    }
    const ticks = this.range === "today"
      ? [0, 6, 12, 18].map((h) => ({ at: d.from + h * 3_600_000, text: `${h}시` }))
      : d.buckets.filter((_, i) => i % 2 === 0).map((b) => ({ at: b.at, text: day(b.at) }));
    const span = Math.max(1, d.to - d.from);
    const axis = ticks.map((t) => `<span style="left:${(((t.at - d.from) / span) * 100).toFixed(2)}%">${esc(t.text)}</span>`).join("");
    const labels = d.buckets.map((b) => (this.range === "today" ? `${new Date(b.at).getHours()}시` : day(b.at)));

    this.el.innerHTML = head +
      (d.lanes.length
        ? `<div class="gp-lanes">${d.lanes.slice(0, 12).map((l) => this.laneRow(l, d.from, d.to)).join("")}</div>` +
          `<div class="gp-axis">${axis}</div>` +
          `<div class="gp-legend">` +
            ["working", "thinking", "waiting", "resting"].map((k) =>
              `<span><i style="background:${BAND[k]}"></i>${BAND_LABEL[k]}</span>`).join("") +
          `</div>`
        : this.empty(this.range === "today" ? "오늘은 아직 기록이 없어요." : "이 기간에는 기록이 없어요.")) +
      `<div class="cc-head">숫자</div>` +
      `<div class="gp-nums">` +
        `<div class="gp-num-row"><span>도구 호출</span>${this.bars(d.buckets.map((b) => b.tools), labels, (n) => `${n}회`, "#8fc7d9")}<b>${d.totals.toolCalls}</b></div>` +
        `<div class="gp-num-row"><span>일한 시간</span>${this.bars(d.buckets.map((b) => b.activeMs), labels, hm, "#8ccb8a")}<b>${hm(d.totals.activeMs)}</b></div>` +
      `</div>` +
      `<div class="gp-facts">` +
        `<span>커밋 <b>${d.totals.commits}</b></span><span>미push <b>${d.totals.unpushed}</b></span>` +
        `<span>세션 <b>${d.totals.sessions}</b></span>` +
        `<span title="확인을 기다린 시간 (한 번에 30분까지 셈)">기다림 <b>${hm(d.totals.blockedMs)}</b></span>` +
      `</div>` +
      (d.accounts.length > 1
        ? `<div class="cc-head">계정별</div><div class="gp-facts">` +
          d.accounts.map((a) => `<span>${esc(this.accountName(a.name))} <b>${hm(a.activeMs)}</b></span>`).join("") + `</div>`
        : "") +
      (d.stuck.length
        ? `<div class="cc-head">오래 멈춰 있던 곳</div><ul class="cc-list">` +
          d.stuck.slice(0, 5).map((s) =>
            `<li class="cc-row" data-id="${esc(s.id)}"><span class="cc-ic">⚠</span>` +
            `<div class="cc-grow"><b>${esc(s.name)}</b><div class="cc-dim">${clock(s.from)}부터 ${hm(s.to - s.from)}</div></div></li>`).join("") +
          `</ul>`
        : "") +
      (this.msg ? `<div class="cc-msg cc-bad">${esc(this.msg)}</div>` : "") +
      `<div class="cc-dim cc-note">띠나 이름을 누르면 그 세션의 [기록]으로 갑니다. ` +
        `일한 시간은 계획+작업이고, 소식이 10분 넘게 끊기면 쉰 것으로 봅니다.</div>`;
  }

  private accountName(name: string): string {
    const a = this.ctx?.accounts.find((x) => x.name === name);
    return a?.label ?? a?.name ?? name;
  }

  /** 주간보고에 붙일 수 있게 마크다운으로 */
  private report(d: GraphView): string {
    const when = this.range === "today" ? day(d.from) : `${day(d.from)}~${day(d.to)}`;
    const lines = [
      `## ${when} 작업 요약`,
      ``,
      `- 일한 시간 ${hm(d.totals.activeMs)} · 도구 ${d.totals.toolCalls}회 · 커밋 ${d.totals.commits}개` +
        (d.totals.unpushed ? ` · 미push ${d.totals.unpushed}개` : ""),
      ...(d.accounts.length > 1
        ? [`- 계정별: ${d.accounts.map((a) => `${this.accountName(a.name)} ${hm(a.activeMs)}`).join(" · ")}`] : []),
      ``,
      `| 세션 | 프로젝트 | 일한 시간 | 도구 |`,
      `|---|---|---|---|`,
      ...d.lanes.slice(0, 12).map((l) => `| ${l.name} | ${l.project} | ${hm(l.activeMs)} | ${l.toolCalls} |`),
    ];
    if (d.stuck.length) {
      lines.push("", "멈춰 있던 곳: " + d.stuck.slice(0, 5).map((s) => `${s.name}(${clock(s.from)}, ${hm(s.to - s.from)})`).join(", "));
    }
    return lines.join("\n");
  }

  protected async onClick(e: Event): Promise<void> {
    const act = this.act(e);
    if (act === "today" || act === "week") {
      if (this.range === act) return;
      this.range = act;
      return void this.load(true);
    }
    if (act === "scope") {
      this.hereOnly = !this.hereOnly;
      return void this.load(true);
    }
    if (act === "copy") {
      if (!this.data) return;
      try {
        await navigator.clipboard.writeText(this.report(this.data));
        this.msg = "보고용 글을 복사했어요. 노션이나 메모에 붙여 넣으세요.";
      } catch {
        this.msg = "복사하지 못했어요.";
      }
      return this.draw();
    }
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    if (row?.dataset.id) this.api.pickSession(row.dataset.id);
  }
}
