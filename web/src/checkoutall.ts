// "🏠 전체 퇴근 준비" in the top bar: every farmer's commit / push / Notion checklist in one pop-up, then
// (on request) Notion lines are approved in their markdown preview, everything is committed and pushed,
// and whoever is all set clocks out.
import type { CheckoutItem, CheckoutResult, SaveAllResult } from "../../shared/types.ts";
import { modal, notice } from "./modal.ts";
import type { ModalRow } from "./modal.ts";
import { approveNotion } from "./notionapprove.ts";
import type { NotionApproveApi } from "./notionapprove.ts";
import { doneRow } from "./saveall.ts";
import { setBtnLabel } from "./hdrbtn.ts";

export interface SessionCheck { id: string; name: string; project: string; title: string | null; managed: boolean; items: CheckoutItem[] }
export interface CheckoutAllApi {
  checkAll(): Promise<{ sessions: SessionCheck[] }>;
  saveAll(): Promise<SaveAllResult>;
  clockOut(id: string): Promise<CheckoutResult>;
  notion: NotionApproveApi;
}

const LABEL: Record<CheckoutItem["key"], string> = { commit: "커밋", push: "push", notion: "노션" };
const open = (i: CheckoutItem) => !i.ok && !i.na;
const mark = (i: CheckoutItem) => (i.na ? "➖" : i.ok ? "✅" : "❌");

function sessionRow(s: SessionCheck): ModalRow {
  const bad = s.items.filter(open);
  const head = s.items.map((i) => `${LABEL[i.key]} ${mark(i)}`).join("  ·  ");
  return {
    icon: bad.length ? "⚠️" : "✅",
    label: s.name,
    text: [`${s.title ?? s.project}`, head, ...bad.map((i) => `${LABEL[i.key]}: ${i.detail}`)].join("\n"),
    muted: !bad.length,
  };
}

export class CheckoutAllButton {
  private btn = document.createElement("button");
  private api: CheckoutAllApi;

  constructor(host: HTMLElement, api: CheckoutAllApi) {
    this.api = api;
    host.classList.add("srch-slot");
    this.btn.type = "button";
    this.btn.className = "srch-btn";
    this.btn.title = "모든 세션의 커밋·push·노션 기록을 확인하고 정리해요";
    this.btn.addEventListener("click", () => void this.click());
    host.append(this.btn);
    this.busy(null);
  }

  private busy(text: string | null) {
    this.btn.disabled = text !== null;
    setBtnLabel(this.btn, "🏠", text ?? "전체 퇴근 준비", "", text !== null);
  }

  private async click() {
    this.busy("확인 중…");
    let list: SessionCheck[];
    try {
      list = (await this.api.checkAll()).sessions;
    } catch (e) {
      this.busy(null);
      return void notice("전체 퇴근 준비 확인 실패", "bad", (e as Error).message);
    }
    this.busy(null);
    if (!list.length) return void notice("오피스에 세션이 없어요", "info");

    const bad = list.filter((s) => s.items.some(open));
    const count = (k: CheckoutItem["key"]) => list.filter((s) => s.items.some((i) => i.key === k && open(i))).length;
    const summary = (["commit", "push", "notion"] as const).map((k) => `${LABEL[k]} ${count(k)}`).join(" · ");
    const act = await modal<"tidy" | "leave">({
      title: bad.length ? `세션 ${list.length}개 중 ${bad.length}개에 확인할 게 있어요` : `세션 ${list.length}개 모두 정리돼 있어요`,
      tone: bad.length ? "warn" : "ok", wide: true,
      lead: bad.length
        ? `남은 일: ${summary}\n[정리하기]: 노션 한 줄 요약을 미리보기로 확인받아 올리고, 바뀐 파일을 모두 커밋·push해요. 작업 중인 세션은 건너뛰어요.`
        : "커밋·push·노션 기록이 모두 끝났어요.",
      rows: [...list].sort((a, b) => Number(!a.items.some(open)) - Number(!b.items.some(open))).map(sessionRow),
      actions: bad.length
        ? [{ value: "tidy", label: "정리하기" }, { value: "leave", label: "정리하고 모두 퇴근", kind: "primary" }]
        : [{ value: "leave", label: "모두 퇴근", kind: "primary" }],
    });
    if (!act) return;
    await this.tidy(list, act === "leave");
  }

  private async tidy(list: SessionCheck[], leave: boolean) {
    const rows: ModalRow[] = [];
    let problems = 0;
    // 1. Notion: only what the user approves in the markdown preview
    const forNotion = list.filter((s) => s.items.some((i) => i.key === "notion" && open(i))).map((s) => s.id);
    if (forNotion.length) {
      const r = await approveNotion(this.api.notion, { sessions: forNotion }, "전체");
      rows.push({ icon: r === "sent" ? "📒" : "➖", label: "노션", text: r === "sent" ? "일일정리에 올렸어요" : r === "none" ? "올릴 기록이 없어요" : "올리지 않았어요", muted: r !== "sent" });
      if (r === "skipped") problems++;
    }
    // 2. commit + push of every folder
    if (list.some((s) => s.items.some((i) => (i.key === "commit" || i.key === "push") && open(i)))) {
      this.busy("커밋·push 중…");
      try {
        const r = await this.api.saveAll();
        for (const x of r.rows) {
          rows.push(doneRow(x));
          if (x.issues.length) problems++;
        }
      } catch (e) {
        rows.push({ icon: "❌", label: "커밋·push", text: (e as Error).message });
        problems++;
      }
    }
    // 3. clock out whoever passes the checklist now
    if (leave) {
      this.busy("퇴근하는 중…");
      for (const s of list) {
        try {
          const r = await this.api.clockOut(s.id);
          const left = r.items.filter(open);
          if (r.clockedOut) rows.push({ icon: "🏠", label: s.name, text: r.note ? `퇴근했어요\n${r.note}` : "퇴근했어요" });
          else {
            problems++;
            rows.push({ icon: "⏸", label: s.name, text: ["아직 퇴근하지 못했어요", ...left.map((i) => `${LABEL[i.key]}: ${i.detail}`)].join("\n") });
          }
        } catch (e) {
          problems++;
          rows.push({ icon: "❌", label: s.name, text: `퇴근 실패: ${(e as Error).message}` });
        }
      }
    }
    this.busy(null);
    await notice(problems ? `정리했지만 확인할 게 ${problems}개 남았어요` : leave ? "모두 정리하고 퇴근했어요" : "모두 정리했어요",
      problems ? "warn" : "ok", undefined, rows.length ? rows : [{ icon: "✅", text: "할 일이 없었어요" }]);
  }
}
