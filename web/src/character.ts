// A session on the floor: the farmer (walks between zones, does the zone/level action) and its apprentices.
import { AnimatedSprite, Container, Graphics, Sprite, Text } from "pixi.js";
import type { Apprentice, SessionView } from "../../shared/types.ts";
import { anim, apprenticeSheet, farmerSheet, icon, screenDir } from "./assets.ts";
import type { Dir } from "./assets.ts";
import { doorPoint, OPEN_MS } from "./elevator.ts";
import { dirOf } from "./layout.ts";
import type { Layout, Pt, Slot } from "./layout.ts";

const SPEED: Record<string, number> = {
  idle: 0.06, walk: 0.15, sit: 0.06, jump: 0.16, supervise: 0.05, water: 0.16, pickaxe: 0.16, drive: 0.12,
  memo: 0.12, type: 0.25, type_pro: 0.1, coffee: 0.06, sofa_mug: 0.06, massage: 0.25, bench_rest: 0.05,
  shade_rest: 0.05, work: 0.14, deliver: 0.12,
};
const WALK_MPS = 1.6;
const DRIVE_MPS = 0.7;
const LEVEL_UP_MS = 2600;
/** with to-dos waiting the farmer hops now and then to call the user */
const CALL_EVERY_MS = 9000;
const CALL_MS = 1100;
/** where the to-do badges sit (local px above the feet; the name bubble is at -128) */
const TODO_Y = -140;
/** session title in the name tag is cut here (full title in the tooltip and the panel) */
const TAG_TITLE_MAX = 16;

function hex(c: number) {
  return `#${c.toString(16).padStart(6, "0")}`;
}

/** Sprite that can switch between named animations without recreating itself. */
class Body {
  sprite = new AnimatedSprite([icon("star")]);
  private key = "";
  set(sheet: string, name: string, dir: Dir | null, loop = true): boolean {
    const k = `${sheet}/${name}/${dir}`;
    if (k === this.key) return true;
    const a = anim(sheet, name, dir);
    if (!a) return false;
    this.key = k;
    this.sprite.textures = a.textures;
    this.sprite.anchor.set(a.anchor.x, a.anchor.y);
    this.sprite.animationSpeed = SPEED[name] ?? 0.1;
    this.sprite.loop = loop;
    this.sprite.gotoAndPlay(Math.floor(Math.random() * a.textures.length));
    return true;
  }
}

class ApprenticeSprite {
  root = new Container();
  private body = new Body();
  private tint = new Body();
  pos: Pt;
  target: Pt;
  delivering = false;
  gone = false;
  data: Apprentice;
  constructor(data: Apprentice, from: Pt, to: Pt, color: number) {
    this.data = data;
    this.pos = { ...from };
    this.target = to;
    this.tint.sprite.tint = color;
    this.root.addChild(this.body.sprite, this.tint.sprite);
    this.root.scale.set(0.01);
  }
  private play(name: string, dir: Dir) {
    this.body.set(apprenticeSheet(this.data.kind), name, dir);
    this.tint.set(apprenticeSheet(this.data.kind, true), name, dir);
  }
  /** waypoints (aisles / fence gaps, see layout.pathBetween) and the goal they lead to */
  private path: Pt[] = [];
  private pathGoal: Pt | null = null;

  update(dt: number, grid: Layout, home: Pt) {
    if (this.root.scale.x < 1 && !this.gone) this.root.scale.set(Math.min(1, this.root.scale.x + dt * 3));
    const goal = this.delivering ? home : this.target;
    if (!this.pathGoal || Math.hypot(goal.x - this.pathGoal.x, goal.y - this.pathGoal.y) > 0.3) {
      this.pathGoal = { ...goal };
      this.path = grid.pathBetween(this.pos, goal, { rng: Math.random });
    }
    const next = this.path[0];
    if (next) {
      const dx = next.x - this.pos.x;
      const dy = next.y - this.pos.y;
      const dist = Math.hypot(dx, dy);
      const step = WALK_MPS * 0.8 * dt;
      if (dist <= step) {
        this.pos = { ...next };
        this.path.shift();
      } else {
        this.pos.x += (dx / dist) * step;
        this.pos.y += (dy / dist) * step;
      }
      if (dist > 0.001) this.play(this.delivering ? "deliver" : "walk", dirOf(dx, dy));
    } else if (this.delivering) {
      this.gone = true;
    } else {
      this.play("work", "sw");
    }
    if (this.gone) {
      this.root.alpha -= dt * 2;
      this.root.scale.set(Math.max(0.01, this.root.scale.x - dt * 2));
    }
    const p = grid.toPx(this.pos);
    this.root.position.set(p.x, p.y);
    this.root.zIndex = p.y;
  }
}

export class Farmer {
  root = new Container();
  private body = new Body();
  private tag = new Container();
  private bubble = new Container();
  private bubbleText = new Text({ text: "", style: { fontSize: 12, fill: "#5a5550" } });
  private bubbleBg = new Graphics();
  private warn = new Sprite(icon("warning"));
  private star = new Sprite(icon("star"));
  /** 수확물 crate by the feet: files this session made; click for the list */
  private crate = new Container();
  private crateCount = new Text({ text: "", style: { fontSize: 10, fill: "#ffffff", fontWeight: "bold" } });
  private crateBadge = new Graphics();
  /** the crate was clicked (set by the office) */
  onCrate: ((s: SessionView) => void) | null = null;
  private flag = new Container();
  private flagText = new Text({ text: "", style: { fontSize: 12, fill: "#5a5550", fontWeight: "bold" } });
  private flagBody = new Body();

  pos: Pt;
  private path: Pt[] = [];
  private dir: Dir = "sw";
  slot: Slot | null = null;
  private supervise: Pt | null = null;
  private laneForward = true;
  private wanderUntil = 0;
  private levelUpUntil = 0;
  /** next "hey, look at me" hop while to-dos wait */
  private callAt = 0;
  private seenLevelUp: number | null;
  private leaving = false;
  /** the elevator of the floor shown (set by the office) */
  static elevator: { open(holdMs: number): void } | null = null;
  /** standing still until then: the elevator doors are still opening */
  private waitUntil = 0;
  /** clocking out: 0 walking to the elevator, 1 doors opening, 2 stepping in */
  private boarding: 0 | 1 | 2 = 0;
  /** restored sessions appear directly on their spot instead of walking out of the elevator */
  private teleport: boolean;
  dead = false;
  private apprentices = new Map<string, ApprenticeSprite>();

  s: SessionView;
  private grid: Layout;
  private layer: Container;
  /** name tag, bubble and icons: drawn above everything, follows the farmer */
  private hud = new Container();

  /** what the other farmers on this floor still have to walk */
  private others: () => Pt[][];

  constructor(s: SessionView, grid: Layout, layer: Container, overlay: Container, fresh: boolean,
    others: () => Pt[][] = () => []) {
    this.s = s;
    this.others = others;
    this.grid = grid;
    this.layer = layer;
    this.pos = { ...this.grid.elevator };
    this.teleport = !fresh;
    if (fresh) {
      // a new session: the doors open and the farmer steps out
      this.pos = doorPoint(this.grid.elevator);
      Farmer.elevator?.open(OPEN_MS + 1200);
      this.waitUntil = performance.now() + OPEN_MS;
    }
    this.seenLevelUp = s.levelUpAt;
    this.root.alpha = fresh ? 0 : 1;
    this.root.eventMode = "static";
    this.root.cursor = "pointer";

    this.warn.anchor.set(0.5, 0.85);
    this.warn.scale.set(0.5);
    this.warn.position.set(0, -132);
    this.star.anchor.set(0.5, 0.85);
    this.star.scale.set(0.6);
    this.star.visible = false;

    this.bubbleText.anchor.set(0.5);
    this.bubble.addChild(this.bubbleBg, this.bubbleText);
    this.bubble.position.set(0, -128);

    this.flag.addChild(this.flagBody.sprite, this.flagText);
    this.flagBody.sprite.tint = s.color;
    this.flagText.position.set(4, -100);
    this.flag.visible = false;

    const box = new Sprite(icon("crate"));
    box.anchor.set(0.5, 0.85);
    box.scale.set(0.42);
    this.crateBadge.position.set(12, -30);
    this.crateCount.anchor.set(0.5);
    this.crateCount.position.set(12, -30);
    this.crate.addChild(box, this.crateBadge, this.crateCount);
    this.crate.position.set(30, -4);
    this.crate.eventMode = "static";
    this.crate.cursor = "pointer";
    this.crate.on("pointertap", (e) => {
      e.stopPropagation();
      this.onCrate?.(this.s);
    });
    this.renderCrate();

    this.root.addChild(this.body.sprite);
    this.hud.addChild(this.crate, this.tag, this.bubble, this.warn, this.star);
    layer.addChild(this.root, this.flag);
    overlay.addChild(this.hud);
    this.renderTag();
    this.update(0);
  }

  /** number of files in the crate (a small round badge) */
  private renderCrate() {
    const n = this.s.harvest?.length ?? 0;
    this.crate.visible = n > 0;
    const text = n > 99 ? "99+" : String(n);
    this.crateCount.text = text;
    const w = Math.max(16, this.crateCount.width + 8);
    this.crateBadge.clear().roundRect(12 - w / 2, -38, w, 16, 8).fill(0xe07a5f).stroke({ color: 0xffffff, width: 1.5 });
  }

  private renderTag() {
    this.tag.removeChildren();
    const lv = ["", "#8ccb8a", "#8fb3e8", "#f2c14e"][this.s.level];
    // the session title (as in Claude Code's /resume list) says which conversation this farmer is
    const title = this.s.title ? shorten(this.s.title, TAG_TITLE_MAX) : this.s.project;
    const t = new Text({ text: `${this.s.name} · ${title}`, style: { fontSize: 11, fill: "#5a5550", fontWeight: "bold" } });
    const w = t.width + 26;
    const g = new Graphics()
      .roundRect(-w / 2, 0, w, 18, 9).fill({ color: 0xffffff, alpha: 0.92 }).stroke({ color: this.s.color, width: 2 })
      .circle(-w / 2 + 10, 9, 4).fill(lv);
    t.position.set(-w / 2 + 18, 2);
    this.tag.addChild(g, t);
    this.tag.position.set(0, 4);
  }

  private renderBubble(text: string | null) {
    this.bubble.visible = Boolean(text);
    if (!text || this.bubbleText.text === text) return;
    this.bubbleText.text = text;
    const w = this.bubbleText.width + 16;
    const h = 22;
    this.bubbleBg.clear()
      .roundRect(-w / 2, -h, w, h, 10).fill(0xffffff).stroke({ color: 0xd9cbb6, width: 1.5 })
      .poly([-6, -1, 6, -1, 0, 7]).fill(0xffffff);
    this.bubbleText.position.set(0, -h / 2);
  }

  /** New data from the server. */
  setSession(s: SessionView) {
    const tagChanged = s.level !== this.s.level || s.title !== this.s.title;
    const crateChanged = (s.harvest?.length ?? 0) !== (this.s.harvest?.length ?? 0);
    if (s.todos?.length && !this.s.todos?.length) this.callAt = performance.now() + 300; // new to-dos: hop soon
    this.s = s;
    if (tagChanged) this.renderTag();
    if (crateChanged) this.renderCrate();
    if (s.levelUpAt && s.levelUpAt !== this.seenLevelUp) {
      this.seenLevelUp = s.levelUpAt;
      this.levelUpUntil = performance.now() + LEVEL_UP_MS;
    }
    this.syncApprentices();
    if (s.state === "ended" && !this.leaving) {
      this.leaving = true;
      this.goTo({ ...this.grid.elevator });
    }
  }

  /** Assign a slot (or a supervise point) chosen by the office. */
  assign(slot: Slot | null, supervise: Pt | null) {
    if (this.leaving) return;
    const changed = slot?.id !== this.slot?.id || supervise?.x !== this.supervise?.x || supervise?.y !== this.supervise?.y;
    this.slot = slot;
    this.supervise = supervise;
    if (!changed) return;
    const target = supervise ?? slot?.at ?? this.pos;
    if (this.teleport) {
      this.teleport = false;
      this.pos = { ...target };
      this.path = [];
    } else this.goTo(target);
  }

  /** Each walk takes a route of its own: around whoever else is walking, random when nobody is. */
  private goTo(target: Pt) {
    this.path = this.grid.pathBetween(this.pos, target, { rng: Math.random, others: this.others() });
  }

  /** Screen position above the head where the to-do badges go, or null when there is nothing to show. */
  todoAnchor(): { x: number; y: number } | null {
    if (this.leaving || this.dead || !this.s.todos?.length) return null;
    // above the speech bubble when there is one (e.g. "휴식 중" with a commit still waiting)
    const p = this.root.toGlobal({ x: 0, y: this.bubble.visible ? this.bubble.position.y - 28 : TODO_Y });
    return { x: p.x, y: p.y };
  }

  /**
   * Depth while sitting on a sofa / chair / bench (layout.seatDepth), whatever seat of it and camera angle:
   * facing the camera it is drawn in front of the furniture (on the cushion), with its back to the camera
   * behind it (the backrest hides the legs). null when not sitting there.
   */
  private seatedDepth(y: number): number | null {
    const slot = this.slot;
    if (this.path.length || this.supervise || slot?.seatSortY === undefined) return null;
    if (Math.hypot(this.pos.x - slot.at.x, this.pos.y - slot.at.y) > 0.05) return null;
    const facing = screenDir(slot.dir);
    return facing === "sw" || facing === "se" ? Math.max(y, slot.seatSortY) + 0.5 : Math.min(y, slot.seatSortY - 1) + 0.5;
  }

  /** The rest of the current walk (from here), or null when standing still. */
  get walking(): Pt[] | null {
    return this.path.length ? [{ ...this.pos }, ...this.path] : null;
  }

  /** Apprentices work in the farm only: they meet the farmer there, or the farm hub while the farmer is in another zone. */
  private crewHome(): Pt {
    const at = this.supervise ?? this.pos;
    return this.grid.zoneAt(at) === "farm" ? at : this.grid.farmHub;
  }

  private apprenticePoints: Pt[] = [];
  setApprenticePoints(pts: Pt[]) {
    this.apprenticePoints = pts;
    this.syncApprentices();
  }

  private syncApprentices() {
    const showIndividuals = this.s.apprentices.length <= 5;
    const ids = new Set(this.s.apprentices.map((a) => a.id));
    for (const [id, a] of this.apprentices) {
      if (!ids.has(id) && !a.delivering) {
        a.delivering = true;
      }
    }
    this.s.apprentices.forEach((a, i) => {
      let sp = this.apprentices.get(a.id);
      if (!sp && showIndividuals) {
        const to = this.apprenticePoints[i % Math.max(1, this.apprenticePoints.length)] ?? this.crewHome();
        sp = new ApprenticeSprite(a, { ...this.crewHome() }, to, this.s.color);
        this.apprentices.set(a.id, sp);
        this.layer.addChild(sp.root);
      }
      if (sp) {
        sp.data = a;
        if (a.state === "delivering") sp.delivering = true;
        const to = this.apprenticePoints[i % Math.max(1, this.apprenticePoints.length)];
        if (to && !sp.delivering) sp.target = to;
      }
    });
    this.flag.visible = !showIndividuals;
    this.flagText.text = `작업반 ×${this.s.apprentices.length}`;
  }

  private action(): string {
    if (this.supervise) return "supervise";
    return this.slot?.action(this.s.level) ?? "idle";
  }

  update(dt: number) {
    const now = performance.now();
    const held = now < this.waitUntil;
    if (this.root.alpha < 1 && !this.leaving && !held) this.root.alpha = Math.min(1, this.root.alpha + dt * 3);
    const level = this.s.level;
    let act = this.action();
    const todos = Boolean(this.s.todos?.length);
    const calling = todos && now >= this.callAt && now < this.callAt + CALL_MS;
    if (todos && now >= this.callAt + CALL_MS) this.callAt = now + CALL_EVERY_MS;

    if (this.path.length && !held) {
      const next = this.path[0];
      const dx = next.x - this.pos.x;
      const dy = next.y - this.pos.y;
      const dist = Math.hypot(dx, dy);
      const step = WALK_MPS * dt;
      if (dist <= step) {
        this.pos = { ...next };
        this.path.shift();
      } else {
        this.pos.x += (dx / dist) * step;
        this.pos.y += (dy / dist) * step;
      }
      if (dist > 0.001) this.dir = dirOf(dx, dy);
      this.body.set(farmerSheet(level, "walk"), "walk", this.dir);
    } else if (this.leaving) {
      // clock out: wait for the doors, step into the cabin, gone
      if (this.boarding === 0) {
        this.boarding = 1;
        Farmer.elevator?.open(OPEN_MS + 1500);
        this.waitUntil = now + OPEN_MS;
        this.body.set(farmerSheet(level, "idle"), "idle", "nw");
      } else if (this.boarding === 1 && !held) {
        this.boarding = 2;
        this.path = [doorPoint(this.grid.elevator)];
      } else if (this.boarding === 2) {
        this.root.alpha -= dt * 2.5;
        if (this.root.alpha <= 0) this.dead = true;
      }
    } else if (now < this.levelUpUntil) {
      this.body.set(farmerSheet(level, "jump"), "jump", this.slot?.dir ?? "sw");
    } else if (calling) {
      // to-dos waiting: face the viewer and hop instead of just standing around
      this.body.set(farmerSheet(level, "jump"), "jump", "sw");
    } else if (act === "drive" && this.slot?.laneEnd) {
      const goal = this.laneForward ? this.slot.laneEnd : this.slot.at;
      const dx = goal.x - this.pos.x;
      const dy = goal.y - this.pos.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.05) this.laneForward = !this.laneForward;
      else {
        const step = Math.min(dist, DRIVE_MPS * dt);
        this.pos.x += (dx / dist) * step;
        this.pos.y += (dy / dist) * step;
        this.dir = dirOf(dx, dy);
      }
      this.body.set("farmer_lv3_drive", "drive", this.dir);
    } else if (act === "wander") {
      // with to-dos waiting it stays put (and hops) so the badges hold still for a click
      if (!todos && now > this.wanderUntil) {
        this.wanderUntil = now + 4000 + Math.random() * 5000;
        const p = this.grid.wanderPoints[Math.floor(Math.random() * this.grid.wanderPoints.length)];
        this.path = [p];
      }
      this.body.set(farmerSheet(level, "idle"), "idle", this.dir);
    } else {
      const dir = this.supervise ? "sw" : this.slot?.dir ?? "sw";
      if (!this.body.set(farmerSheet(level, act), act, dir)) {
        act = "idle";
        this.body.set(farmerSheet(level, "idle"), "idle", dir);
      }
    }

    // overlays
    const leveling = now < this.levelUpUntil;
    this.star.visible = leveling;
    if (leveling) {
      const t = 1 - (this.levelUpUntil - now) / LEVEL_UP_MS;
      this.star.position.set(0, -140 - t * 30);
      this.star.alpha = 1 - Math.max(0, t - 0.7) / 0.3;
    }
    // leaving: the bubble says why ("창이 닫혀서 퇴근해요" ...)
    this.renderBubble(leveling ? `Lv ${level} UP!` : this.s.bubble);
    this.warn.visible = this.s.state === "waiting" && !leveling;
    this.crate.visible = Boolean(this.s.harvest?.length) && !this.leaving;
    this.bubble.position.y = this.warn.visible ? -150 : -128;
    this.bubbleBg.tint = this.s.state === "resting" ? 0xf3c6a5 : 0xffffff;

    const p = this.grid.toPx(this.pos);
    this.root.position.set(p.x, p.y);
    this.root.zIndex = this.seatedDepth(p.y) ?? p.y + 0.5;
    this.hud.position.set(p.x, p.y);
    this.hud.alpha = this.root.alpha;
    this.hud.zIndex = p.y;

    // apprentices + crew flag
    const home = this.crewHome();
    for (const [id, a] of this.apprentices) {
      a.update(dt, this.grid, home);
      if (a.gone && a.root.alpha <= 0) {
        a.root.destroy({ children: true });
        this.apprentices.delete(id);
      }
    }
    if (this.flag.visible) {
      this.flagBody.set("crew_flag", "wave", null);
      const fp = this.grid.toPx({ x: home.x + 0.3, y: home.y - 0.6 });
      this.flag.position.set(fp.x, fp.y);
      this.flag.zIndex = fp.y;
    }
  }

  destroy() {
    for (const a of this.apprentices.values()) a.root.destroy({ children: true });
    this.flag.destroy({ children: true });
    this.hud.destroy({ children: true });
    this.root.destroy({ children: true });
  }

  tooltip(): string {
    const s = this.s;
    const mins = Math.round(s.activeMs / 60000);
    const state: Record<string, string> = {
      idle: "대기", thinking: "계획/대화", working: "작업 중", waiting: "확인 필요", done: "완료 후 대기",
      resting: "휴식", ended: "종료",
    };
    const rows: [string, string][] = [
      ...(s.title ? [["세션", s.title] as [string, string]] : []),
      ["프로젝트", s.project], ["상태", state[s.state] ?? s.state], ["숙련도", `Lv${s.level}`],
      ["누적 작업", `${mins}분`], ["도구 호출", String(Math.round(s.toolCalls))],
      ["최근 도구", s.tool ?? "-"], ["견습생", String(s.apprentices.length)],
    ];
    return `<b style="color:${hex(s.color)}">●</b> <b>${s.name}</b>` +
      rows.map(([k, v]) => `<div class="row"><span>${k}</span><span>${escapeHtml(v)}</span></div>`).join("");
  }
}

function shorten(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
