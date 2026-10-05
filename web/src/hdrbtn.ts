// Top bar layout: button labels are icon + text in separate spans, so a narrow window can drop the
// text (header.compact, index.html) instead of wrapping it; fitHeader picks the mode from the real width.

function span(cls: string, text: string): HTMLSpanElement {
  const e = document.createElement("span");
  e.className = cls;
  e.textContent = text;
  return e;
}

/**
 * Header button label. `extra` (a status mark such as "🟢 2" or "⚠") stays visible in compact mode;
 * `keep` keeps the text too (busy messages like "저장 중…" must not disappear).
 */
export function setBtnLabel(btn: HTMLElement, icon: string, label: string, extra = "", keep = false): void {
  const parts: Node[] = [span("hb-ic", icon), span("hb-lbl", label)];
  if (extra) parts.push(span("hb-extra", extra));
  btn.replaceChildren(...parts);
  btn.classList.toggle("hb-keep", keep);
  btn.setAttribute("aria-label", extra ? `${label} ${extra}` : label);
  if (!btn.title || btn.dataset.autoTitle) {
    btn.title = label;
    btn.dataset.autoTitle = "1";
  }
}

/** Full labels when they fit, else icon-only (header.compact); still too wide → the row scrolls sideways. */
export function fitHeader(header: HTMLElement): void {
  header.classList.remove("compact");
  if (header.scrollWidth > header.clientWidth + 1) header.classList.add("compact");
  edges(header);
}

/** fade the side(s) that have more buttons hidden: .more-left / .more-right */
function edges(header: HTMLElement): void {
  const max = header.scrollWidth - header.clientWidth;
  header.classList.toggle("more-left", max > 1 && header.scrollLeft > 1);
  header.classList.toggle("more-right", max > 1 && header.scrollLeft < max - 1);
}

/** once: keep the fades in sync while scrolling, and let a mouse wheel scroll the row sideways */
export function initHeader(header: HTMLElement): void {
  header.addEventListener("scroll", () => edges(header), { passive: true });
  header.addEventListener("wheel", (e) => {
    if (header.scrollWidth <= header.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    header.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  window.addEventListener("resize", () => fitHeader(header));
  fitHeader(header);
}
