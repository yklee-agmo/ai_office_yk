// "🔍 기억" header card: search past conversations and memory summaries (GET /api/search).
import type { SearchHit } from "../../shared/types.ts";
import { setBtnLabel } from "./hdrbtn.ts";

function stamp(ts: number) {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** snippet with «match» markers -> safe DOM nodes with <mark> */
function snippetNodes(text: string): Node[] {
  const out: Node[] = [];
  const re = /«([^»]*)»/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    const mark = document.createElement("mark");
    mark.textContent = m[1];
    out.push(mark);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

export class SearchBox {
  private pop: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private scope: HTMLInputElement;
  private floor: () => string | null;
  private seq = 0;
  private timer: number | undefined;

  constructor(slot: HTMLElement, floor: () => string | null) {
    this.floor = floor;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "srch-btn";
    setBtnLabel(btn, "🔍", "기억");
    slot.classList.add("srch-slot");
    slot.appendChild(btn);

    this.pop = document.createElement("div");
    this.pop.className = "srch-pop";
    this.pop.hidden = true;
    this.pop.innerHTML = `
      <div class="srch-row"><input type="search" placeholder="지난 대화·결정사항 검색 (예: 로그인 버그)" aria-label="기억 검색">
        <label class="srch-scope"><input type="checkbox" checked> 이 층만</label></div>
      <div class="srch-list"></div>`;
    document.body.appendChild(this.pop);
    this.input = this.pop.querySelector("input[type=search]")!;
    this.scope = this.pop.querySelector(".srch-scope input")!;
    this.list = this.pop.querySelector(".srch-list")!;

    btn.addEventListener("click", () => {
      this.pop.hidden = !this.pop.hidden;
      if (!this.pop.hidden) {
        const r = slot.getBoundingClientRect();
        this.pop.style.top = `${r.bottom + 8}px`;
        this.pop.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - this.pop.offsetWidth - 12))}px`;
        this.input.focus();
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (!this.pop.hidden && !this.pop.contains(e.target as Node) && !slot.contains(e.target as Node)) this.pop.hidden = true;
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.pop.hidden = true;
    });
    this.input.addEventListener("input", () => this.debounce());
    this.scope.addEventListener("change", () => this.debounce(0));
  }

  private debounce(ms = 250) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), ms);
  }

  private async run() {
    const q = this.input.value.trim();
    const seq = ++this.seq;
    if (q.length < 2) {
      this.list.replaceChildren();
      return;
    }
    const params = new URLSearchParams({ q, limit: "30" });
    const floor = this.floor();
    if (this.scope.checked && floor) params.set("floor", floor);
    let hits: SearchHit[] = [];
    try {
      const r = await fetch(`/api/search?${params}`);
      hits = ((await r.json()) as { results: SearchHit[] }).results ?? [];
    } catch {
      hits = [];
    }
    if (seq !== this.seq) return;
    this.list.replaceChildren();
    if (!hits.length) {
      const empty = document.createElement("div");
      empty.className = "srch-empty";
      empty.textContent = "찾은 기억이 없어요";
      this.list.appendChild(empty);
      return;
    }
    for (const h of hits) {
      const row = document.createElement("div");
      row.className = "srch-hit";
      const meta = document.createElement("div");
      meta.className = "srch-meta";
      const kind = document.createElement("span");
      kind.className = `srch-kind ${h.kind}`;
      kind.textContent = h.kind === "summary" ? "요약" : h.role === "user" ? "지시" : "답변";
      meta.append(kind, document.createTextNode(` ${stamp(h.ts)} · ${h.name}`));
      const text = document.createElement("div");
      text.className = "srch-text";
      text.append(...snippetNodes(h.snippet));
      row.append(meta, text);
      this.list.appendChild(row);
    }
  }
}
