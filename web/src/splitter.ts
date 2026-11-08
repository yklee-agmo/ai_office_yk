// 패널 사이의 분할선: 끌어서 너비를 바꾸고, 두 번 누르면 기본값으로. 바꾼 너비는 브라우저가 기억합니다.
const KEY = "aio.widths";
/** 너무 좁거나 넓어지지 않게 */
const LIMIT = { rail: { min: 150, max: 520, def: 268 }, term: { min: 260, max: 1100, def: 400 } };

type Side = "rail" | "term";

function clamp(side: Side, px: number): number {
  const l = LIMIT[side];
  // 가운데 칸이 사라지지 않도록 화면 폭에 맞춰 한 번 더 조입니다
  const room = Math.max(240, window.innerWidth - 360);
  return Math.round(Math.min(Math.min(l.max, room), Math.max(l.min, px)));
}

function load(): Partial<Record<Side, number>> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<Side, number>>;
  } catch {
    return {};
  }
}

function save(widths: Partial<Record<Side, number>>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(widths));
  } catch {
    // 시크릿 창: 기억만 안 됨
  }
}

/** 접기·넓게 같은 상태 규칙과 다투지 않게, 사용자가 끈 너비는 따로 둡니다 (index.html의 --rail-w 정의 참고) */
function apply(side: Side, px: number | null): void {
  const name = side === "rail" ? "--rail-user" : "--term-user";
  if (px === null) document.documentElement.style.removeProperty(name);
  else document.documentElement.style.setProperty(name, `${px}px`);
}

/**
 * 분할선 두 개(왼쪽 레일 | 가운데, 가운데 | 터미널)를 살립니다.
 * onResize: 너비가 바뀌면 알려 줍니다 (가운데 캔버스를 다시 맞추려고).
 */
export function mountSplitters(onResize: () => void): void {
  const widths = load();
  for (const side of ["rail", "term"] as Side[]) {
    if (widths[side]) apply(side, clamp(side, widths[side]!));
  }
  for (const side of ["rail", "term"] as Side[]) {
    const el = document.getElementById(`split-${side}`);
    if (!el) continue;
    el.title = "끌어서 너비 조절 · 두 번 누르면 기본값";
    el.addEventListener("pointerdown", (e) => {
      const ev = e as PointerEvent;
      ev.preventDefault();
      const start = ev.clientX;
      const panel = document.getElementById(side)!;
      const from = panel.getBoundingClientRect().width;
      // 직접 끌면 "넓게" 상태는 풉니다 (끈 너비가 기준이 되게)
      if (side === "term") document.body.classList.remove("term-wide");
      el.setPointerCapture(ev.pointerId);
      el.classList.add("on");
      document.body.classList.add("resizing");
      const move = (m: PointerEvent) => {
        // 왼쪽 레일은 오른쪽으로 끌면 넓어지고, 터미널은 그 반대
        const next = clamp(side, from + (side === "rail" ? m.clientX - start : start - m.clientX));
        apply(side, next);
        widths[side] = next;
        onResize();
      };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.classList.remove("on");
        document.body.classList.remove("resizing");
        save(widths);
        onResize();
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    });
    el.addEventListener("dblclick", () => {
      apply(side, null);
      delete widths[side];
      save(widths);
      onResize();
    });
  }
}
