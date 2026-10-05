// The crate's contents: files a session made (images, videos ...), with thumbnails for images. A click opens
// the file in a new tab (served by the office from the session's list only).
import type { HarvestFile, HarvestKind, SessionView } from "../../shared/types.ts";
import { ask, modal } from "./modal.ts";

const ICON: Record<HarvestKind, string> = { image: "🖼️", video: "🎬", audio: "🎵", model: "🧊", doc: "📄" };
const KIND: Record<HarvestKind, string> = { image: "이미지", video: "동영상", audio: "오디오", model: "3D", doc: "문서" };
/** browsers can't show these, so no <img> thumbnail */
const NO_THUMB = /\.(tif|tiff|heic)$/i;

function size(n: number): string {
  return n < 1024 ? `${n}B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)}KB` : `${(n / 1024 ** 2).toFixed(1)}MB`;
}
function when(ts: number): string {
  const d = new Date(ts);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fileUrl(sessionId: string, f: HarvestFile): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/harvest/file?path=${encodeURIComponent(f.path)}`;
}

/** Show the crate; `clear` empties it (the files stay where they are). */
export async function showHarvest(s: SessionView, clear: () => Promise<unknown>): Promise<void> {
  const files = s.harvest ?? [];
  const list = document.createElement("ul");
  list.className = "md-files";
  for (const f of files) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = fileUrl(s.id, f);
    a.target = "_blank";
    a.rel = "noopener";
    a.title = f.path;
    const thumb = document.createElement("span");
    thumb.className = "md-thumb";
    if (f.kind === "image" && !NO_THUMB.test(f.name)) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = a.href;
      img.onerror = () => thumb.replaceChildren(ICON[f.kind]);
      thumb.append(img);
    } else thumb.textContent = ICON[f.kind];
    const info = document.createElement("span");
    info.className = "md-finfo";
    const name = document.createElement("span");
    name.className = "md-fname";
    name.textContent = f.name;
    const meta = document.createElement("span");
    meta.className = "md-fmeta";
    const dir = f.rel.includes("/") ? f.rel.slice(0, f.rel.lastIndexOf("/")) : ".";
    meta.textContent = `${KIND[f.kind]} · ${size(f.size)} · ${when(f.mtime)} · ${dir}`;
    info.append(name, meta);
    a.append(thumb, info);
    li.append(a);
    list.append(li);
  }
  const counts = Object.entries(files.reduce<Record<string, number>>((m, f) => ({ ...m, [f.kind]: (m[f.kind] ?? 0) + 1 }), {}))
    .map(([k, n]) => `${KIND[k as HarvestKind]} ${n}`).join(" · ");
  const act = await modal<"clear" | "close">({
    title: `${s.name}의 수확물 ${files.length}개`, tone: "ok", icon: "🧺", wide: true,
    lead: `${counts}\n이번 세션이 만든 파일이에요. 누르면 새 탭에서 열려요.`,
    body: list,
    actions: [{ value: "clear", label: "상자 비우기", kind: "danger" }, { value: "close", label: "닫기", kind: "primary" }],
  });
  if (act === "clear" && (await ask("수확물 상자를 비울까요?", "목록만 비워요. 파일은 폴더에 그대로 남아요.", "비우기", { danger: true }))) await clear();
}
