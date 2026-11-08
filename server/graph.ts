// 그래프 탭이 쓰는 집계: hook 이벤트를 "상태 구간"으로 묶고, 시간대별 숫자를 셉니다.
// 오피스 화면은 "지금"을 보여 주므로, 여기서는 오피스가 못 보여 주는 "지나간 시간"을 맡습니다.
// 계산은 서버에서 끝내고 (원본 이벤트는 보내지 않고) 구간 몇십 개만 내려보냅니다.
import type { GraphLane, GraphSpan, GraphView, SessionState, SessionView } from "../shared/types.ts";

export interface RawEvent {
  id: string;
  event: string;
  tool: string | null;
  ts: number;
}

/** hook 이벤트 하나가 뜻하는 상태 (sessions.ts의 규칙과 같습니다) */
function stateOf(e: RawEvent): SessionState | null {
  switch (e.event) {
    case "SessionStart": return "idle";
    case "UserPromptSubmit": return "thinking";
    case "PreToolUse": case "PostToolUse": return "working";
    // "그냥 입력을 기다리는 중"은 막힌 게 아니라 쉬는 것입니다 (알림 종류는 2026-11부터 기록됩니다)
    case "Notification": return e.tool === "idle_prompt" ? "done" : "waiting";
    case "Stop": return "done";
    case "StopFailure": return "resting";
    case "SessionEnd": return "ended";
    default: return null;
  }
}

/** 이만큼 아무 소식이 없으면 쉬는 것으로 봅니다 (오피스의 '대기 전환'과 같은 기준) */
export const QUIET_MS = 10 * 60_000;
/**
 * 확인 대기는 여기까지만 셉니다.
 * hook은 "권한을 기다림"과 "그냥 입력을 기다림"을 구분해 주지 않아서, 창을 닫고 자리를 뜬 뒤의 알림까지
 * 대기로 세면 며칠씩 막혀 있던 것처럼 보입니다. 상한을 두고 그 뒤는 '쉼'으로 봅니다.
 */
export const WAIT_CAP_MS = 30 * 60_000;
/** 너무 잘게 쪼개진 구간은 합쳐서 보여 줍니다 */
const MIN_SPAN_MS = 20_000;
/**
 * 일한 시간으로 세는 상태. '확인 필요(waiting)'는 사람을 기다리느라 멈춘 것이므로 따로 셉니다
 * — 일한 시간에 넣으면 자리를 비운 시간까지 일한 것처럼 보입니다.
 */
const ACTIVE = new Set<SessionState>(["thinking", "working"]);

function squash(spans: GraphSpan[]): GraphSpan[] {
  const out: GraphSpan[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && last.state === s.state) {
      last.to = s.to;
      continue;
    }
    // 아주 짧은 구간은 앞 구간에 붙입니다 (띠가 머리카락처럼 쪼개지지 않게)
    if (last && s.to - s.from < MIN_SPAN_MS && out.length) {
      last.to = s.to;
      continue;
    }
    out.push({ ...s });
  }
  return out;
}

/**
 * 이벤트를 세션별 상태 구간으로. 이벤트가 뜸해지면 '쉼'으로 끊고, 기간 밖은 잘라냅니다.
 */
export function lanesOf(events: RawEvent[], sessions: SessionView[], from: number, to: number): GraphLane[] {
  const byId = new Map<string, RawEvent[]>();
  for (const e of events) {
    if (!byId.has(e.id)) byId.set(e.id, []);
    byId.get(e.id)!.push(e);
  }
  const lanes: GraphLane[] = [];
  for (const [id, list] of byId) {
    const s = sessions.find((x) => x.id === id);
    const spans: GraphSpan[] = [];
    let state: SessionState = "idle";
    let since = Math.max(list[0].ts, from);
    let toolCalls = 0;
    for (const e of list) {
      if (e.event === "PreToolUse") toolCalls += 1;
      const next = stateOf(e);
      if (!next) continue;
      const gap = e.ts - since;
      const cap = state === "waiting" ? WAIT_CAP_MS : QUIET_MS;
      if (gap > cap && (ACTIVE.has(state) || state === "waiting")) {
        // 소식이 끊긴 동안은 일한 것으로도, 막힌 것으로도 치지 않습니다
        spans.push({ state, from: since, to: since + cap });
        spans.push({ state: "resting", from: since + cap, to: e.ts });
      } else if (e.ts > since) {
        spans.push({ state, from: since, to: e.ts });
      }
      state = next;
      since = e.ts;
    }
    // 마지막 구간: 지금도 그 상태면 끝까지, 아니면 조용해진 시점까지
    const live = s && s.state !== "ended" && to - since < QUIET_MS;
    const tail = ACTIVE.has(state) ? QUIET_MS : state === "waiting" ? WAIT_CAP_MS : to - since;
    const end = live ? to : Math.min(to, since + tail);
    if (end > since) spans.push({ state, from: since, to: end });

    const merged = squash(spans).filter((x) => x.to > from && x.from < to)
      .map((x) => ({ ...x, from: Math.max(x.from, from), to: Math.min(x.to, to) }));
    const sum = (f: (s: GraphSpan) => boolean) =>
      merged.filter(f).reduce((n, x) => n + (x.to - x.from), 0);
    const activeMs = sum((x) => ACTIVE.has(x.state));
    const blockedMs = sum((x) => x.state === "waiting");
    lanes.push({
      id,
      name: s?.name ?? id.slice(0, 6),
      color: s?.color ?? 0x8a8580,
      account: s?.account ?? null,
      floor: s?.floor ?? "",
      project: s?.project ?? "",
      spans: merged,
      activeMs,
      blockedMs,
      toolCalls,
    });
  }
  // 오래 일한 순
  return lanes.sort((a, b) => b.activeMs - a.activeMs);
}

/** 시간대별 막대 (도구 호출 수, 일한 시간) */
export function bucketsOf(lanes: GraphLane[], events: RawEvent[], from: number, to: number, bucketMs: number) {
  const n = Math.max(1, Math.ceil((to - from) / bucketMs));
  const tools = new Array<number>(n).fill(0);
  const active = new Array<number>(n).fill(0);
  for (const e of events) {
    if (e.event !== "PreToolUse") continue;
    const i = Math.floor((e.ts - from) / bucketMs);
    if (i >= 0 && i < n) tools[i] += 1;
  }
  for (const lane of lanes) {
    for (const span of lane.spans) {
      if (!ACTIVE.has(span.state)) continue;
      // 구간을 칸에 나눠 담습니다
      let cur = span.from;
      while (cur < span.to) {
        const i = Math.floor((cur - from) / bucketMs);
        const edge = from + (i + 1) * bucketMs;
        const end = Math.min(span.to, edge);
        if (i >= 0 && i < n) active[i] += end - cur;
        cur = end;
      }
    }
  }
  return Array.from({ length: n }, (_, i) => ({ at: from + i * bucketMs, tools: tools[i], activeMs: active[i] }));
}

/** 오래 멈춰 있던 곳 (자리를 비운 사이 확인을 기다린 구간) */
export function stuckOf(lanes: GraphLane[], minMs = 5 * 60_000): GraphView["stuck"] {
  const out: GraphView["stuck"] = [];
  for (const lane of lanes) {
    for (const span of lane.spans) {
      if (span.state !== "waiting" || span.to - span.from < minMs) continue;
      out.push({ id: lane.id, name: lane.name, from: span.from, to: span.to });
    }
  }
  return out.sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, 8);
}
