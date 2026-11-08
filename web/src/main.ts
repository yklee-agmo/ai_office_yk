import { Application } from "pixi.js";
import type { AccountView, FloorView, SearchHit, ServerMessage, SessionView, TerminalView } from "../../shared/types.ts";
import { AccountsPanel, accountName, accountOptions } from "./accounts.ts";
import { fitHeader, initHeader } from "./hdrbtn.ts";
import { loadArt } from "./assets.ts";
import { initialFloor, remember } from "./floorpick.ts";
import { LaunchDialog } from "./launch.ts";
import { NotionCard } from "./notion.ts";
import { NotifyCard } from "./notify.ts";
import { Minimap } from "./minimap.ts";
import { SaveAllButton } from "./saveall.ts";
import { CheckoutAllButton } from "./checkoutall.ts";
import { showHarvest } from "./harvestlist.ts";
import { approveNotion } from "./notionapprove.ts";
import type { NotionApproveApi } from "./notionapprove.ts";
import { rank } from "./progress.ts";
import type { CcApi } from "./ccpanes.ts";
import { FileViewer } from "./fileview.ts";
import { mountSplitters } from "./splitter.ts";
import { Rail } from "./rail.ts";
import { SearchBox } from "./search.ts";
import { Terminal } from "./terminal.ts";
import { TodoLayer } from "./todos.ts";
import { ViewBar } from "./viewbar.ts";
import { Office } from "./office.ts";
import { DetailPanel } from "./panel.ts";
import type { PanelApi } from "./panel.ts";

const $ = (id: string) => document.getElementById(id)!;

/** API client: reads are plain fetches, writes carry the per-start token (see server/security.ts). */
export class Api {
  private token: string | null = null;
  async ensureToken() {
    if (!this.token) this.token = ((await (await fetch("/api/token")).json()) as { token: string }).token;
    return this.token;
  }
  async get<T>(url: string): Promise<T> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return (await r.json()) as T;
  }
  /** 파일 올리기: 본문이 파일 그대로, 이름은 헤더로 (server/uploads.ts) */
  async upload(file: File): Promise<{ path: string }> {
    const r = await fetch("/api/upload", {
      method: "POST",
      headers: {
        "content-type": file.type || "application/octet-stream",
        "x-office-filename": encodeURIComponent(file.name),
        "x-office-token": await this.ensureToken(),
      },
      body: file,
    });
    const data = (await r.json().catch(() => ({}))) as { path?: string; error?: string };
    if (!r.ok || !data.path) throw new Error(data.error ?? `${r.status}`);
    return { path: data.path };
  }

  async post<T>(url: string, body: unknown = {}): Promise<T> {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-office-token": await this.ensureToken() },
      body: JSON.stringify(body),
    });
    const data = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(data.error ?? `${r.status}`);
    return data;
  }
}

async function main() {
  // 3단: 왼쪽 진행바(#rail) | 가운데 오피스(#stage) | 오른쪽 터미널(#term)
  const stage = $("stage");
  const app = new Application();
  await app.init({ resizeTo: stage, background: "#f7f3ea", antialias: true, autoDensity: true,
    resolution: window.devicePixelRatio || 1 });
  $("app").appendChild(app.canvas);

  const api = new Api();
  const art = await loadArt();
  const office = new Office(app, art, $("tip"));
  app.stage.addChild(office.world);
  office.enableCamera();
  new ViewBar(stage, office);

  const sid = (id: string) => encodeURIComponent(id);
  const notionApi: NotionApproveApi = {
    preview: (pick) => api.post("/api/notion/preview", pick),
    send: (ids, edits) => api.post("/api/notion/send", { ids, edits }),
  };
  const panelApi: PanelApi = {
    fetchTurns: (id) => api.get(`/api/sessions/${sid(id)}/turns`),
    sendMessage: async (id, text) => void (await api.post(`/api/sessions/${sid(id)}/message`, { text })),
    stop: async (id) => void (await api.post(`/api/sessions/${sid(id)}/stop`)),
    push: async (id) => void (await api.post(`/api/sessions/${sid(id)}/push`)),
    git: async (id, act) => void (await api.post(`/api/sessions/${sid(id)}/${act}`)),
    refreshPr: async (id) => void (await fetch(`/api/sessions/${sid(id)}/pr`)),
    switchAccount: async (id, account) => void (await api.post(`/api/sessions/${sid(id)}/switch`, { account })),
    accountOptions: (current) => accountOptions(accountList, current),
    accountLabel: (name) => { const a = accountList.find((x) => x.name === name); return a ? accountName(a) : name; },
    commitCard: {
      changes: (id) => api.get(`/api/sessions/${sid(id)}/changes`),
      commit: (id, files, message) => api.post(`/api/sessions/${sid(id)}/commit`, { files, message }),
      push: (id) => api.post(`/api/sessions/${sid(id)}/gitpush`),
    },
    notion: notionApi,
    checkout: (id, body) => (body ? api.post(`/api/sessions/${sid(id)}/checkout`, body) : api.get(`/api/sessions/${sid(id)}/checkout`)),
  };
  let accountList: AccountView[] = [];
  const accountsPanel = new AccountsPanel($("accounts"), {
    setMode: async (mode) => void (await api.post("/api/accounts/mode", { mode })),
    setLabel: async (name, label) => void (await api.post("/api/accounts/label", { name, label })),
  });
  const panel = new DetailPanel(stage, panelApi);
  /** 오른쪽 터미널이 보여 주는 세션 */
  let selectedId: string | null = null;
  office.onSelect = (s) => {
    select(s);
    panel.show(s);
  };
  office.onHarvest = (s) => void showHarvest(s, () => api.post(`/api/sessions/${sid(s.id)}/harvest/clear`));
  const todos = new TodoLayer(stage, {
    run: (id, key) => api.post(`/api/sessions/${sid(id)}/todo`, { key }),
    open: (s) => panel.show(s),
    notion: (s) => approveNotion(notionApi, { sessions: [s.id] }, s.name),
  });
  app.ticker.add(() => todos.place(office.todoAnchors()));

  new SearchBox($("search"), () => office.currentFloor);
  const notionCard = new NotionCard($("notion"), api, () => office.currentFloor, (ids) => approveNotion(notionApi, { ids }));
  const notifyCard = new NotifyCard($("notify"), api);
  new SaveAllButton($("saveall"), { preview: () => api.get("/api/git/save-all"), run: () => api.post("/api/git/save-all") });
  new CheckoutAllButton($("checkoutall"), {
    checkAll: () => api.get("/api/checkout-all"),
    saveAll: () => api.post("/api/git/save-all"),
    clockOut: (id) => api.post(`/api/sessions/${sid(id)}/checkout`, {}),
    notion: notionApi,
  });
  const rail = new Rail($("rail"), {
    select: (s) => select(s),
    detail: (s) => {
      select(s);
      panel.show(s);
    },
  });
  let terminals: TerminalView[] = [];
  /** 파일 열어 보기 팝업 (쓸 때 만듭니다) */
  let viewer: FileViewer | null = null;
  // 커맨드 센터 탭들이 쓰는 것 (ccpanes.ts / treepane.ts / fileview.ts)
  const cc: CcApi = {
    runTodo: (id, key) => api.post(`/api/sessions/${sid(id)}/todo`, { key }),
    notionTodo: (s) => approveNotion(notionApi, { sessions: [s.id] }, s.name),
    checkout: (id, body) => (body
      ? api.post(`/api/sessions/${sid(id)}/checkout`, body)
      : api.get(`/api/sessions/${sid(id)}/checkout`)),
    search: async (q, floor) => {
      const params = new URLSearchParams({ q, limit: "20" });
      if (floor) params.set("floor", floor);
      const r = await api.get<{ results: SearchHit[] }>(`/api/search?${params}`);
      return r.results ?? [];
    },
    setAccountMode: async (mode) => void (await api.post("/api/accounts/mode", { mode })),
    openTerminalAs: async (account) => {
      const t = await api.post<TerminalView>("/api/terminals", { floor: office.currentFloor, account });
      term.openedFromPane(t);
    },
    renameAccount: async (name, label) => void (await api.post("/api/accounts/label", { name, label })),
    /**
     * 세션을 다른 계정으로 옮깁니다. 세션 종류마다 길이 다릅니다.
     *  - 웹에서 연 터미널: 그 터미널을 닫고 같은 세션을 새 계정으로 다시 엽니다 (대화 그대로)
     *  - 내 터미널 세션: 새 계정 터미널에서 이어받습니다 (돌고 있으면 대화를 복제)
     *  - 웹 -p 세션: 서버가 남은 턴을 새 계정으로 이어서 돌립니다
     */
    assignAccount: async (s, account) => {
      const mine = terminals.find((t) => t.id === s.id && t.exitCode === null);
      if (mine) {
        await api.post(`/api/terminals/${sid(mine.id)}/kill`);
        const t = await api.post<TerminalView>("/api/terminals", { resume: s.id, account, fork: false });
        term.openedFromPane(t);
        return `${s.name} 세션을 ${accountName(accountList.find((a) => a.name === account) ?? { name: account, label: null } as AccountView)} 계정으로 다시 열었어요. 대화는 그대로예요.`;
      }
      if (s.managed) {
        await api.post(`/api/sessions/${sid(s.id)}/switch`, { account });
        return "다음 턴부터 그 계정으로 이어서 돌립니다.";
      }
      const t = await api.post<TerminalView>("/api/terminals", { resume: s.id, account });
      term.openedFromPane(t);
      return t.forkedFrom
        ? "원본이 내 터미널에서 돌고 있어서, 대화를 복제해 새 세션으로 열었어요. 원본은 그대로 돕니다."
        : "그 계정의 터미널에서 이 대화를 이어서 열었어요.";
    },
    pickFloor: (f) => goFloor(f),
    newTask: (f) => launch.open(f),
    tasks: (floor) => api.get(`/api/floors/${sid(floor)}/tasks`),
    saveTasks: (floor, doc) => api.post(`/api/floors/${sid(floor)}/tasks`, doc),
    commands: (floor) => api.get(`/api/floors/${sid(floor)}/commands`),
    saveCommand: (floor, cmd) => api.post(`/api/floors/${sid(floor)}/commands`, cmd),
    removeCommand: (floor, name, kind) => api.post(`/api/floors/${sid(floor)}/commands`, { name, kind, remove: true }),
    // 반환형을 적어 둬야 term 정의와 서로 참조하지 않습니다
    toTerminal: (text: string, run: boolean): void => {
      term.sendToTerminal(text, run);
    },
    tree: (floor, rel) => api.get(`/api/floors/${sid(floor)}/tree?path=${encodeURIComponent(rel)}`),
    graph: (range, floor) => api.get(`/api/graph?range=${range}${floor ? `&floor=${sid(floor)}` : ""}`),
    depgraph: (floor) => api.get(`/api/floors/${sid(floor)}/depgraph`),
    // 그래프의 띠를 누르면 그 세션을 고르고 기록을 폅니다
    pickSession: (id: string): void => {
      const s = sessions().find((x) => x.id === id);
      if (s) select(s);
      term.openTab("log");
    },
    file: (floor, rel) => api.get(`/api/floors/${sid(floor)}/file?path=${encodeURIComponent(rel)}`),
    fileUrl: (floor, rel) => `/api/floors/${sid(floor)}/file?path=${encodeURIComponent(rel)}&raw=1`,
    saveFile: (floor, rel, text, mtime) => api.post(`/api/floors/${sid(floor)}/file`, { path: rel, text, mtime }),
    // 파일 열어 보기 팝업 (처음 열 때 만듭니다)
    openFile: (floor: string, rel: string): void => {
      viewer ??= new FileViewer(document.body, cc);
      viewer.open(floor, rel, floors);
    },
  };

  const term = new Terminal($("term"), {
    turns: (id) => api.get(`/api/sessions/${sid(id)}/turns`),
    send: async (id, text) => void (await api.post(`/api/sessions/${sid(id)}/message`, { text })),
    stop: async (id) => void (await api.post(`/api/sessions/${sid(id)}/stop`)),
    detail: (s) => panel.show(s),
    openTerminal: (opts) => api.post<TerminalView>("/api/terminals", opts),
    killTerminal: async (id) => void (await api.post(`/api/terminals/${sid(id)}/kill`)),
    token: () => api.ensureToken(),
    upload: (file) => api.upload(file),
    currentFloor: () => office.currentFloor,
    // 할 일·기억·계정·층 탭 (ccpanes.ts)
    cc,
  });
  // 새 터미널을 열면 그 id를 고른 것으로 둡니다 (농부는 hook이 올라오면 곧 나타납니다)
  term.onSelect = (id) => {
    selectedId = id;
    rail.setSelected(id);
  };
  // 패널을 접거나 창이 바뀌면 가운데 칸 크기가 변함 → 캔버스와 카메라를 다시 맞춤
  const fitStage = () => {
    if (stage.clientWidth < 10 || stage.clientHeight < 10) return; // 터미널이 덮고 있을 때
    app.resize();
    office.resetCamera();
  };
  rail.onFold = fitStage;
  term.onFold = fitStage;
  new ResizeObserver(() => fitStage()).observe(stage);
  rail.restoreFold(1000);
  term.restoreFold(1240);
  mountSplitters(fitStage); // 패널 사이 분할선 (끌어서 너비 조절)

  const launch = new LaunchDialog(document.body);
  launch.onSubmit = async (req) => void (await api.post("/api/sessions", req));
  let floors: FloorView[] = [];
  const sessions = () => office.all();
  /** 층 이동 (오른쪽 [층] 탭에서 고릅니다) */
  const goFloor = (f: FloorView) => {
    remember(f.key);
    office.setFloor(f);
    panel.hide();
    refresh();
  };

  const header = document.querySelector("header")!;
  initHeader(header);
  const minimap = new Minimap(stage);
  const refresh = () => {
    minimap.update(sessions(), office.currentFloor);
    const list = sessions().filter((s) => s.state !== "ended");
    const here = list.filter((s) => s.floor === office.currentFloor).length;
    $("count").textContent = `이 층 ${here} · 전체 ${list.length}`;
    const use = new Map<string, number>();
    for (const s of list) {
      if (s.floor !== office.currentFloor) continue;
      const a = s.account ?? "default";
      use.set(a, (use.get(a) ?? 0) + 1);
    }
    accountsPanel.setFloorUse(use);
    fitHeader(header);
    $("empty").style.display = list.length ? "none" : "block";
    autoSelect();
    rail.render(sessions(), floors, office.currentFloor);
    term.setContext({ sessions: sessions(), floors, floor: office.currentFloor });
  };

  /** 터미널을 이 세션으로 (다른 층이면 그 층으로 올라감) */
  function select(s: SessionView): void {
    selectedId = s.id;
    term.select(s.id, s);
    rail.setSelected(s.id);
    if (s.floor !== office.currentFloor) {
      const f = floors.find((x) => x.key === s.floor);
      if (f) {
        remember(f.key);
        office.setFloor(f);
      }
    }
    refresh();
  }

  /** 고른 세션이 없거나 사라졌으면 이 층에서 가장 급한 세션을 터미널에 올림 */
  const autoSelect = () => {
    const list = sessions().filter((s) => s.state !== "ended");
    const keep = selectedId && (list.some((s) => s.id === selectedId)
      || terminals.some((t) => t.id === selectedId && t.exitCode === null));
    if (keep) {
      const s = sessions().find((x) => x.id === selectedId) ?? null;
      if (s) term.select(s.id, s); // 방금 연 터미널에 농부가 붙은 경우
      return;
    }
    const next = list.filter((s) => s.floor === office.currentFloor)
      .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)[0] ?? null;
    selectedId = next?.id ?? null;
    if (next) term.select(next.id, next);
    else term.clear();
    rail.setSelected(selectedId);
  };

  const choose = () => {
    if (office.currentFloor && floors.some((f) => f.key === office.currentFloor)) return;
    const f = initialFloor(floors, sessions());
    remember(f?.key ?? null);
    office.setFloor(f);
  };

  const onSession = (s: SessionView) => {
    office.upsert(s);
    panel.update(s);
    term.update(s);
  };

  // hook missing on this PC (fresh clone, another PC, moved folder) -> banner with an install button
  const checkSetup = async () => {
    const st = await api.get<{ ok: boolean; hooks: { account: string; stale: number; badNode?: number }[] }>("/api/setup").catch(() => null);
    $("setup").hidden = !st || st.ok;
    if (st && !st.ok && st.hooks.some((h) => h.badNode)) {
      $("setup").querySelector("b")!.textContent = "⚠ AI Office hook이 쓰는 Node 경로를 찾을 수 없어요 (Node 업그레이드/삭제).";
    } else if (st && !st.ok && st.hooks.some((h) => h.stale)) {
      $("setup").querySelector("b")!.textContent = "⚠ AI Office hook이 예전 폴더를 가리키고 있어요.";
    }
  };
  $("setup-install").addEventListener("click", async () => {
    const btn = $("setup-install") as HTMLButtonElement;
    btn.disabled = true;
    try {
      await api.post("/api/setup/hooks");
      await checkSetup();
    } catch (e) {
      $("setup").querySelector(".setup-err")!.textContent = `설치 실패: ${e instanceof Error ? e.message : e}`;
    } finally {
      btn.disabled = false;
    }
  });
  void checkSetup();

  const es = new EventSource("/api/events");
  es.onopen = () => {
    $("conn").classList.add("on");
    $("conn-text").textContent = "연결됨";
  };
  es.onerror = () => {
    $("conn").classList.remove("on");
    $("conn-text").textContent = "서버 연결 끊김 (재시도 중)";
  };
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data) as ServerMessage;
    if (msg.type === "snapshot") {
      floors = msg.floors;
      office.snapshot(msg.sessions);
      choose();
      for (const s of msg.sessions) panel.update(s);
    } else if (msg.type === "floors") {
      floors = msg.floors;
      choose(); // a swept floor may be the one on screen
      refresh(); // redraw the lift: a floor can disappear as well as appear
    } else if (msg.type === "accounts") {
      accountList = msg.accounts;
      accountsPanel.update(msg.mode, msg.accounts);
      term.setAccounts(msg.accounts, msg.mode);
    } else if (msg.type === "terminals") {
      terminals = msg.terminals;
      term.setTerminals(terminals);
      rail.setTerminals(terminals.filter((t) => t.exitCode === null).map((t) => t.id));
    } else if (msg.type === "notion") notionCard.update(msg.notion);
    else if (msg.type === "notify") notifyCard.update(msg.notify);
    else if (msg.type === "alert") notifyCard.show(msg.alert);
    else if (msg.type === "session") onSession(msg.session);
    else if (msg.type === "removed") {
      office.remove(msg.id);
      if (panel.sessionId === msg.id) panel.hide();
    }
    refresh();
  };
  refresh();
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<pre style="position:fixed;bottom:0;left:0;color:#c00">${err}</pre>`);
});
