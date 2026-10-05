// Notion daily log: nothing goes up without a look first. The lines of each day are shown as markdown
// (editable, with a rendered view), and only the approved text is sent.
import { modal, notice } from "./modal.ts";

export interface NotionGroup { date: string; ids: string[]; markdown: string }
export interface NotionApproveApi {
  /** POST /api/notion/preview { sessions } or { ids } ({} = every pending entry) */
  preview(pick: { sessions?: string[]; ids?: string[] }): Promise<{ groups: NotionGroup[] }>;
  /** POST /api/notion/send { ids, edits } */
  send(ids: string[], edits: Record<string, string>): Promise<{ sent: number; fallback: number }>;
}

function esc(v: string): string {
  return v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Just enough markdown for daily-log lines: headings, bullets, **bold**, `code`. */
export function renderMarkdown(md: string): string {
  const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const out: string[] = [];
  let list = false;
  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inline(item[1])}</li>`);
      continue;
    }
    if (list) out.push("</ul>");
    list = false;
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
    else if (line) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("");
}

/** one day: markdown source / rendered view, switched by two small tabs */
function dayEditor(g: NotionGroup): { el: HTMLElement; value: () => string } {
  const wrap = document.createElement("div");
  wrap.className = "md-day";
  wrap.innerHTML = `<div class="md-day-head">📅 ${esc(g.date)} 일일정리 <span class="md-muted">${g.ids.length}줄</span>
    <span class="md-tab"><button type="button" data-v="view" class="on">미리보기</button><button type="button" data-v="src">마크다운 편집</button></span></div>`;
  const view = document.createElement("div");
  view.className = "md-view";
  const src = document.createElement("textarea");
  src.className = "md-src";
  src.value = g.markdown;
  src.hidden = true;
  view.innerHTML = renderMarkdown(g.markdown);
  wrap.append(view, src);
  wrap.querySelector(".md-tab")!.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!b) return;
    const editing = b.dataset.v === "src";
    src.hidden = !editing;
    view.hidden = editing;
    if (!editing) view.innerHTML = renderMarkdown(src.value);
    for (const x of wrap.querySelectorAll(".md-tab button")) x.classList.toggle("on", x === b);
    if (editing) src.focus();
  });
  return { el: wrap, value: () => src.value };
}

/**
 * Show what would go to the Notion daily log and send it only when approved.
 * Returns "sent" | "skipped" (declined) | "none" (nothing to send).
 */
export async function approveNotion(api: NotionApproveApi, pick: { sessions?: string[]; ids?: string[] }, who = ""): Promise<"sent" | "skipped" | "none"> {
  let groups: NotionGroup[];
  try {
    groups = (await api.preview(pick)).groups;
  } catch (e) {
    await notice("노션 기록을 불러오지 못했어요", "bad", (e as Error).message);
    return "skipped";
  }
  if (!groups.length) return "none";
  const body = document.createElement("div");
  const editors = groups.map((g) => {
    const d = dayEditor(g);
    body.append(d.el);
    return { g, value: d.value };
  });
  const lines = groups.reduce((n, g) => n + g.ids.length, 0);
  const go = await modal<"send">({
    title: `${who ? `${who} ` : ""}노션 일일정리에 ${lines}줄을 올릴까요?`, tone: "info", wide: true,
    lead: "세션별 한 줄 요약이에요. [마크다운 편집]에서 고친 내용 그대로 올라가요.\n기존 일일정리 내용은 건드리지 않고 그날 페이지 끝에 덧붙여요.",
    body,
    actions: [{ value: "send", label: "승인하고 업로드", kind: "primary" }],
  });
  if (go !== "send") return "skipped";
  const ids = editors.flatMap((x) => x.g.ids);
  const edits = Object.fromEntries(editors.map((x) => [x.g.date, x.value()]));
  try {
    const r = await api.send(ids, edits);
    if (r.fallback) {
      await notice("노션에 올리지 못했어요", "warn", `${r.fallback}줄은 프로젝트 폴더의 주간업무_전달.md에 남겼어요. 나중에 다시 보낼 수 있어요.`);
      return "skipped";
    }
    return "sent";
  } catch (e) {
    await notice("노션 업로드 실패", "bad", (e as Error).message);
    return "skipped";
  }
}
