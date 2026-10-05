// "💾 모두 저장" in the top bar: commit and push every farmer's work at once. Shows what would happen first
// (one row per folder), then the result, both in the middle of the screen.
import type { SaveAllResult, SaveAllRow } from "../../shared/types.ts";
import { modal, notice } from "./modal.ts";
import type { ModalRow } from "./modal.ts";
import { setBtnLabel } from "./hdrbtn.ts";

export interface SaveAllApi {
  preview(): Promise<SaveAllResult>;
  run(): Promise<SaveAllResult>;
}

const who = (r: SaveAllRow) => `${r.project} · ${r.names.join("·")}`;

function planRow(r: SaveAllRow): ModalRow {
  if (r.skipped) return { icon: "➖", label: who(r), text: [r.skipped, ...r.issues].join("\n"), muted: true };
  const what = [r.files ? `파일 ${r.files}개 커밋` : "", r.unpushed ? `커밋 ${r.unpushed}개 push` : ""].filter(Boolean).join(" → ");
  return { icon: "📦", label: who(r), text: [what, ...r.issues.map((i) => `⚠ ${i}`)].join("\n") };
}

export function doneRow(r: SaveAllRow): ModalRow {
  if (r.skipped) return { icon: "➖", label: who(r), text: r.skipped, muted: true };
  const bad = r.issues.length > 0 && !r.sha && !r.pushed;
  const what = [r.sha ? `커밋 ${r.sha}` : "", r.pushed ? "push 완료" : "", r.unpushed ? `미push ${r.unpushed}개 남음` : ""].filter(Boolean);
  return { icon: bad ? "❌" : r.issues.length ? "⚠️" : "✅", label: who(r), text: [what.join(" · ") || "변경 없음", ...r.issues].join("\n") };
}

export class SaveAllButton {
  private btn = document.createElement("button");
  private api: SaveAllApi;

  constructor(host: HTMLElement, api: SaveAllApi) {
    this.api = api;
    host.classList.add("srch-slot");
    this.btn.type = "button";
    this.btn.className = "srch-btn";
    this.btn.title = "모든 캐릭터의 바뀐 파일을 커밋하고 push해요";
    this.busy(null);
    this.btn.addEventListener("click", () => void this.click());
    host.append(this.btn);
  }

  private busy(text: string | null) {
    this.btn.disabled = text !== null;
    setBtnLabel(this.btn, "💾", text ?? "모두 저장", "", text !== null);
  }

  private async click() {
    this.busy("확인 중…");
    let plan: SaveAllResult;
    try {
      plan = await this.api.preview();
    } catch (e) {
      this.busy(null);
      return void notice("모두 저장 확인 실패", "bad", (e as Error).message);
    }
    this.busy(null);
    const todo = plan.rows.filter((r) => !r.skipped);
    if (!todo.length) {
      const busy = plan.rows.filter((r) => /작업 중/.test(r.skipped ?? "")).length;
      if (busy) {
        return void notice("지금은 저장할 수 없어요", "warn", "작업 중인 세션의 폴더는 건너뛰어요. 턴이 끝난 뒤에 다시 눌러 주세요.", plan.rows.map(planRow));
      }
      return void notice("저장할 게 없어요", "ok", plan.rows.length ? "모든 폴더가 커밋·push된 상태예요." : "오피스에 세션이 없어요.",
        plan.rows.map(planRow));
    }
    const go = await modal<"go">({
      title: `${todo.length}개 폴더를 커밋·push할까요?`, tone: plan.rows.some((r) => r.issues.length) ? "warn" : "info",
      lead: "바뀐 파일을 모두 커밋하고 원격에 push해요. 비밀정보가 보이는 폴더는 커밋하지 않고, 작업 중인 세션은 건너뛰어요.",
      rows: plan.rows.map(planRow),
      actions: [{ value: "go", label: "모두 커밋·push", kind: "primary" }],
    });
    if (go !== "go") return;
    this.busy("저장 중…");
    try {
      const r = await this.api.run();
      const issues = r.rows.filter((x) => x.issues.length).length;
      void notice(issues ? `저장했지만 확인할 게 ${issues}개 있어요` : "모두 저장했어요", issues ? "warn" : "ok", undefined, r.rows.map(doneRow));
    } catch (e) {
      void notice("모두 저장 실패", "bad", (e as Error).message);
    } finally {
      this.busy(null);
    }
  }
}
