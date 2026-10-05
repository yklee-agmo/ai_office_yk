import { Application } from "pixi.js";
import type { AccountView, FloorView, ServerMessage, SessionView } from "../../shared/types.ts";
import { AccountsPanel, accountName, accountOptions } from "./accounts.ts";
import { fitHeader, initHeader } from "./hdrbtn.ts";
import { loadArt } from "./assets.ts";
import { FloorBar } from "./floorbar.ts";
import { LaunchDialog } from "./launch.ts";
import { NotionCard } from "./notion.ts";
import { NotifyCard } from "./notify.ts";
import { Minimap } from "./minimap.ts";
import { SaveAllButton } from "./saveall.ts";
import { CheckoutAllButton } from "./checkoutall.ts";
import { showHarvest } from "./harvestlist.ts";
import { approveNotion } from "./notionapprove.ts";
import type { NotionApproveApi } from "./notionapprove.ts";
import { SearchBox } from "./search.ts";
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
  const app = new Application();
  await app.init({ resizeTo: window, background: "#f7f3ea", antialias: true, autoDensity: true,
    resolution: window.devicePixelRatio || 1 });
  $("app").appendChild(app.canvas);

  const api = new Api();
  const art = await loadArt();
  const office = new Office(app, art, $("tip"));
  app.stage.addChild(office.world);
  office.enableCamera();
  new ViewBar(document.body, office);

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
  const panel = new DetailPanel(document.body, panelApi);
  office.onSelect = (s) => panel.show(s);
  office.onHarvest = (s) => void showHarvest(s, () => api.post(`/api/sessions/${sid(s.id)}/harvest/clear`));
  const todos = new TodoLayer(document.body, {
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
  const bar = new FloorBar(document.body);
  const launch = new LaunchDialog(document.body);
  bar.onNew = (f) => launch.open(f);
  launch.onSubmit = async (req) => void (await api.post("/api/sessions", req));
  let floors: FloorView[] = [];
  const sessions = () => office.all();
  bar.onPick = (f) => {
    office.setFloor(f);
    panel.hide();
    refresh();
  };

  const header = document.querySelector("header")!;
  initHeader(header);
  const minimap = new Minimap(document.body);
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
    bar.render(floors, sessions());
  };

  const choose = () => {
    if (office.currentFloor && floors.some((f) => f.key === office.currentFloor)) return;
    const f = bar.initialFloor(floors, sessions());
    bar.pick(f);
    office.setFloor(f);
  };

  const onSession = (s: SessionView) => {
    office.upsert(s);
    panel.update(s);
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
