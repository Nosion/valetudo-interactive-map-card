import { floorplan, toPng } from "./floorplan.ts";
import type { RawMap } from "../src/map.ts";

const picture = (map: RawMap) => `data:image/png;base64,${toPng(map).toString("base64")}`;
const drive = (x: number, y: number): RawMap => ({
  ...floorplan,
  entities: floorplan.entities.map((e) => (e.type === "robot_position" ? { ...e, points: [x, y] } : e.type === "path" ? { ...e, points: [...e.points, x, y] } : e)),
});
const pictures = {
  start: picture(floorplan),
  // The same flat after the robot has driven on.
  docked: picture(drive(560, 900)),
  // Another floor that happens to use the same room ids elsewhere.
  upstairs: picture({ ...floorplan, layers: floorplan.layers.map((l, n, all) => (l.type === "segment" ? { ...l, compressedPixels: all[(n + 1) % 4].compressedPixels } : l)) }),
  floorOnly: picture({ ...floorplan, layers: floorplan.layers.map((l) => (l.type === "segment" ? { ...l, type: "floor", metaData: {} } : l)) }),
  broken: picture({ ...floorplan, layers: [{ type: "floor", metaData: {}, compressedPixels: [0, 0, 1, 4e6, 4e6, 1] }] }),
};

/** A page with the card, an invented flat and a fake Home Assistant. */
export const page = (card: string, map = floorplan) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>body{margin:12px;background:#111;--primary-text-color:#eee;--secondary-text-color:#aaa;--secondary-background-color:#333}ha-card{display:block;background:#1c1c1c;border-radius:12px}</style>
<script type="module">${card}</script>
<script type="module">
window.pictures = ${JSON.stringify({ ...pictures, start: picture(map) })};
const config = { vacuum: "vacuum.demo", map: "camera.demo_map_data", topic: "valetudo/Demo", mode: "select.demo_mode" };
window.fake = (state) => ({ user: { is_admin: window.admin }, connection: window.connection, states: {
  "vacuum.demo": { state, attributes: { supported_features: 8220 } },
  "select.demo_mode": { state: "mop", attributes: { options: ["vacuum", "mop", "vacuum_and_mop"] } },
  ...window.waiting,
  "camera.demo_map_data": { state: "idle", attributes: window.camera } },
  callService: async (...call) => { window.calls.push(call); } });
window.setup = (extra = {}, picture = "start", admin = false) => {
  document.querySelector("valetudo-interactive-map-card")?.remove();
  window.calls = [];
  window.admin = admin;
  window.live = 0;
  window.waiting = {};
  window.connection = { subscribeMessage: async (callback, message) => { window.live++; window.signal = callback; window.subscribed = message; return () => { window.live--; }; } };
  window.camera = { entity_picture: window.pictures[picture] };
  window.card = document.createElement("valetudo-interactive-map-card");
  card.setConfig({ ...config, ...extra });
  card.hass = window.fake("docked");
  document.body.prepend(card);
};
window.config = config;
setup({}, "start", true);
window.ready = true;
</script>`;
