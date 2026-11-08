// 어느 층을 보고 있는지 기억하고, 처음 열었을 때 어느 층부터 보여 줄지 고릅니다.
// (층 목록 자체는 오른쪽 커맨드 센터의 [층] 탭에서 보여 줍니다 - ccpanes.ts FloorPane)
import type { FloorView, SessionView } from "../../shared/types.ts";

const STORE_KEY = "aio.floor";

export function liveOn(sessions: SessionView[], floor: string): SessionView[] {
  return sessions.filter((s) => s.floor === floor && s.state !== "ended");
}

/** 마지막으로 보던 층을 기억합니다 */
export function remember(key: string | null): void {
  try {
    if (key) localStorage.setItem(STORE_KEY, key);
  } catch {
    // 시크릿 창: 기억만 안 됨
  }
}

/** 기억해 둔 층 (지금 아무도 없고 다른 층에 사람이 있으면 그 층), 없으면 가장 북적이는 층 */
export function initialFloor(floors: FloorView[], sessions: SessionView[]): FloorView | null {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORE_KEY);
  } catch {
    saved = null;
  }
  const live = (k: string) => liveOn(sessions, k).length;
  const found = floors.find((f) => f.key === saved);
  if (found && (live(found.key) || !floors.some((f) => live(f.key)))) return found;
  return [...floors].sort((a, b) => live(b.key) - live(a.key) || a.number - b.number)[0] ?? null;
}
