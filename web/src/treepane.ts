// [폴더] 탭: 프로젝트 폴더 구조를 나무 그래프로 보여 줍니다.
// 한 겹씩 서버에서 읽어 오기 때문에 큰 저장소에서도 가볍고, 파일은 터미널로 끌어다 놓거나
// 눌러서 경로를 입력줄에 넣을 수 있습니다. 층(프로젝트) 고르기도 여기서 합니다.
import type { FloorView, TreeEntry, TreeView } from "../../shared/types.ts";
import { Pane, esc } from "./ccpanes.ts";
import type { CcApi, CcCtx } from "./ccpanes.ts";

/** 화면에 그릴 한 줄 */
interface Row {
  entry: TreeEntry;
  depth: number;
  open: boolean;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function size(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

export interface TreeOpts {
  /** 팝업 사이드바용: 고르개·안내 없이 나무만 */
  compact?: boolean;
  /** 파일을 눌렀을 때 (기본은 경로를 터미널 입력줄에 넣기) */
  onFile?: (rel: string, abs: string) => void;
}

export class TreePane extends Pane {
  private opts: TreeOpts;
  private floor: string | null = null;
  private selected: string | null = null;
  private root = "";
  /** 상대 경로 -> 그 폴더의 한 겹 */
  private levels = new Map<string, TreeEntry[]>();
  private open = new Set<string>();
  private busy = "";
  private msg = "";
  private seq = 0;

  constructor(api: CcApi, opts: TreeOpts = {}) {
    super(api, "cc-tree");
    this.opts = opts;
    if (opts.compact) this.el.classList.add("compact");
    this.el.addEventListener("dragstart", (e) => {
      const node = (e.target as HTMLElement).closest<HTMLElement>(".tg-node");
      const abs = node?.dataset.abs;
      if (!abs || !e.dataTransfer) return;
      e.dataTransfer.effectAllowed = "copy";
      e.dataTransfer.setData("text/plain", abs);
      e.dataTransfer.setData("application/x-office-path", abs);
    });
    this.el.addEventListener("change", (e) => {
      const sel = (e.target as HTMLElement).closest<HTMLSelectElement>(".tg-floor");
      if (!sel) return;
      const f = this.ctx?.floors.find((x) => x.key === sel.value);
      if (f) this.api.pickFloor(f);
    });
  }

  /** 팝업 사이드바: 층만 알려 주면 그 프로젝트 나무를 띄웁니다 */
  showFloor(floor: string, floors: FloorView[]): void {
    this.update({ session: null, sessions: [], floors, accounts: [], mode: "auto", floor });
  }

  /** 지금 열어 보고 있는 파일 표시 */
  setSelected(rel: string | null): void {
    if (this.selected === rel) return;
    this.selected = rel;
    this.draw();
  }

  update(ctx: CcCtx): void {
    const moved = ctx.floor !== this.floor;
    this.ctx = ctx;
    if (!moved) {
      // 층 목록만 바뀐 경우: 고르개만 다시
      const sel = this.el.querySelector<HTMLSelectElement>(".tg-floor");
      if (sel && sel.options.length !== ctx.floors.length) this.draw();
      return;
    }
    this.floor = ctx.floor;
    this.levels.clear();
    this.open.clear();
    this.msg = "";
    this.draw();
    void this.load("");
  }

  /** 한 겹 읽기 (이미 읽었으면 그대로) */
  private async load(rel: string): Promise<void> {
    const floor = this.floor;
    if (!floor || this.levels.has(rel)) return;
    const seq = ++this.seq;
    this.busy = rel ? "" : "폴더 읽는 중…";
    this.draw();
    try {
      const v: TreeView = await this.api.tree(floor, rel);
      if (seq !== this.seq && rel === "") return;
      this.root = v.root;
      this.levels.set(rel, v.entries);
      if (v.more) this.msg = `${v.more}개는 너무 많아 접어 뒀어요.`;
    } catch (e) {
      this.msg = errMsg(e);
    } finally {
      this.busy = "";
      this.draw();
    }
  }

  /** 펼쳐진 것만 평평하게 (그릴 순서대로) */
  private rows(rel = "", depth = 0, out: Row[] = []): Row[] {
    for (const entry of this.levels.get(rel) ?? []) {
      const open = this.open.has(entry.rel);
      out.push({ entry, depth, open });
      if (entry.dir && open) this.rows(entry.rel, depth + 1, out);
    }
    return out;
  }

  protected draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const cur = ctx.floors.find((f) => f.key === ctx.floor);
    const compact = !!this.opts.compact;
    const picker = `<select class="tg-floor" title="프로젝트(층) 고르기">` +
      [...ctx.floors].sort((a, b) => a.number - b.number).map((f) =>
        `<option value="${esc(f.key)}"${f.key === ctx.floor ? " selected" : ""}>${f.number}F · ${esc(f.name)}</option>`).join("") +
      `</select>`;
    const rows = this.rows();
    const nodes = rows.map(({ entry, depth, open }) =>
      `<div class="tg-node${entry.dir ? " dir" : " file"}${open ? " open" : ""}` +
        `${entry.rel === this.selected ? " on" : ""}" style="--d:${depth}"` +
        ` data-rel="${esc(entry.rel)}" data-dir="${entry.dir ? 1 : 0}"` +
        ` data-abs="${esc(`${this.root}/${entry.rel}`)}" draggable="true"` +
        ` title="${esc(entry.dir ? "눌러서 펼치기" : "눌러서 경로 넣기 · 끌어서 터미널에 놓기")}">` +
        `<span class="tg-mark">${entry.dir ? (open ? "▾" : "▸") : "·"}</span>` +
        `<span class="tg-name">${esc(entry.name)}</span>` +
        `<span class="tg-meta">${entry.dir ? `${entry.children}` : size(entry.size)}</span>` +
      `</div>`).join("");
    this.el.innerHTML =
      (compact ? "" :
        `<div class="tg-top">${picker}` +
          (cur ? `<button class="cc-mini" type="button" data-act="new">＋ 새 작업</button>` : "") +
        `</div>`) +
      `<div class="cc-dim cc-path tg-root">${esc(compact ? (cur?.name ?? "") : this.root || cur?.cwd || "")}</div>` +
      (this.busy ? `<div class="cc-busy">${esc(this.busy)}</div>` : "") +
      (this.msg ? `<div class="cc-msg cc-dim">${esc(this.msg)}</div>` : "") +
      `<div class="tg-graph">${nodes || (this.busy ? "" : this.empty("폴더가 비어 있어요."))}</div>` +
      (compact ? "" :
        `<div class="cc-dim cc-note">폴더를 누르면 펼쳐지고, <b>파일을 누르면 열어 보는 창</b>이 뜹니다. ` +
          `터미널로 <b>끌어다 놓으면</b> 경로가 입력줄에 들어갑니다.</div>`);
  }

  protected async onClick(e: Event): Promise<void> {
    const act = this.act(e);
    if (act === "new") {
      const f = this.ctx?.floors.find((x) => x.key === this.ctx?.floor);
      if (f) this.api.newTask(f);
      return;
    }
    const node = (e.target as HTMLElement).closest<HTMLElement>(".tg-node");
    if (!node) return;
    const rel = node.dataset.rel ?? "";
    if (node.dataset.dir === "1") {
      if (this.open.has(rel)) this.open.delete(rel);
      else {
        this.open.add(rel);
        await this.load(rel);
      }
      return this.draw();
    }
    const abs = node.dataset.abs ?? "";
    if (this.opts.onFile) return this.opts.onFile(rel, abs);
    if (this.floor) this.api.openFile(this.floor, rel); // 열어 보기 팝업

  }
}
