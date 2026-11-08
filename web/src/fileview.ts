// 파일 열어 보기 팝업: 왼쪽(2)에 폴더 구조, 오른쪽(8)에 파일 내용.
// [폴더] 탭에서 파일을 누르면 열리고, 팝업 안에서도 옆 폴더 나무로 다른 파일을 바로 열 수 있습니다.
import type { FileView, FloorView } from "../../shared/types.ts";
import type { CcApi } from "./ccpanes.ts";
import { esc } from "./ccpanes.ts";
import { highlight } from "./highlight.ts";
import "./highlight.css";
import { TreePane } from "./treepane.ts";

/** 한 번에 그릴 최대 줄 수 (아주 큰 파일에서 화면이 멎지 않게) */
const MAX_LINES = 4000;

function size(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const quote = (p: string) => (/[\s'"]/.test(p) ? `'${p.replace(/'/g, `'\\''`)}'` : p);

export class FileViewer {
  private api: CcApi;
  private dlg: HTMLDialogElement;
  private nameEl: HTMLElement;
  private metaEl: HTMLElement;
  private langEl: HTMLElement;
  private mainEl: HTMLElement;
  private actsEl: HTMLElement;
  private msgEl: HTMLElement;
  /** 고치는 중인가 */
  private editing = false;
  private saving = false;
  private tree: TreePane;
  private floor: string | null = null;
  private cur: FileView | null = null;
  private seq = 0;
  /** 색칠은 비동기라, 그리는 사이에 다른 파일로 넘어갔는지 확인하는 번호 */
  private drawSeq = 0;

  constructor(host: HTMLElement, api: CcApi) {
    this.api = api;
    this.dlg = document.createElement("dialog");
    this.dlg.className = "fv";
    this.dlg.innerHTML = `
      <div class="fv-head">
        <div class="fv-title"><b class="fv-name"></b><span class="fv-meta"></span><span class="fv-lang"></span></div>
        <span class="fv-msg"></span>
        <div class="fv-acts"></div>
        <button class="fv-btn" type="button" data-act="full" title="전체 화면">⛶</button>
        <button class="fv-btn" type="button" data-act="close" aria-label="닫기">✕</button>
      </div>
      <div class="fv-body">
        <aside class="fv-side"></aside>
        <main class="fv-main"></main>
      </div>`;
    host.appendChild(this.dlg);
    this.nameEl = this.dlg.querySelector(".fv-name")!;
    this.metaEl = this.dlg.querySelector(".fv-meta")!;
    this.langEl = this.dlg.querySelector(".fv-lang")!;
    this.mainEl = this.dlg.querySelector(".fv-main")!;
    this.actsEl = this.dlg.querySelector(".fv-acts")!;
    this.msgEl = this.dlg.querySelector(".fv-msg")!;

    // 왼쪽 사이드바: 같은 폴더 나무 (고르개·안내 없이 좁게)
    this.tree = new TreePane(api, {
      compact: true,
      onFile: (rel: string) => {
        if (!this.floor || !this.leaveEdit()) return;
        void this.show(this.floor, rel);
      },
    });
    this.tree.el.hidden = false;
    this.dlg.querySelector(".fv-side")!.appendChild(this.tree.el);

    this.dlg.addEventListener("click", (e) => this.onClick(e));
    this.dlg.addEventListener("close", () => document.body.classList.remove("md-open"));
    this.dlg.addEventListener("cancel", () => this.dlg.classList.remove("full"));
  }

  /** 팝업을 열고 그 파일을 보여 줍니다 */
  open(floor: string, rel: string, floors: FloorView[]): void {
    this.floor = floor;
    if (!this.dlg.open) {
      document.body.classList.add("md-open");
      this.dlg.showModal();
    }
    this.tree.showFloor(floor, floors); // 사이드바 나무도 이 층으로
    void this.show(floor, rel);
  }

  /** 고치던 중이면 버려도 되는지 묻습니다 */
  private leaveEdit(): boolean {
    if (!this.editing || !this.dirty()) return true;
    if (!confirm("고친 내용을 저장하지 않고 닫을까요?")) return false;
    this.editing = false;
    return true;
  }

  private dirty(): boolean {
    const ta = this.mainEl.querySelector<HTMLTextAreaElement>(".fv-edit");
    return !!ta && ta.value !== (this.cur?.text ?? "");
  }

  private async show(floor: string, rel: string): Promise<void> {
    const seq = ++this.seq;
    this.editing = false;
    this.msgEl.textContent = "";
    this.nameEl.textContent = rel;
    this.metaEl.textContent = "여는 중…";
    this.langEl.textContent = "";
    this.mainEl.innerHTML = `<div class="fv-note">여는 중…</div>`;
    try {
      const v = await this.api.file(floor, rel);
      if (seq !== this.seq) return;
      this.cur = v;
      this.tree.setSelected(rel);
      this.metaEl.textContent = `${size(v.size)}${v.kind === "text" ? ` · ${v.lines}줄` : ""}`;
      this.draw(floor, v);
      this.buttons();
    } catch (e) {
      if (seq !== this.seq) return;
      this.metaEl.textContent = "";
      this.mainEl.innerHTML = `<div class="fv-note bad">${esc(errMsg(e))}</div>`;
      this.buttons();
    }
  }

  private draw(floor: string, v: FileView): void {
    this.drawSeq++;
    if (v.kind === "image") {
      this.mainEl.innerHTML = `<div class="fv-img"><img src="${esc(this.api.fileUrl(floor, v.rel))}" alt="${esc(v.rel)}"></div>`;
      return;
    }
    if (v.kind !== "text" || v.text === null) {
      this.mainEl.innerHTML = `<div class="fv-note">${v.kind === "big" ? "너무 커서 열지 않았어요" : "글 파일이 아니에요"} · ` +
        `${esc(size(v.size))}<br><span class="fv-path">${esc(v.path)}</span></div>`;
      return;
    }
    const lines = v.text.split(/\r?\n/);
    const shown = lines.slice(0, MAX_LINES);
    const code = shown.join("\n");
    const gutter = shown.map((_, i) => i + 1).join("\n");
    const tail = lines.length > MAX_LINES
      ? `<div class="fv-note">${lines.length - MAX_LINES}줄은 더 있어요 (앞 ${MAX_LINES}줄만 보여 줍니다)</div>` : "";
    // 색칠 전에 글부터 띄우고(큰 파일에서도 바로 보이게), 칠해지면 바꿔 끼웁니다
    this.mainEl.innerHTML =
      `<div class="fv-code"><pre class="fv-gutter">${gutter}</pre>` +
      `<pre class="fv-src"><code class="hljs">${esc(code)}</code></pre></div>${tail}`;
    this.mainEl.scrollTop = 0;
    const seq = this.drawSeq;
    void highlight(code, v.rel).then(({ html, language }) => {
      if (seq !== this.drawSeq) return;
      const el = this.mainEl.querySelector(".fv-src code");
      if (!el) return;
      el.innerHTML = html;
      if (language) el.className = `hljs language-${language}`;
      this.langEl.textContent = language ?? "";
    });
  }

  /** 머리말 버튼 (파일 종류와 고치는 중인지에 따라) */
  private buttons(): void {
    const v = this.cur;
    const canEdit = !!v && v.kind === "text";
    this.actsEl.innerHTML =
      (this.editing
        ? `<button class="fv-btn go" type="button" data-act="save"${this.saving ? " disabled" : ""}>저장</button>` +
          `<button class="fv-btn" type="button" data-act="cancel">취소</button>`
        : (canEdit ? `<button class="fv-btn" type="button" data-act="edit">✎ 편집</button>` : "")) +
      (v ? `<button class="fv-btn" type="button" data-act="path" title="이 파일 경로를 터미널 입력줄에 넣기">경로 넣기</button>` : "");
  }

  /** 고치기 화면 (글 파일만) */
  private edit(): void {
    const v = this.cur;
    if (!v || v.kind !== "text") return;
    this.editing = true;
    this.mainEl.innerHTML = `<textarea class="fv-edit" spellcheck="false"></textarea>`;
    const ta = this.mainEl.querySelector<HTMLTextAreaElement>(".fv-edit")!;
    ta.value = v.text ?? "";
    ta.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void this.save();
      }
      if (e.key === "Tab") {
        // 탭은 들여쓰기로 (창을 빠져나가지 않게)
        e.preventDefault();
        const at = ta.selectionStart;
        ta.value = `${ta.value.slice(0, at)}  ${ta.value.slice(ta.selectionEnd)}`;
        ta.selectionStart = ta.selectionEnd = at + 2;
      }
    });
    ta.focus();
    this.buttons();
  }

  private async save(): Promise<void> {
    const v = this.cur;
    const ta = this.mainEl.querySelector<HTMLTextAreaElement>(".fv-edit");
    if (!v || !ta || !this.floor || this.saving) return;
    this.saving = true;
    this.msgEl.textContent = "저장하는 중…";
    this.msgEl.className = "fv-msg";
    this.buttons();
    try {
      const next = await this.api.saveFile(this.floor, v.rel, ta.value, v.mtime);
      this.cur = next;
      this.metaEl.textContent = `${size(next.size)} · ${next.lines}줄`;
      this.msgEl.textContent = "저장했어요";
      this.msgEl.className = "fv-msg ok";
      setTimeout(() => {
        if (this.msgEl.textContent === "저장했어요") this.msgEl.textContent = "";
      }, 2500);
    } catch (e) {
      this.msgEl.textContent = errMsg(e);
      this.msgEl.className = "fv-msg bad";
    } finally {
      this.saving = false;
      this.buttons();
    }
  }

  private onClick(e: Event): void {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "close") {
      if (this.leaveEdit()) this.dlg.close();
      return;
    }
    if (act === "full") {
      this.dlg.classList.toggle("full");
      return;
    }
    if (act === "edit") return this.edit();
    if (act === "save") return void this.save();
    if (act === "cancel") {
      if (!this.leaveEdit()) return;
      this.editing = false;
      if (this.cur && this.floor) this.draw(this.floor, this.cur);
      this.buttons();
      return;
    }
    if (act === "path" && this.cur) {
      this.api.toTerminal(quote(this.cur.path), false);
      if (this.leaveEdit()) this.dlg.close();
    }
  }
}
