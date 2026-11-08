// 세션 하나가 지나는 작업 단계와 진행률. 왼쪽 레일(rail.ts)의 진행바가 이걸 그대로 그립니다.
// DOM·pixi를 쓰지 않는 순수 모듈이라 progress.test.ts로 바로 테스트할 수 있어요.
import { LEVEL_RULES } from "../../shared/types.ts";
import type { SessionView } from "../../shared/types.ts";

export type PhaseKey = "ready" | "plan" | "work" | "answer" | "commit" | "push";

export interface Phase {
  key: PhaseKey;
  label: string;
  /** 지나온 단계 */
  done: boolean;
  /** 지금 이 단계 */
  active: boolean;
}

export interface Progress {
  phases: Phase[];
  /** 지금 단계 (0부터, phases.length = 다 끝남) */
  step: number;
  /** 0~1: 진행바 너비 */
  ratio: number;
  /** 지금 움직이는 중 (진행바가 흐름) */
  live: boolean;
  /** 사용자 확인을 기다림 (진행바 주의색) */
  blocked: boolean;
  /** 남은 할 일 개수 */
  todos: number;
  /** 진행바 아래 한 줄 */
  note: string;
}

/** 한 턴이 도는 순서: 출근 → 계획 → 작업 → 답변 → 커밋 → push */
export const PHASES: { key: PhaseKey; label: string }[] = [
  { key: "ready", label: "출근" },
  { key: "plan", label: "계획" },
  { key: "work", label: "작업" },
  { key: "answer", label: "답변" },
  { key: "commit", label: "커밋" },
  { key: "push", label: "push" },
];

/** 상태만 보고 정하는 단계 (턴이 끝난 뒤 단계는 남은 할 일로 다시 정해요) */
const STATE_STEP: Record<SessionView["state"], number> = {
  idle: 0, thinking: 1, working: 2, waiting: 2, done: 3, resting: 3, ended: 3,
};

export const STATE_LABEL: Record<SessionView["state"], string> = {
  idle: "대기", thinking: "계획·대화", working: "작업 중", waiting: "확인 필요",
  done: "답변 완료", resting: "휴식", ended: "종료",
};

const TURN_OVER = new Set<SessionView["state"]>(["done", "resting", "ended"]);

/**
 * 세션 하나의 진행 상태.
 * 지금 단계는 상태(state)에서 잡고, 턴이 끝난 뒤에는 남은 할 일(todos)과 안 올린 커밋(unpushed)이
 * 어디까지 왔는지를 말해 줍니다 (답변을 읽어야 함 → 커밋 → push → 정리 끝).
 */
export function progressOf(s: SessionView): Progress {
  const todo = new Set((s.todos ?? []).map((t) => t.key));
  const over = TURN_OVER.has(s.state);
  let step = STATE_STEP[s.state] ?? 0;
  if (over) {
    if (todo.has("reply")) step = 3;
    else if (todo.has("commit")) step = 4;
    else if (todo.has("push") || (s.unpushed ?? 0) > 0) step = 5;
    else step = PHASES.length;
  }
  const live = s.state === "thinking" || s.state === "working";
  const phases = PHASES.map((p, i) => ({ ...p, done: i < step, active: i === step }));
  const ratio = Math.min(1, (step + (live ? 0.5 : 0)) / PHASES.length);
  return { phases, step, ratio, live, blocked: s.state === "waiting", todos: todo.size, note: noteOf(s, step, live) };
}

function noteOf(s: SessionView, step: number, live: boolean): string {
  if (live) return s.tool ?? s.bubble ?? STATE_LABEL[s.state];
  if (s.state === "waiting") return s.bubble ?? "확인이 필요해요";
  if (step === 3) return "답변을 읽어 주세요";
  if (step === 4) return "커밋할 변경이 있어요";
  if (step === 5) return (s.unpushed ?? 0) > 0 ? `push 대기 · 커밋 ${s.unpushed}개` : "push 대기";
  if (step >= PHASES.length) return s.state === "ended" ? "종료" : "정리 끝";
  return s.bubble ?? STATE_LABEL[s.state];
}

/** 숙련도 진행률 (0~1). Lv3은 1. */
export function levelRatio(s: SessionView): number {
  const next = s.level === 1 ? LEVEL_RULES.lv2 : s.level === 2 ? LEVEL_RULES.lv3 : null;
  if (!next) return 1;
  return Math.min(1, Math.max(s.activeMs / next.activeMs, s.toolCalls / next.toolCalls));
}

/** "방금 · 3분 전 · 2시간 전": 진행바 옆에 쓰는 짧은 경과 표시 */
export function ago(ts: number, now = Date.now()): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return "방금";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}분 전`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour}시간 전`;
  return `${Math.round(hour / 24)}일 전`;
}

/** 진행바 정렬: 움직이는 세션 → 확인 필요 → 할 일 남음 → 최근 소식 순 */
export function rank(s: SessionView): number {
  if (s.state === "waiting") return 0;
  if (s.state === "working" || s.state === "thinking") return 1;
  if ((s.todos ?? []).length) return 2;
  if (s.state === "resting") return 4;
  if (s.state === "ended") return 5;
  return 3;
}
