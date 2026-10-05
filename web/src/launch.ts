// "새 작업" dialog: starts a claude session on the current floor (project) from the web.
import type { FloorView } from "../../shared/types.ts";

export interface LaunchRequest {
  floor: string;
  prompt: string;
  mode: "auto" | "acceptEdits" | "bypassPermissions";
}

const MODES: { value: LaunchRequest["mode"]; label: string; note: string }[] = [
  { value: "auto", label: "자동 판단 (권장)", note: "안전한 작업은 바로 하고, 위험한 작업은 분류기가 막아요." },
  { value: "acceptEdits", label: "파일 수정만 허용", note: "파일 편집은 바로 하고, 그 밖의 명령은 거절돼요." },
  { value: "bypassPermissions", label: "모든 권한 (주의)", note: "확인 없이 모든 명령을 실행해요. 믿을 수 있는 작업에만 쓰세요." },
];

export class LaunchDialog {
  private el: HTMLDialogElement;
  private floor: FloorView | null = null;
  onSubmit?: (req: LaunchRequest) => Promise<void>;

  constructor(host: HTMLElement) {
    this.el = document.createElement("dialog");
    this.el.className = "launch";
    this.el.innerHTML = `
      <form method="dialog">
        <h2>🌱 새 작업 시작</h2>
        <p class="where"></p>
        <label>무엇을 할까요?
          <textarea name="prompt" rows="5" required placeholder="예: 로그인 API의 토큰 만료 버그를 고쳐줘"></textarea>
        </label>
        <fieldset><legend>권한</legend>${MODES.map((m, i) => `
          <label class="mode"><input type="radio" name="mode" value="${m.value}" ${i === 0 ? "checked" : ""}>
            <b>${m.label}</b><small>${m.note}</small></label>`).join("")}
        </fieldset>
        <label class="confirm" hidden><input type="checkbox" name="confirm"> 모든 권한으로 실행하는 위험을 이해했어요</label>
        <p class="hint">git 저장소라면 세션 전용 브랜치(office/…)와 작업 폴더를 만들어 그 안에서 일해요. 턴이 끝날 때마다 커밋하고, 10분 쉬면 push해요.</p>
        <p class="err" hidden></p>
        <div class="actions">
          <button value="cancel" formnovalidate>취소</button>
          <button value="go" class="primary">시작</button>
        </div>
      </form>`;
    host.appendChild(this.el);
    const form = this.el.querySelector("form")!;
    const confirm = this.el.querySelector<HTMLElement>(".confirm")!;
    form.addEventListener("change", () => {
      confirm.hidden = (new FormData(form).get("mode") as string) !== "bypassPermissions";
    });
    form.addEventListener("submit", async (e) => {
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (submitter?.value !== "go") return;
      e.preventDefault();
      const data = new FormData(form);
      const mode = data.get("mode") as LaunchRequest["mode"];
      const err = this.el.querySelector<HTMLElement>(".err")!;
      if (mode === "bypassPermissions" && !data.get("confirm")) {
        err.textContent = "모든 권한 모드는 확인 체크가 필요해요.";
        err.hidden = false;
        return;
      }
      if (!this.floor || !this.onSubmit) return;
      submitter.disabled = true;
      err.hidden = true;
      try {
        await this.onSubmit({ floor: this.floor.key, prompt: String(data.get("prompt") ?? ""), mode });
        form.reset();
        confirm.hidden = true;
        this.el.close();
      } catch (ex) {
        err.textContent = `시작하지 못했어요: ${ex instanceof Error ? ex.message : ex}`;
        err.hidden = false;
      } finally {
        submitter.disabled = false;
      }
    });
  }

  open(floor: FloorView) {
    this.floor = floor;
    this.el.querySelector(".where")!.textContent = `${floor.number}F · ${floor.name} — ${floor.cwd}`;
    this.el.querySelector<HTMLElement>(".err")!.hidden = true;
    this.el.showModal();
    this.el.querySelector("textarea")!.focus();
  }
}
