// [그래프] 탭: 파일 관계 그래프. 노드=파일, 선=가져다 쓰는 관계, 크기=중요도.
// 자리 잡기는 간단한 힘 계산(밀어내기 + 선 당기기 + 가운데 모으기)을 몇 프레임 돌려서 합니다.
import type { DepGraph, DepNode } from "../../shared/types.ts";
import { Pane, esc } from "./ccpanes.ts";
import type { CcApi, CcCtx } from "./ccpanes.ts";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** 폴더별 색 (오피스 색감) */
const COLORS = ["#8ccb8a", "#8fc7d9", "#e8c983", "#c9a0e8", "#f0a8a2", "#9fd98f", "#d9c08f", "#8fb3e8"];
/** 자리 잡기 프레임 수 */
const TICKS = 160;

interface P {
  node: DepNode;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  color: string;
  deg: number;
}

function size(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

export class DepGraphPane extends Pane {
  private floor: string | null = null;
  private data: DepGraph | null = null;
  private busy = "";
  private msg = "";
  private seq = 0;

  private pts: P[] = [];
  private byRel = new Map<string, P>();
  private svg: SVGSVGElement | null = null;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private raf = 0;
  private hover: string | null = null;
  private filter = "";

  constructor(api: CcApi) {
    super(api, "cc-dep");
  }

  update(ctx: CcCtx): void {
    const moved = ctx.floor !== this.floor;
    this.ctx = ctx;
    if (!moved && this.data) return;
    this.floor = ctx.floor;
    this.data = null;
    this.draw();
    void this.load();
  }

  private async load(): Promise<void> {
    const floor = this.floor;
    if (!floor) return;
    const seq = ++this.seq;
    this.busy = "파일 관계를 읽는 중…";
    this.msg = "";
    this.draw();
    try {
      const g = await this.api.depgraph(floor);
      if (seq !== this.seq) return;
      this.data = g;
      this.layout(g);
    } catch (e) {
      this.msg = errMsg(e);
    } finally {
      this.busy = "";
      this.draw();
    }
  }

  /** 노드를 폴더별로 둥글게 벌려 놓고 시작합니다 (처음부터 겹치지 않게) */
  private layout(g: DepGraph): void {
    const dirs = [...new Set(g.nodes.map((n) => n.dir))].sort();
    const deg = new Map<string, number>();
    for (const e of g.edges) {
      deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
      deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
    }
    const max = Math.max(1, ...g.nodes.map((n) => n.score));
    this.pts = g.nodes.map((n, i) => {
      const di = dirs.indexOf(n.dir);
      const a = (di / Math.max(1, dirs.length)) * Math.PI * 2;
      const spread = 120 + (i % 7) * 14;
      return {
        node: n,
        x: Math.cos(a) * spread + (i % 11) * 3,
        y: Math.sin(a) * spread + (i % 13) * 3,
        vx: 0, vy: 0,
        r: 3.5 + Math.sqrt(n.score / max) * 13,
        color: COLORS[Math.abs([...n.dir].reduce((h, c) => h * 31 + c.charCodeAt(0), 7)) % COLORS.length],
        deg: deg.get(n.rel) ?? 0,
      };
    });
    this.byRel = new Map(this.pts.map((p) => [p.node.rel, p]));
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }

  /** 힘 계산 한 번 */
  private tick(g: DepGraph, strength: number): void {
    const pts = this.pts;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      for (let j = i + 1; j < pts.length; j++) {
        const b = pts[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) {
          dx = (i % 3) - 1 || 0.5;
          dy = (j % 3) - 1 || 0.5;
          d2 = 1;
        }
        const d = Math.sqrt(d2);
        const push = (900 + (a.r + b.r) * 40) / d2; // 서로 밀어내기
        const fx = (dx / d) * push;
        const fy = (dy / d) * push;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;
      }
    }
    for (const e of g.edges) {
      const a = this.byRel.get(e.from);
      const b = this.byRel.get(e.to);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const pull = (d - 70) * 0.012; // 이어진 것끼리 당기기
      const fx = (dx / d) * pull;
      const fy = (dy / d) * pull;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }
    for (const p of pts) {
      p.vx -= p.x * 0.004; // 가운데로
      p.vy -= p.y * 0.004;
      p.x += p.vx * strength;
      p.y += p.vy * strength;
      p.vx *= 0.82;
      p.vy *= 0.82;
    }
  }

  /** 프레임마다 조금씩 자리를 잡아 갑니다 */
  private run(g: DepGraph): void {
    cancelAnimationFrame(this.raf);
    let n = 0;
    const step = () => {
      const strength = Math.max(0.15, 1 - n / TICKS);
      this.tick(g, strength);
      this.place();
      if (++n < TICKS) this.raf = requestAnimationFrame(step);
      else this.fit();
    };
    this.raf = requestAnimationFrame(step);
  }

  /** 전체가 화면에 들어오게 */
  private fit(): void {
    if (!this.svg || !this.pts.length) return;
    const xs = this.pts.map((p) => p.x);
    const ys = this.pts.map((p) => p.y);
    const w = Math.max(60, Math.max(...xs) - Math.min(...xs));
    const h = Math.max(60, Math.max(...ys) - Math.min(...ys));
    const box = this.svg.getBoundingClientRect();
    this.zoom = Math.min(3, Math.max(0.15, Math.min((box.width - 30) / w, (box.height - 30) / h)));
    this.panX = -((Math.min(...xs) + Math.max(...xs)) / 2) * this.zoom;
    this.panY = -((Math.min(...ys) + Math.max(...ys)) / 2) * this.zoom;
    this.place();
  }

  /** 좌표만 다시 씁니다 (DOM을 새로 만들지 않습니다) */
  private place(): void {
    const g = this.svg?.querySelector("#dg-world");
    if (!g || !this.svg) return;
    const box = this.svg.getBoundingClientRect();
    g.setAttribute("transform",
      `translate(${(box.width / 2 + this.panX).toFixed(1)},${(box.height / 2 + this.panY).toFixed(1)}) scale(${this.zoom.toFixed(3)})`);
    // 이름표는 확대·축소와 상관없이 같은 크기로 보이게 (전체가 줄어도 읽히게)
    const label = Math.min(14, Math.max(5, 8 / this.zoom));
    for (const p of this.pts) {
      const el = g.querySelector(`[data-rel="${CSS.escape(p.node.rel)}"]`);
      el?.setAttribute("transform", `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
      const text = el?.querySelector("text");
      if (text) {
        text.setAttribute("font-size", label.toFixed(1));
        text.setAttribute("y", (p.r + label * 0.95).toFixed(1));
      }
    }
    for (const line of g.querySelectorAll<SVGLineElement>("line")) {
      const a = this.byRel.get(line.dataset.from ?? "");
      const b = this.byRel.get(line.dataset.to ?? "");
      if (!a || !b) continue;
      line.setAttribute("x1", a.x.toFixed(1));
      line.setAttribute("y1", a.y.toFixed(1));
      line.setAttribute("x2", b.x.toFixed(1));
      line.setAttribute("y2", b.y.toFixed(1));
    }
  }

  protected draw(): void {
    const d = this.data;
    const head =
      `<div class="dg-top">` +
        `<input type="search" class="dg-find" placeholder="파일 이름으로 찾기" value="${esc(this.filter)}">` +
        `<button class="cc-mini" type="button" data-act="refit">⤢ 맞추기</button>` +
        `<button class="cc-mini" type="button" data-act="reload">다시</button>` +
      `</div>`;
    if (!d) {
      this.el.innerHTML = head + this.empty(this.busy || this.msg || "읽는 중…");
      return;
    }
    const top = d.nodes.slice(0, 6);
    this.el.innerHTML = head +
      `<div class="dg-box"><svg class="dg-svg"><g id="dg-world">` +
        d.edges.map((e) => `<line data-from="${esc(e.from)}" data-to="${esc(e.to)}"></line>`).join("") +
        this.pts.map((p) =>
          `<g class="dg-node" data-rel="${esc(p.node.rel)}">` +
            `<circle r="${p.r.toFixed(1)}" fill="${p.color}"></circle>` +
            (p.r > 6.5 ? `<text y="${(p.r + 8).toFixed(1)}">${esc(p.node.name)}</text>` : "") +
          `</g>`).join("") +
      `</g></svg><div class="dg-tip" hidden></div></div>` +
      `<div class="cc-dim cc-note">동그라미=파일, 선=가져다 쓰는 관계, 크기=중요도(남이 많이 쓸수록 큼). ` +
        `누르면 파일이 열리고, 끌어서 옮기고 휠로 크기를 바꿉니다.</div>` +
      `<div class="cc-head">많이 쓰이는 파일</div><ul class="cc-list">` +
        top.map((n) =>
          `<li class="cc-row dg-row" data-rel="${esc(n.rel)}"><span class="cc-num">${n.in}</span>` +
          `<div class="cc-grow"><b>${esc(n.name)}</b><div class="cc-dim">${esc(n.dir || "/")}</div></div>` +
          `<span class="cc-meta">${esc(size(n.size))}</span></li>`).join("") +
      `</ul>` +
      `<div class="gp-facts"><span>파일 <b>${d.files}</b></span><span>관계 <b>${d.edges.length}</b></span>` +
        (d.more ? `<span>안 그린 파일 <b>${d.more}</b></span>` : "") +
        (d.packages.length ? `<span>많이 쓰는 꾸러미 <b>${esc(d.packages[0].name)}</b></span>` : "") +
      `</div>`;
    this.svg = this.el.querySelector(".dg-svg");
    this.wire();
    this.place();
    this.run(d);
    this.applyFilter();
  }

  private wire(): void {
    const svg = this.svg;
    if (!svg) return;
    const tip = this.el.querySelector<HTMLElement>(".dg-tip")!;
    svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      const k = Math.exp(-e.deltaY * 0.0016);
      this.zoom = Math.min(4, Math.max(0.1, this.zoom * k));
      this.place();
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    svg.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX - this.panX, y: e.clientY - this.panY };
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener("pointerup", () => (drag = null));
    svg.addEventListener("pointermove", (e) => {
      if (drag) {
        this.panX = e.clientX - drag.x;
        this.panY = e.clientY - drag.y;
        return this.place();
      }
      const node = (e.target as Element).closest<SVGGElement>(".dg-node");
      const rel = node?.dataset.rel ?? null;
      if (rel === this.hover) return;
      this.hover = rel;
      this.highlight(rel);
      const p = rel ? this.byRel.get(rel) : null;
      tip.hidden = !p;
      if (p) {
        const box = svg.getBoundingClientRect();
        tip.innerHTML = `<b>${esc(p.node.rel)}</b><br>쓰임 ${p.node.in} · 씀 ${p.node.out} · ${size(p.node.size)}`;
        tip.style.left = `${Math.min(box.width - 150, e.clientX - box.left + 10)}px`;
        tip.style.top = `${e.clientY - box.top + 12}px`;
      }
    });
    svg.addEventListener("pointerleave", () => {
      this.hover = null;
      this.highlight(null);
      tip.hidden = true;
    });
    this.el.querySelector<HTMLInputElement>(".dg-find")?.addEventListener("input", (e) => {
      this.filter = (e.target as HTMLInputElement).value.trim().toLowerCase();
      this.applyFilter();
    });
  }

  /** 가리킨 파일과 이어진 것만 또렷하게 */
  private highlight(rel: string | null): void {
    const g = this.svg?.querySelector("#dg-world");
    if (!g) return;
    const near = new Set<string>();
    if (rel) {
      near.add(rel);
      for (const line of g.querySelectorAll<SVGLineElement>("line")) {
        if (line.dataset.from === rel) near.add(line.dataset.to ?? "");
        else if (line.dataset.to === rel) near.add(line.dataset.from ?? "");
      }
    }
    g.classList.toggle("dim", !!rel);
    for (const n of g.querySelectorAll<SVGGElement>(".dg-node")) {
      n.classList.toggle("near", !!rel && near.has(n.dataset.rel ?? ""));
    }
    for (const line of g.querySelectorAll<SVGLineElement>("line")) {
      const on = !!rel && (line.dataset.from === rel || line.dataset.to === rel);
      line.classList.toggle("near", on);
    }
  }

  /** 찾기: 이름이 맞는 것만 또렷하게 */
  private applyFilter(): void {
    const g = this.svg?.querySelector("#dg-world");
    if (!g) return;
    const q = this.filter;
    g.classList.toggle("finding", !!q);
    for (const n of g.querySelectorAll<SVGGElement>(".dg-node")) {
      n.classList.toggle("hit", !!q && (n.dataset.rel ?? "").toLowerCase().includes(q));
    }
  }

  protected onClick(e: Event): void {
    const act = this.act(e);
    if (act === "refit") return this.fit();
    if (act === "reload") return void this.load();
    const rel = (e.target as Element).closest<HTMLElement | SVGGElement>("[data-rel]")?.dataset.rel;
    if (rel && this.floor) this.api.openFile(this.floor, rel);
  }
}
