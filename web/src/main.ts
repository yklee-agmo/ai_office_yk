import { Application } from "pixi.js";
import type { ServerMessage } from "../../shared/types.ts";
import { loadArt } from "./assets.ts";
import { Office } from "./office.ts";

const $ = (id: string) => document.getElementById(id)!;

async function main() {
  const app = new Application();
  await app.init({ resizeTo: window, background: "#f7f3ea", antialias: true, autoDensity: true,
    resolution: window.devicePixelRatio || 1 });
  $("app").appendChild(app.canvas);

  const art = await loadArt();
  const office = new Office(app, art, $("tip"));
  app.stage.addChild(office.world);
  office.enableCamera(art.floor.base.w, art.floor.base.h);

  const updateCount = () => {
    const n = office.count();
    $("count").textContent = `세션 ${n}`;
    $("empty").style.display = n ? "none" : "block";
  };

  const connect = () => {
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
      if (msg.type === "snapshot") office.snapshot(msg.sessions);
      else if (msg.type === "session") office.upsert(msg.session);
      else if (msg.type === "removed") office.remove(msg.id);
      updateCount();
    };
  };
  connect();
  updateCount();
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<pre style="position:fixed;bottom:0;left:0;color:#c00">${err}</pre>`);
});
