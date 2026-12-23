import { buildMap, FIRST_ROOM, FLOOR, reachable, roomAt, sameHome, stillThere, toGrid, WALL, type MapModel } from "./map.ts";
import { cleanRooms, cleanZones, goTo, MAX_ZONES, normalize, type Zone } from "./commands.ts";
import { describe, inHours, nextTime, type Later } from "./later.ts";
import { plan, travel, type Journey, type Pose } from "./motion.ts";
import { decodePayload } from "./payload.ts";
import { clamp, HOME_VIEW, toMap, zoom, type View } from "./view.ts";

interface HassEntity { state: string; attributes: Record<string, any> }
interface Hass {
  states: Record<string, HassEntity | undefined>;
  callService(domain: string, service: string, data: object): Promise<unknown>;
  hassUrl?(path: string): string;
  user?: { is_admin: boolean };
  connection?: { subscribeMessage(callback: (message: { retain?: boolean }) => void, message: object): Promise<() => void> };
}
interface Config {
  vacuum: string;
  map: string;
  topic?: string;
  mode?: string;
  max_passes?: number;
  poll_seconds?: number;
  hide_zones?: boolean;
  hide_goto?: boolean;
  colors?: string[];
  later?: Partial<Later>;
}

type Tool = "rooms" | "zones" | "goto";
const TOOLS: [Tool, string][] = [["rooms", "Rooms"], ["zones", "Zones"], ["goto", "Go to"]];
const COLORS = ["#5678a0", "#5c9187", "#b0895e", "#4a8ea6", "#8c7aaa", "#966e78", "#789664", "#6e7887", "#b97864"];
const FEATURE = { PAUSE: 4, HOME: 16, START: 8192 };
const SVG = "http://www.w3.org/2000/svg";
/** Last map per camera, so coming back to the view shows it immediately. */
const cache = new Map<string, { data: Uint8Array; map: MapModel }>();
/**
 * Home Assistant doesn't announce new MQTT camera images. Administrators may listen for the raw map
 * Valetudo publishes just before it; for others, and as a safety net, the card looks for itself.
 */
const POLL_MOVING = 1000, POLL_IDLE = 30000, POLL_WITH_PUSH = 10000;
/** The signal comes just before the map itself, so look again if the map is still the old one. */
const AFTER_SIGNAL = [100, 200, 400, 800];
const GLIDE = 1000;
/** The last map often arrives a little after the robot reports it has docked. */
const SETTLE = 30000;
const FETCH_TIMEOUT = 10000;
const CANCELLED = new Error("cancelled");
/** How long to wait for the robot to react to a clean or go-to before allowing another. */
const REACT = 10000;
/** How long a script may take to save a delayed start. */
const SAVE = 4000;
/** Home Assistant sometimes rejects with a bare number, for example when the connection is lost. */
const reason = (error: unknown): string => (error as Error | undefined)?.message || "no connection to Home Assistant";
/** A second tap sooner than this is a double-tap, not a confirmation. */
const CONFIRM_AFTER = 500;

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

const STYLE = `
:host { display: block }
ha-card { overflow: hidden; padding: 12px }
.map { position: relative; margin: 0 auto; max-height: 80vh; touch-action: pan-y; overflow: hidden; cursor: pointer; user-select: none; -webkit-user-select: none }
.map.grab { touch-action: none }
.stage { position: absolute; inset: 0; transform-origin: 0 0 }
canvas, svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block }
canvas { image-rendering: pixelated }
svg { overflow: visible; pointer-events: none }
.path { fill: none; stroke: #fff; stroke-opacity: .55; stroke-width: 1.2px; vector-effect: non-scaling-stroke }
.area { stroke-width: 1.5px; vector-effect: non-scaling-stroke; stroke: #e5484d; fill: #e5484d40 }
.no_mop_area { stroke: #a970ff; fill: #a970ff40 }
.active_zone { stroke: #fff; fill: #ffffff30 }
.label { position: absolute; transform: translate(-50%, -50%) scale(calc(1 / var(--zoom, 1))); font: 500 12px/1.3 var(--ha-font-family-body, sans-serif); color: #fff; background: #0009; border: 0; border-radius: 10px; padding: 2px 8px; white-space: nowrap; cursor: pointer }
.label[aria-pressed=true] { background: var(--primary-color, #03a9f4); color: var(--text-primary-color, #fff) }
.map:not(.rooms) .label { pointer-events: none; opacity: .75 }
.zone { fill: #ffffff40; stroke: #fff; stroke-width: 2px; vector-effect: non-scaling-stroke }
.pin { fill: #e5484d; stroke: #fff; stroke-width: 1.5px; vector-effect: non-scaling-stroke }
.reset { position: absolute; right: 8px; top: 8px; min-height: 36px; padding: 0 12px; border: 0; border-radius: 10px; font: 500 13px var(--ha-font-family-body, sans-serif); color: #fff; background: #000a; cursor: pointer }
.draw { display: block; width: 100%; min-height: 40px; margin-bottom: 12px; border: 0; border-radius: 12px; font: 500 14px var(--ha-font-family-body, sans-serif); color: var(--primary-text-color); background: var(--secondary-background-color, #8883); cursor: pointer }
.tools { display: flex; gap: 4px; margin-bottom: 12px; padding: 4px; border-radius: 12px; background: var(--secondary-background-color, #8883) }
.tools button { flex: 1; min-height: 36px; border: 0; border-radius: 9px; font: 500 14px var(--ha-font-family-body, sans-serif); color: var(--primary-text-color); background: none; cursor: pointer }
.tools button[aria-pressed=true] { background: var(--card-background-color, #1c1c1c) }
select { width: 100%; min-height: 44px; margin-top: 12px; padding: 0 12px; border: 0; border-radius: 12px; font: 500 14px var(--ha-font-family-body, sans-serif); color: var(--primary-text-color); background: var(--secondary-background-color, #8883) }
option { color: #000; background: #fff }
.message { padding: 8px 4px; color: var(--secondary-text-color) }
.message:empty { display: none }
.bar { display: flex; gap: 8px; margin-top: 12px }
.bar button { flex: 0 0 auto; min-height: 44px; min-width: 44px; padding: 0 16px; border: 0; border-radius: 12px; font: 500 14px var(--ha-font-family-body, sans-serif); color: var(--primary-text-color); background: var(--secondary-background-color, #8883); cursor: pointer }
.bar .main { flex: 1; color: var(--text-primary-color, #fff); background: var(--primary-color, #03a9f4) }
.later, .waiting { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; font: 500 14px var(--ha-font-family-body, sans-serif); color: var(--primary-text-color) }
.later span { flex: 1 0 100% }
.waiting span { flex: 1 }
.later button, .waiting button, .later input { min-height: 44px; padding: 0 14px; border: 0; border-radius: 12px; font: inherit; color: inherit; background: var(--secondary-background-color, #8883) }
.later button, .waiting button { cursor: pointer }
.later input { flex: 1; min-width: 90px; box-sizing: border-box; color-scheme: light dark }
.waiting { padding: 8px 8px 8px 14px; border-radius: 12px; background: var(--secondary-background-color, #8883) }
.waiting button { background: var(--card-background-color, #1c1c1c) }
button:disabled { opacity: .5; cursor: default }
button:focus-visible { outline: 2px solid var(--primary-text-color); outline-offset: 2px }
[hidden] { display: none !important }
`;

function rgba(hex: string, shade = 1): number {
  const n = parseInt(hex.slice(1), 16);
  const part = (shift: number) => Math.min(255, Math.round(((n >> shift) & 255) * shade));
  return ((255 << 24) | (part(0) << 16) | (part(8) << 8) | part(16)) >>> 0; // little-endian ABGR
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

class ValetudoInteractiveMapCard extends HTMLElement {
  private config!: Config;
  private _hass?: Hass;
  private map?: MapModel;
  private loading = false;
  private again = false;
  private failed = false;
  private timer = 0;
  private changedAt = 0;
  private request?: AbortController;
  /** A new object per subscription, so a late answer to an old one is recognised. */
  private listening?: { topic: string };
  private stopListening?: () => void;
  private tries: number[] = [];
  private heardAt = 0;
  private frame = 0;
  private pose?: Pose;
  private path: number[] = [];
  /** Puts the robot where its current glide ends. */
  private land?: () => void;
  private trail = document.createElementNS(SVG, "polyline");
  private tail = document.createElementNS(SVG, "polyline");
  private robot = document.createElementNS(SVG, "g");
  private sending = false;
  private selected = new Set<string>();
  private passes = 1;
  private tool: Tool = "rooms";
  private zones: Zone[] = [];
  /** Only while this is on does a finger draw; otherwise it scrolls the page. */
  private drawing = false;
  private draft?: Zone;
  private target?: [number, number];
  private view: View = HOME_VIEW;
  private armed = 0;
  private armedAt = 0;
  private waiting = 0;
  private saving = 0;
  private shown = "";
  private stoppedAt = -Infinity;
  private ignored = false;
  private fingers = new Map<number, [number, number]>();
  private dragged = false;
  private pressedAt: [number, number] = [0, 0];

  private tools = el("div", "tools");
  private area = el("div", "map");
  private stage = el("div", "stage");
  private picks = document.createElementNS(SVG, "svg");
  private reset = el("button", "reset");
  private draw = el("button", "draw");
  private mode = el("select");
  private canvas = el("canvas");
  private overlay = document.createElementNS(SVG, "svg");
  private labels = el("div");
  private message = el("div", "message");
  private main = el("button", "main");
  private repeat = el("button");
  private home = el("button");
  private postpone = el("button");
  private laterPanel = el("div", "later");
  private laterTitle = el("span");
  private clock = el("input");
  private setClock = el("button");
  private waitingRow = el("div", "waiting");
  private waitingText = el("span");

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    const style = el("style" as "div"), card = document.createElement("ha-card"), bar = el("div", "bar");
    style.textContent = STYLE;
    this.message.setAttribute("role", "status");
    this.stage.append(this.canvas, this.overlay, this.picks, this.labels);
    this.area.append(this.stage, this.reset);
    bar.append(this.main, this.repeat, this.postpone, this.home);
    card.append(this.tools, this.draw, this.area, this.message, bar, this.laterPanel, this.waitingRow, this.mode);
    this.buildLater();
    root.append(style, card);
    this.home.textContent = "Dock";
    this.reset.textContent = "Show all";
    this.mode.setAttribute("aria-label", "Cleaning mode");
    for (const [tool, name] of TOOLS) {
      const button = el("button");
      button.textContent = name;
      button.addEventListener("click", () => this.pick(tool));
      this.tools.append(button);
    }

    const area = this.area;
    area.addEventListener("pointerdown", (event) => this.press(event));
    area.addEventListener("pointermove", (event) => this.move(event));
    area.addEventListener("pointerup", (event) => this.release(event, true));
    area.addEventListener("pointercancel", (event) => this.release(event, false));
    // Keeps the page from scrolling or zooming during a two-finger gesture.
    area.addEventListener("touchmove", (event) => { if (event.touches.length > 1 && event.cancelable) event.preventDefault(); }, { passive: false });
    area.addEventListener("wheel", (event) => {
      // Plain scrolling belongs to the page until the map is zoomed in. A trackpad pinch counts as Ctrl.
      if (!event.ctrlKey && this.view.k === 1) return;
      event.preventDefault();
      this.look(zoom(this.view, Math.exp(-event.deltaY * 0.002), this.at(event)));
    }, { passive: false });
    // A drag ends in a click too; swallow that one.
    area.addEventListener("click", (event) => { if (this.dragged && event.detail) { event.stopPropagation(); this.dragged = false; } }, true);
    area.addEventListener("click", (event) => this.tap(this.toCell(this.at(event))));
    this.reset.addEventListener("click", (event) => { event.stopPropagation(); this.look(HOME_VIEW); });
    this.draw.addEventListener("click", () => {
      this.drawing = !this.drawing && this.zones.length < MAX_ZONES;
      this.hint();
      this.updateControls();
    });
    this.mode.addEventListener("change", () => void this.call("select", "select_option", { entity_id: this.config.mode, option: this.mode.value }));
    this.main.addEventListener("click", () => this.run());
    this.repeat.addEventListener("click", () => {
      this.passes = (this.passes % this.maxPasses) + 1;
      this.updateControls();
    });
    this.home.addEventListener("click", () => this.vacuum("return_to_base"));
  }

  private buildLater(): void {
    const button = (text: string, act: () => void) => {
      const made = el("button");
      made.textContent = text;
      made.addEventListener("click", act);
      return made;
    };
    this.postpone.textContent = "Later";
    this.postpone.addEventListener("click", () => this.openLater(!!this.laterPanel.hidden));
    this.clock.type = "time";
    this.clock.setAttribute("aria-label", "Start time");
    this.clock.addEventListener("input", () => { this.setClock.disabled = !this.clock.value; });
    this.setClock.textContent = "Set";
    this.setClock.disabled = true;
    this.setClock.addEventListener("click", () => void this.schedule(nextTime(this.clock.value, Date.now())));
    this.laterPanel.hidden = this.waitingRow.hidden = true;
    this.laterPanel.append(
      this.laterTitle,
      button("In 1 hour", () => void this.schedule(inHours(1, Date.now()))),
      button("In 2 hours", () => void this.schedule(inHours(2, Date.now()))),
      this.clock, this.setClock,
    );
    this.waitingRow.append(this.waitingText, button("Cancel", () => {
      if (this.later) void this.call("homeassistant", "turn_off", { entity_id: this.later.enabled });
    }));
  }

  /** Delayed starts need all three entities. */
  private get later(): Later | undefined {
    const later = this.config.later;
    return later?.script && later.enabled && later.time ? (later as Later) : undefined;
  }

  private openLater(open: boolean): void {
    this.laterPanel.hidden = !open;
    this.disarm();
    this.updateControls();
  }

  private async schedule(at?: number): Promise<void> {
    const { later, map, config } = this;
    if (!later || !map || !at || this.sending) return;
    const mode = config.mode && this._hass?.states[config.mode]?.state;
    // Nothing picked means everything, spelled out so that it can't come to mean something else by then.
    const rooms = this.selected.size ? [...this.selected] : map.rooms.map((room) => room.id);
    if (!rooms.length) return;
    // The passes button is only there while something is picked.
    const passes = this.selected.size ? this.passes : 1;
    const done = await this.call("script", "turn_on", { entity_id: later.script, variables: { at, rooms, passes, ...(mode && { mode }) } });
    if (!done || config !== this.config) return;
    // Home Assistant doesn't report a script that fails halfway.
    clearTimeout(this.saving);
    if (this._hass?.states[later.enabled]?.state !== "on")
      this.saving = window.setTimeout(() => this.say(`The start wasn't saved. Check ${later.script}.`), SAVE);
    this.laterPanel.hidden = true;
    this.clearPicks();
  }

  private updateLater(busy: boolean): void {
    const later = this.later, states = this._hass?.states;
    this.postpone.hidden = !later || busy || this.tool !== "rooms" || this.map?.rooms.length === 0;
    this.postpone.setAttribute("aria-expanded", String(!this.laterPanel.hidden));
    if (this.postpone.hidden) this.laterPanel.hidden = true;
    const count = this.selected.size;
    this.postpone.disabled = this.sending || !this.map;
    this.laterTitle.textContent = `Clean ${count ? `${count} room${count === 1 ? "" : "s"}` : "everything"} later:`;
    this.waitingRow.hidden = !later || states?.[later.enabled]?.state !== "on";
    if (!later || this.waitingRow.hidden) return;
    clearTimeout(this.saving);
    const at = Number(states?.[later.time]?.attributes.timestamp), known = this.map?.rooms ?? [];
    const ids = later.rooms ? (states?.[later.rooms]?.state ?? "").split(",").filter((id) => /^\w+$/.test(id) && !["unknown", "unavailable"].includes(id)) : [];
    const where = !ids.length ? "" : known.length && known.every((room) => ids.includes(room.id)) ? "everything" : ids.map((id) => known.find((room) => room.id === id)?.name ?? `room ${id}`).join(", ");
    const what = later.what ? states?.[later.what]?.state : "";
    const details = [what, where].filter(Boolean).join(" · ");
    // A minute's grace: the start itself switches this off.
    const missed = !(at * 1000 > Date.now() - 60_000);
    this.waitingText.textContent = `${missed ? "Missed the start" : "Starts"}${at ? ` ${describe(at, Date.now())}` : ""}${details ? `: ${details}` : ""}`;
  }

  static getStubConfig(hass: Hass): Partial<Config> {
    const ids = Object.keys(hass.states), vacuums = ids.filter((id) => id.startsWith("vacuum.")), maps = ids.filter((id) => /^camera\..*map_data$/.test(id));
    // With several robots, only suggest a map and a vacuum that belong together.
    const owner = (map: string) => vacuums.find((id) => map === `camera.${id.slice(7)}_map_data`);
    const map = maps.find(owner) ?? maps[0] ?? "";
    return { vacuum: owner(map) ?? (vacuums.length === 1 ? vacuums[0] : ""), map };
  }

  static getConfigForm() {
    return {
      schema: [
        { name: "vacuum", required: true, selector: { entity: { domain: "vacuum" } } },
        { name: "map", required: true, selector: { entity: { domain: "camera" } } },
        { name: "topic", selector: { text: {} } },
        { name: "mode", selector: { entity: { domain: "select" } } },
        { name: "max_passes", selector: { number: { min: 1, max: 10, mode: "box" } } },
        { name: "poll_seconds", selector: { number: { min: 1, max: 60, mode: "box", unit_of_measurement: "s" } } },
        { name: "hide_zones", selector: { boolean: {} } },
        { name: "hide_goto", selector: { boolean: {} } },
        {
          name: "later", type: "expandable", title: "Delayed start (see the README)",
          schema: [
            { name: "script", selector: { entity: { domain: "script" } } },
            { name: "enabled", selector: { entity: { domain: "input_boolean" } } },
            { name: "time", selector: { entity: { domain: "input_datetime" } } },
            { name: "rooms", selector: { entity: { domain: ["input_text", "sensor"] } } },
            { name: "what", selector: { entity: {} } },
          ],
        },
      ],
      computeLabel: (field: { name: string }) =>
        ({ vacuum: "Vacuum", map: "Map data camera", topic: "MQTT topic, e.g. valetudo/MyRobot", mode: "Cleaning mode (vacuum/mop)", max_passes: "Most cleaning passes", poll_seconds: "Look for a new map every (while moving, if it can't be pushed)", hide_zones: "Hide zones", hide_goto: "Hide 'go to'", script: "Script that plans the start", enabled: "On while a start is waiting", time: "Start time", rooms: "Waiting rooms (optional)", what: "What it will do (optional)" })[field.name],
    };
  }

  setConfig(config: Config): void {
    if (!config?.vacuum || !config.map) throw new Error("Set both 'vacuum' and 'map' (the Valetudo map data camera)");
    if (config.colors?.some((c) => !/^#[0-9a-f]{6}$/i.test(c))) throw new Error("'colors' must look like #5678a0");
    const { poll_seconds: poll, max_passes: passes } = config;
    if (poll != null && !(typeof poll === "number" && poll >= 1 && poll <= 3600)) throw new Error("'poll_seconds' must be a number from 1 to 3600");
    if (passes != null && !(Number.isInteger(passes) && passes >= 1 && passes <= 10)) throw new Error("'max_passes' must be a whole number from 1 to 10");
    const before = this.config;
    this.config = config;
    this.passes = Math.min(this.passes, this.maxPasses);
    if (before && (before.vacuum !== config.vacuum || before.map !== config.map || before.topic !== config.topic)) this.forget();
    if ((this.tool === "zones" && config.hide_zones) || (this.tool === "goto" && config.hide_goto)) this.pick("rooms");
    const cached = cache.get(config.map);
    if (cached) this.show(cached.map);
    this.updateControls();
    this.refresh();
  }

  private get maxPasses(): number { return this.config.max_passes ?? 3; }
  private get state(): string { return this._hass?.states[this.config.vacuum]?.state ?? "unavailable"; }

  /** Another robot or map: nothing on screen applies any more. */
  private forget(): void {
    this.request?.abort(CANCELLED);
    cancelAnimationFrame(this.frame);
    this.land = this.map = this.pose = undefined;
    this.path = [];
    this.clearPicks();
    this.reacted();
    this.canvas.width = this.canvas.height = 0;
    for (const node of [this.overlay, this.picks, this.labels]) node.replaceChildren();
    this.look(HOME_VIEW);
    this.laterPanel.hidden = true;
    this.hint();
  }

  set hass(hass: Hass) {
    const before = this._hass;
    this._hass = hass;
    if (!this.config) return;
    const changed = (id?: string) => !!id && before?.states[id] !== hass.states[id];
    const { vacuum, mode, later } = this.config;
    if ([vacuum, mode, later?.enabled, later?.time, later?.rooms, later?.what].some(changed)) this.updateControls();
    const state = (from: Hass | undefined, id: string) => from?.states[id]?.state;
    if (state(before, this.config.vacuum) !== state(hass, this.config.vacuum)) {
      this.changedAt = Date.now();
      this.reacted();
      this.refresh();
    } else if (state(before, this.config.map) !== state(hass, this.config.map)) this.refresh();
  }

  connectedCallback(): void {
    document.addEventListener("visibilitychange", this.refresh);
    this.refresh();
  }
  disconnectedCallback(): void {
    document.removeEventListener("visibilitychange", this.refresh);
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.land?.();
    this.request?.abort(CANCELLED);
    this.unlisten();
    this.fingers.clear();
    clearTimeout(this.saving);
    this.disarm();
  }
  getCardSize(): number { return 8; }
  getGridOptions() { return { columns: "full", min_columns: 6 }; }

  /** Looks for a new map now, then keeps looking for as long as the card is visible. */
  private refresh = async (): Promise<void> => {
    clearTimeout(this.timer);
    if (!this._hass || !this.config || !this.isConnected) return;
    if (document.hidden) return this.unlisten();
    this.listen();
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    const before = this.map;
    try {
      await this.load(this.config.map);
    } catch (error) {
      if (error !== CANCELLED) this.problem(`Map: ${reason(error)}`);
    } finally {
      this.loading = false;
    }
    if (!this.isConnected) return;
    // "Starts tomorrow" becomes "today" without anything changing in Home Assistant.
    this.updateControls();
    const state = this._hass.states[this.config.vacuum]?.state;
    const moving = state === "cleaning" || state === "returning" || Date.now() - this.changedAt < SETTLE;
    if (this.map !== before) this.tries = [];
    const poll = (this.config.poll_seconds ?? 1) * POLL_MOVING;
    const wait = this.tries.shift() ?? (!moving ? POLL_IDLE : Date.now() - this.heardAt < POLL_WITH_PUSH ? POLL_WITH_PUSH : poll);
    this.timer = window.setTimeout(this.refresh, this.again ? 0 : wait);
    this.again = false;
  };

  private listen(): void {
    const topic = this.config.topic && `${this.config.topic}/MapData/map-data`, connection = this._hass!.connection;
    if (topic && topic === this.listening?.topic) return;
    this.unlisten();
    if (!topic || !connection || !this._hass!.user?.is_admin) return;
    const mine = (this.listening = { topic });
    connection.subscribeMessage((message) => {
      if (this.listening !== mine) return;
      // A retained message is an old one, and no proof that new ones will follow.
      if (message.retain) return;
      this.heardAt = Date.now();
      const [first, ...rest] = AFTER_SIGNAL;
      this.tries = rest;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(this.refresh, first);
    }, { type: "mqtt/subscribe", topic }).then(
      (stop) => { if (this.listening === mine) this.stopListening = stop; else stop(); },
      () => { /* Not allowed or no MQTT: keep polling. */ },
    );
  }

  private unlisten(): void {
    this.stopListening?.();
    this.stopListening = this.listening = undefined;
    this.tries = [];
    this.heardAt = 0;
  }

  private async load(id: string): Promise<void> {
    const camera = this._hass!.states[id];
    if (!camera) return this.problem(`Can't find ${id}`);
    if (camera.state === "unavailable") return this.problem("The robot is offline");
    const path = camera.attributes.entity_picture as string;
    const request = (this.request = new AbortController());
    const timeout = window.setTimeout(() => request.abort(new Error("Home Assistant took too long to answer")), FETCH_TIMEOUT);
    let buffer: ArrayBuffer;
    try {
      const response = await fetch(this._hass!.hassUrl?.(path) ?? path, { cache: "no-store", signal: request.signal });
      if (!response.ok) throw new Error(`Home Assistant answered ${response.status}`);
      buffer = await response.arrayBuffer();
    } finally {
      clearTimeout(timeout);
    }
    const data = new Uint8Array(buffer);
    let known = cache.get(id);
    if (!known || !same(known.data, data)) {
      known = { data, map: buildMap(await decodePayload(buffer)) };
      cache.set(id, known);
    }
    if (id !== this.config.map) return;
    if (this.map !== known.map) this.show(known.map);
    if (!this._hass!.states[this.config.vacuum]) this.problem(`Can't find ${this.config.vacuum}`);
    else if (this.failed) {
      this.failed = false;
      this.hint();
    }
  }

  private problem(text: string): void {
    this.failed = true;
    this.say(text);
  }

  private show(map: MapModel): void {
    const old = this.map;
    this.map = map;
    if (old && old !== map && !sameHome(old, map)) {
      if (this.selected.size || this.zones.length || this.target) this.say("The robot switched maps, so your selection was cleared.");
      this.selected.clear();
      this.zones = [];
      this.draft = this.target = undefined;
    } else if (old && old !== map) {
      // Picks are in grid cells; keep them in place when the map grows.
      const dx = old.left - map.left, dy = old.top - map.top;
      if (dx || dy) {
        const move = ([a, b, c, d]: Zone): Zone => [a + dx, b + dy, c + dx, d + dy];
        this.zones = this.zones.map(move);
        if (this.draft) this.draft = move(this.draft);
        if (this.target) this.target = [this.target[0] + dx, this.target[1] + dy];
      } else if (old.width === map.width && old.height === map.height && same(old.cells, map.cells) && JSON.stringify(old.rooms) === JSON.stringify(map.rooms)) {
        // Only the robot moved: leave the rooms alone.
        return this.drawOverlay();
      }
    }
    if (old && old !== map) for (const room of old.rooms) if (!stillThere(old, room, map)) this.selected.delete(room.id);
    this.area.style.aspectRatio = `${map.width} / ${map.height}`;
    this.area.style.maxWidth = `calc(80vh * ${map.width / map.height})`;
    this.drawRooms();
    this.drawOverlay();
    this.drawPicks();
    this.drawLabels();
    this.updateControls();
  }

  /** Event position as a fraction of the map box. */
  private at(event: MouseEvent): [number, number] {
    const box = this.area.getBoundingClientRect();
    return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
  }

  private toCell(position: [number, number]): [number, number] {
    const [x, y] = toMap(this.view, position);
    return [x * (this.map?.width ?? 0), y * (this.map?.height ?? 0)];
  }

  private look(view: View): void {
    this.view = clamp(view);
    const { k, x, y } = this.view;
    this.stage.style.transform = k === 1 ? "" : `translate(${x * 100}%, ${y * 100}%) scale(${k})`;
    this.stage.style.setProperty("--zoom", String(k));
    this.updateControls();
  }

  private press(event: PointerEvent): void {
    if (event.button) return;
    if (!this.fingers.size) this.dragged = false;
    if (event.target === this.reset) return;
    const position = this.at(event);
    if (!this.fingers.size) this.pressedAt = position;
    this.fingers.set(event.pointerId, position);
    if (this.fingers.size === 2) {
      this.dragged = true;
      this.draft = undefined;
      this.drawPicks();
      for (const id of this.fingers.keys()) this.area.setPointerCapture(id);
    }
  }

  private move(event: PointerEvent): void {
    const before = this.fingers.get(event.pointerId);
    if (!before || !this.map) return;
    // Let go outside the map, where we could not see it.
    if (event.pointerType !== "touch" && !event.buttons) return this.release(event, false);
    const now = this.at(event);
    if (this.fingers.size === 2) {
      const other = [...this.fingers].find(([id]) => id !== event.pointerId)![1];
      const { width, height } = this.area.getBoundingClientRect();
      const apart = (p: [number, number]) => Math.max(1, Math.hypot((p[0] - other[0]) * width, (p[1] - other[1]) * height));
      const middle = (p: [number, number]): [number, number] => [(p[0] + other[0]) / 2, (p[1] + other[1]) / 2];
      this.fingers.set(event.pointerId, now);
      this.look(zoom(this.view, apart(now) / apart(before), middle(before), middle(now)));
      return;
    }
    if (this.fingers.size > 2) return;
    if (!this.dragged) {
      const { width, height } = this.area.getBoundingClientRect();
      if (Math.hypot((now[0] - this.pressedAt[0]) * width, (now[1] - this.pressedAt[1]) * height) < 8) return;
      this.dragged = true;
      this.area.setPointerCapture(event.pointerId);
      if (this.drawing) this.draft = [...this.toCell(this.pressedAt), ...this.toCell(this.pressedAt)];
    }
    this.fingers.set(event.pointerId, now);
    if (this.draft) {
      this.draft = [this.draft[0], this.draft[1], ...this.toCell(now)];
      this.drawPicks();
    } else if (this.view.k > 1) {
      this.look({ k: this.view.k, x: this.view.x + now[0] - before[0], y: this.view.y + now[1] - before[1] });
    }
  }

  private release(event: PointerEvent, finished: boolean): void {
    if (!this.fingers.delete(event.pointerId) || !this.draft || !this.map) return;
    const zone = normalize(this.draft, this.map);
    this.draft = undefined;
    // Ignore slips: a zone must be at least 20 cm each way.
    const least = 20 / this.map.pixelSize;
    if (finished && zone[2] - zone[0] >= least && zone[3] - zone[1] >= least) {
      this.zones.push(zone);
      this.drawing = false;
      this.hint();
    }
    this.drawPicks();
    this.updateControls();
  }

  private tap([x, y]: [number, number]): void {
    if (!this.map) return;
    const room = roomAt(this.map, x, y);
    if (this.tool === "rooms") {
      if (room) this.toggle(room.id);
    } else if (this.tool === "goto") {
      if (reachable(this.map, x, y)) this.target = [x, y];
    } else {
      const hit = this.zones.findLastIndex((z) => x >= z[0] && x <= z[2] && y >= z[1] && y <= z[3]);
      if (hit >= 0) this.zones.splice(hit, 1);
    }
    this.drawPicks();
    this.updateControls();
  }

  private pick(tool: Tool): void {
    this.tool = tool;
    this.clearPicks();
    this.drawing = tool === "zones";
    this.hint();
    this.updateControls();
  }

  private hint(): void {
    this.say(
      this.tool === "goto" ? "Tap where the robot should go."
      : this.tool === "rooms" ? ""
      : this.drawing ? "Drag on the map to draw a zone."
      : this.zones.length ? "Tap a zone to remove it." : "",
    );
  }

  private clearPicks(): void {
    this.selected.clear();
    this.zones = [];
    this.draft = this.target = undefined;
    this.drawing = false;
    this.disarm();
    if (this.map) this.show(this.map);
    else this.updateControls();
  }

  private drawPicks(): void {
    const map = this.map;
    if (!map) return;
    this.picks.setAttribute("viewBox", `0 0 ${map.width} ${map.height}`);
    const node = (tag: string, attributes: Record<string, string | number>) => {
      const made = document.createElementNS(SVG, tag);
      for (const name in attributes) made.setAttribute(name, String(attributes[name]));
      return made;
    };
    const zones = this.draft ? [...this.zones, normalize(this.draft, map)] : this.zones;
    this.picks.replaceChildren(...zones.map(([x1, y1, x2, y2]) => node("rect", { class: "zone", x: x1, y: y1, width: x2 - x1, height: y2 - y1 })));
    if (this.target) this.picks.append(node("circle", { class: "pin", cx: this.target[0], cy: this.target[1], r: 3 }));
  }

  private drawRooms(): void {
    const { width, height, cells, rooms } = this.map!;
    const colors = this.config.colors?.length ? this.config.colors : COLORS;
    const palette = new Uint32Array(256);
    palette[FLOOR] = rgba("#55595f");
    palette[WALL] = rgba("#bec4cc");
    rooms.forEach((room, n) => {
      const shade = this.selected.size === 0 ? 1 : this.selected.has(room.id) ? 1.25 : 0.5;
      palette[FIRST_ROOM + n] = rgba(colors[n % colors.length], shade);
    });
    const image = new ImageData(width, height), out = new Uint32Array(image.data.buffer);
    for (let i = 0; i < cells.length; i++) out[i] = palette[cells[i]];
    this.canvas.width = width;
    this.canvas.height = height;
    this.canvas.getContext("2d")!.putImageData(image, 0, 0);
  }

  private drawOverlay(): void {
    const map = this.map!;
    this.overlay.setAttribute("viewBox", `0 0 ${map.width} ${map.height}`);
    this.overlay.replaceChildren();
    const add = (tag: string, attributes: Record<string, string | number>) => {
      const node = document.createElementNS(SVG, tag);
      for (const name in attributes) node.setAttribute(name, String(attributes[name]));
      this.overlay.append(node);
    };
    const each = (type: string, draw: (points: number[], angle: number) => void) => {
      for (const e of map.entities) if (e.type === type && e.points.length > 1) draw(e.points, e.metaData?.angle ?? 0);
    };
    for (const type of ["no_go_area", "no_mop_area", "active_zone"]) each(type, (p) => add("polygon", { class: `area ${type}`, points: this.line(p) }));
    each("virtual_wall", (p) => add("polyline", { class: "area", points: this.line(p) }));
    const paths = map.entities.filter((e) => e.type === "path" && e.points.length > 1);
    const latest = paths.pop()?.points ?? [];
    for (const path of paths) add("polyline", { class: "path", points: this.line(path.points) });
    for (const line of [this.trail, this.tail]) line.setAttribute("class", "path");
    this.overlay.append(this.trail, this.tail);
    each("charger_location", (p) => {
      const [x, y] = toGrid(map, p[0], p[1]);
      // The disc is wider than the robot, so a ring still shows when it is parked on top.
      add("circle", { cx: x, cy: y, r: 4.8, fill: "#2b9a5b", stroke: "#fff", "stroke-width": 0.5 });
      add("path", { class: "dock", transform: `translate(${x} ${y})`, d: "M0-3.1 3.2-.2H2.2V2.4H.7V.6H-.7V2.4H-2.2V-.2H-3.2Z", fill: "#fff" });
    });
    each("go_to_target", (p) => {
      const [x, y] = toGrid(map, p[0], p[1]);
      add("circle", { cx: x, cy: y, r: 2, fill: "#fff", stroke: "#e5484d" });
    });
    const robot = map.entities.find((e) => e.type === "robot_position" && e.points.length > 1);
    if (robot && !this.robot.childNodes.length) {
      add("circle", { r: 3.5, fill: "#f5f5f5", stroke: "#333", "stroke-width": 0.4 });
      this.robot.append(this.overlay.lastChild!);
      add("path", { d: "M0-2.6 1.3-.6H-1.3Z", fill: "#333" });
      this.robot.append(this.overlay.lastChild!);
    }
    if (robot) this.overlay.append(this.robot);
    this.glide(latest, robot && { x: robot.points[0], y: robot.points[1], angle: robot.metaData?.angle ?? 0 });
  }

  /** Moves the robot on from where it is drawn now, with its path growing behind it. */
  private glide(path: number[], to?: Pose): void {
    cancelAnimationFrame(this.frame);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const journey = to && this.pose && !still ? plan(this.pose, this.path, path, to) : undefined;
    this.land = () => {
      this.land = undefined;
      this.pose = to;
      this.path = path;
      this.trail.setAttribute("points", this.line(path));
      this.tail.setAttribute("points", "");
      this.place();
    };
    if (!journey) return this.land();
    // Long paths are slow to write out, so only the new end is redrawn for every frame.
    const { before } = journey, drawn = Math.max(0, before.length - 2);
    this.trail.setAttribute("points", this.line(before));
    const start = performance.now();
    const step = (now: number, j: Journey = journey) => {
      const t = Math.max(0, (now - start) / GLIDE);
      if (t >= 1) return this.land?.();
      ({ pose: this.pose, path: this.path } = travel(j, t));
      this.tail.setAttribute("points", this.line(this.path.slice(drawn)));
      this.place();
      this.frame = requestAnimationFrame((time) => step(time));
    };
    step(start);
  }

  /** Robot coordinates as SVG points. */
  private line(raw: number[]): string {
    const list: string[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) list.push(toGrid(this.map!, raw[i], raw[i + 1]).map((n) => n.toFixed(1)).join());
    return list.join(" ");
  }

  private place(): void {
    if (!this.pose) return;
    const [x, y] = toGrid(this.map!, this.pose.x, this.pose.y);
    this.robot.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${this.pose.angle.toFixed(1)})`);
  }

  private drawLabels(): void {
    const map = this.map!;
    this.labels.replaceChildren(...map.rooms.map((room) => {
      const label = el("button", "label");
      label.textContent = room.name;
      label.style.left = `${(room.x / map.width) * 100}%`;
      label.style.top = `${(room.y / map.height) * 100}%`;
      label.setAttribute("aria-pressed", String(this.selected.has(room.id)));
      label.addEventListener("click", (event) => { event.stopPropagation(); this.toggle(room.id); });
      return label;
    }));
  }

  private toggle(id: string): void {
    // Re-adding moves a room to the end, so the set keeps the cleaning order.
    if (!this.selected.delete(id)) this.selected.add(id);
    this.disarm();
    this.drawRooms();
    [...this.labels.children].forEach((label, n) => label.setAttribute("aria-pressed", String(this.selected.has(this.map!.rooms[n].id))));
    this.updateControls();
  }

  private updateControls(): void {
    if (!this.config) return;
    const vacuum = this._hass?.states[this.config.vacuum];
    const features = vacuum?.attributes.supported_features ?? 0;
    const state = this.state;
    if (this.shown === "cleaning" && state !== "cleaning") this.stoppedAt = performance.now();
    this.shown = state;
    const rooms = this.tool === "rooms", going = this.tool === "goto";
    const count = rooms ? this.selected.size : going ? Number(!!this.target) : this.zones.length;
    const busy = state === "cleaning" || state === "paused";
    this.main.textContent =
      state === "cleaning" ? "Pause" : state === "paused" ? "Resume"
      : this.waiting ? "Starting…"
      : going ? "Go here"
      : count || !rooms ? `Clean ${count || ""} ${rooms ? "room" : "zone"}${count === 1 ? "" : "s"}`.replace("  ", " ")
      : this.armed ? "Tap again to clean everything" : "Clean everything";
    const needed = state === "cleaning" ? FEATURE.PAUSE : FEATURE.START;
    this.main.disabled = this.sending || (!!this.waiting && !busy) || state === "unavailable" || (busy || (rooms && !count) ? !(features & needed) : !count);
    this.repeat.textContent = `×${this.passes}`;
    this.repeat.setAttribute("aria-label", `Cleaning passes: ${this.passes}`);
    this.repeat.hidden = !count || busy || going || this.maxPasses < 2;
    const { topic, hide_zones, hide_goto } = this.config;
    this.tools.hidden = !topic || (!!hide_zones && !!hide_goto);
    ([...this.tools.children] as HTMLElement[]).forEach((button, n) => {
      const tool = TOOLS[n][0];
      button.setAttribute("aria-pressed", String(tool === this.tool));
      button.hidden = (tool === "zones" && !!hide_zones) || (tool === "goto" && !!hide_goto);
      if (tool === "rooms") button.textContent = this.map && !this.map.rooms.length ? "Everything" : TOOLS[n][1];
    });
    this.area.className = `map ${this.tool}${this.drawing || this.view.k > 1 ? " grab" : ""}`;
    this.draw.hidden = this.tool !== "zones" || (!this.drawing && this.zones.length >= MAX_ZONES);
    this.draw.textContent = this.drawing ? "Stop drawing" : "+ Add zone";
    this.reset.hidden = this.view.k === 1;
    this.updateLater(busy);
    this.updateMode(busy);
    this.home.hidden = !(features & FEATURE.HOME);
    this.home.disabled = this.sending || state === "docked" || state === "returning" || state === "unavailable";
  }

  private updateMode(busy: boolean): void {
    const entity = this.config.mode ? this._hass?.states[this.config.mode] : undefined;
    const options: string[] = entity?.attributes.options ?? [];
    this.mode.hidden = options.length < 2;
    this.mode.disabled = busy || this.sending;
    if (options.join() !== [...this.mode.options].map((o) => o.value).join()) {
      this.mode.replaceChildren(...options.map((value) => {
        const words = value.replaceAll("_", " ");
        return new Option(words.charAt(0).toUpperCase() + words.slice(1), value);
      }));
    }
    if (entity) this.mode.value = entity.state;
  }

  private disarm(): void {
    clearTimeout(this.armed);
    this.armed = 0;
  }

  private run(): void {
    const state = this.state;
    if (state === "cleaning") return void this.vacuum("pause");
    // That tap was meant for "Pause", which was there a moment ago.
    if (performance.now() - this.stoppedAt < CONFIRM_AFTER) return;
    if (state === "paused") return void this.vacuum("start");
    const map = this.map;
    if (this.tool === "rooms" && !this.selected.size) {
      // A full clean is a lot to start by accident, so it takes a second tap.
      if (this.armed) {
        if (performance.now() - this.armedAt < CONFIRM_AFTER) return;
        this.disarm();
        return void this.begin(() => this.vacuum("start"));
      }
      this.armedAt = performance.now();
      this.armed = window.setTimeout(() => { this.armed = 0; this.updateControls(); }, 4000);
      return this.updateControls();
    }
    if (!this.config.topic) return this.say("Set 'topic' in the card's settings to clean single rooms, e.g. valetudo/MyRobot");
    if (!map) return;
    const [path, payload] =
      this.tool === "rooms" ? cleanRooms([...this.selected], this.passes)
      : this.tool === "zones" ? cleanZones(map, this.zones, this.passes)
      : goTo(map, ...this.target!);
    void this.begin(() => this.call("mqtt", "publish", { topic: `${this.config.topic}/${path}`, payload: JSON.stringify(payload) }), true);
  }

  /**
   * Starts a job, then blocks the button until the robot reacts. It would otherwise already say
   * "Clean everything" while an impatient second tap is on its way.
   */
  private async begin(request: () => Promise<boolean>, mqtt = false): Promise<void> {
    const { config, state } = this;
    if (!(await request()) || config !== this.config) return;
    if (state === this.state) {
      clearTimeout(this.waiting);
      this.waiting = window.setTimeout(() => {
        this.waiting = 0;
        this.ignored = true;
        this.say(`No reaction from the robot yet.${mqtt ? " Check 'topic' in the card's settings, and that the robot supports this." : ""}`);
        this.updateControls();
      }, REACT);
    }
    this.clearPicks();
  }

  private reacted(): void {
    clearTimeout(this.waiting);
    this.waiting = 0;
    if (this.ignored) this.hint();
    this.ignored = false;
    this.updateControls();
  }

  private vacuum(service: string) { return this.call("vacuum", service, { entity_id: this.config.vacuum }); }

  private async call(domain: string, service: string, data: object): Promise<boolean> {
    this.sending = true;
    this.updateControls();
    try {
      await this._hass!.callService(domain, service, data);
      this.say("");
      return true;
    } catch (error) {
      this.say(`That didn't work: ${reason(error)}`);
      return false;
    } finally {
      this.sending = false;
      this.updateControls();
    }
  }

  private say(text: string): void { this.message.textContent = text; }
}

const TAG = "valetudo-interactive-map-card";
if (!customElements.get(TAG)) {
  customElements.define(TAG, ValetudoInteractiveMapCard);
  const w = window as unknown as { customCards?: object[] };
  (w.customCards ??= []).push({ type: TAG, name: "Valetudo Interactive Map", description: "Tap rooms on the Valetudo map to clean them" });
}
