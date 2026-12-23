import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { findBrowser, open, type Point } from "./browser.ts";
import { page } from "./page.ts";

const browser = findBrowser();
const skip = browser ? false : "no Chromium found; set CHROME to its path";
let b: Awaited<ReturnType<typeof open>>;

before(async () => {
  if (!browser) return;
  const { outputFiles } = await build({ entryPoints: [process.env.CARD ?? "src/card.ts"], bundle: true, format: "esm", target: "es2022", write: false });
  b = await open(browser, page(outputFiles[0].text));
});
after(() => b?.close());

const $ = (selector: string) => `card.shadowRoot.querySelector(${JSON.stringify(selector)})`;
const setup = async (config: object = {}, picture = "start", admin = false) => {
  await b.run(`setup(${JSON.stringify(config)}, ${JSON.stringify(picture)}, ${admin})`);
  await b.until(`${$("canvas")}.width > 0 && ${$("svg g")}`);
  await b.wait(80);
};
const click = (selector: string) => b.run(`${$(selector)}.click()`);
const text = (selector: string): Promise<string> => b.run(`${$(selector)}.textContent`);
const state = (name: string) => b.run(`card.hass = fake(${JSON.stringify(name)})`);
const calls = (): Promise<[string, string, any][]> => b.run("calls");
const robot = (): Promise<string> => b.run(`${$("svg g")}.getAttribute("transform")`);
const zoomed = (): Promise<boolean> => b.run(`${$(".stage")}.style.transform !== ""`);
const TOOL = { zones: ".tools button:nth-child(2)", goto: ".tools button:nth-child(3)" };
/** Room labels, in map order: Living room, Kitchen, Hall, Study. */
const room = (n: number) => click(`.label:nth-child(${n})`);

/** A fraction of the map as a point on the page. */
const at = async (x: number, y: number): Promise<Point> => {
  const [left, top, width, height] = await b.run(`(() => { const r = ${$(".map")}.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
  return [left + width * x, top + height * y];
};
const tap = async (x: number, y: number) => {
  await b.touch("touchStart", [await at(x, y)]);
  await b.touch("touchEnd", []);
  await b.wait(80);
};
const pinch = async () => {
  for (const [n, spread] of [0.1, 0.15, 0.2, 0.25].entries())
    await b.touch(n ? "touchMove" : "touchStart", [await at(0.5 - spread, 0.5), await at(0.5 + spread, 0.5)]);
  await b.touch("touchEnd", []);
  await b.wait(80);
};

test("rooms are cleaned in the order they were tapped", { skip }, async () => {
  await setup();
  await room(4); await room(2); await click(".bar button:nth-child(2)"); await click(".main");
  const [[domain, service, data]] = await calls();
  assert.deepEqual([domain, service, data.topic], ["mqtt", "publish", "valetudo/Demo/MapSegmentationCapability/clean/set"]);
  assert.deepEqual(JSON.parse(data.payload), { segment_ids: ["4", "2"], iterations: 2, customOrder: true });
});
test("the dock is drawn as a house where the map says it is", { skip }, async () => {
  await setup();
  const [dock, map] = await b.run(`[${$(".dock")}, ${$(".map")}].map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width]; })`);
  assert.ok(dock[2] > 5 && dock[0] < map[0] && dock[1] > map[1], "bottom left in the invented flat");
});
test("impatient taps after a room clean start nothing else", { skip }, async () => {
  await setup();
  await room(1); await click(".main"); await b.wait(100);
  for (let i = 0; i < 3; i++) { await click(".main"); await b.wait(600); }
  assert.equal((await calls()).length, 1);
  await state("cleaning");
  assert.equal(await text(".main"), "Pause");
});
test("a full clean needs a second tap, and a double-tap doesn't count", { skip }, async () => {
  await setup();
  await click(".main"); await click(".main");
  assert.deepEqual(await calls(), []);
  await b.wait(600); await click(".main"); await b.wait(50);
  assert.deepEqual((await calls()).map((c) => c[1]), ["start"]);
});
test("says so when the robot doesn't react, and allows another try", { skip }, async () => {
  await setup();
  await b.run("window.slow = setTimeout; window.setTimeout = (f, ms) => slow(f, ms / 50)");
  try {
    await room(1); await click(".main"); await b.wait(400);
  } finally { await b.run("window.setTimeout = slow"); }
  assert.match(await text(".message"), /No reaction.*topic/);
  assert.equal(await b.run(`${$(".main")}.disabled`), false);
  await state("cleaning");
  assert.equal(await text(".message"), "");
});
test("go to works on a map without rooms", { skip }, async () => {
  await setup({}, "floorOnly");
  assert.equal(await text(".tools button"), "Everything");
  await click(TOOL.goto); await tap(0.25, 0.25); await click(".main");
  assert.match((await calls())[0][2].topic, /GoToLocationCapability/);
});
test("tools the robot lacks can be hidden", { skip }, async () => {
  await setup({ hide_zones: true });
  assert.equal(await b.run(`${$(TOOL.zones)}.hidden`), true);
  await setup({ hide_zones: true, hide_goto: true });
  assert.equal(await b.run(`${$(".tools")}.hidden`), true);
});
test("one tap on 'Show all' is enough after a pinch", { skip }, async () => {
  await setup(); await pinch();
  assert.equal(await zoomed(), true);
  const [x, y] = await b.run(`(() => { const r = ${$(".reset")}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await b.touch("touchStart", [[x, y]]); await b.touch("touchEnd", []); await b.wait(100);
  assert.equal(await zoomed(), false);
});
test("a download that hangs is given up", { skip }, async () => {
  await setup();
  await b.run("window.slow = setTimeout; window.real = fetch; window.hung = 0; window.setTimeout = (f, ms) => slow(f, ms / 20); window.fetch = (_, o) => new Promise((_, no) => { hung++; o?.signal?.addEventListener('abort', () => no(o.signal.reason)); })");
  try {
    await state("cleaning"); await b.wait(1200);
    assert.ok((await b.run("hung")) > 1, "it never tried again");
    assert.match(await text(".message"), /too long/);
  } finally { await b.run("window.setTimeout = slow; window.fetch = real"); }
  await b.run("camera.entity_picture = pictures.docked"); await state("docked");
  await b.until(`${$(".message")}.textContent === ""`, 4000);
});
test("no subscription is left behind when the card comes and goes quickly", { skip }, async () => {
  await setup({}, "start", true);
  assert.equal(await b.run("live"), 1);
  await b.run("card.remove(); connection.subscribeMessage = (f) => new Promise((ok) => setTimeout(() => { live++; ok(() => { live--; }); }, 100)); document.body.prepend(card); card.remove(); document.body.prepend(card)");
  await b.wait(400);
  assert.equal(await b.run("live"), 1);
  await b.run("card.remove()"); await b.wait(50);
  assert.equal(await b.run("live"), 0);
});
test("choosing another robot forgets the old picks", { skip }, async () => {
  await setup(); await room(2);
  await b.run('card.setConfig({ ...config, map: "camera.other", topic: "valetudo/Other" })');
  await click(".main"); await b.wait(50);
  assert.deepEqual(await calls(), []);
  assert.equal(await b.run(`${$("canvas")}.width`), 0);
});
test("switching to another floor clears the picks; driving on doesn't", { skip }, async () => {
  await setup(); await room(2);
  await b.run("camera.entity_picture = pictures.docked"); await state("idle"); await b.wait(300);
  assert.equal(await text(".main"), "Clean 1 room");
  await b.run("camera.entity_picture = pictures.upstairs"); await state("docked"); await b.wait(300);
  assert.equal(await text(".main"), "Clean everything");
  assert.match(await text(".message"), /switched maps/);
});
test("refuses settings that make no sense", { skip }, async () => {
  for (const wrong of ['poll_seconds: "2s"', "poll_seconds: 0", "max_passes: 0", "max_passes: 1.5"])
    assert.equal(await b.run(`(() => { try { document.createElement("valetudo-interactive-map-card").setConfig({ ...config, ${wrong} }); return "accepted"; } catch { return "refused"; } })()`), "refused", wrong);
});
test("a mouse button released outside the map doesn't keep drawing", { skip }, async () => {
  await setup(); await click(TOOL.zones);
  const [x, y] = await at(0, 0.5);
  await b.mouse("mouseMoved", [x + 2, y]);
  await b.mouse("mousePressed", [x + 2, y], 1);
  await b.mouse("mouseMoved", [x - 3, y], 1);
  await b.mouse("mouseReleased", [x - 3, y]);
  for (const step of [40, 90, 150]) await b.mouse("mouseMoved", [x + step, y + step]);
  await b.wait(80);
  assert.equal(await b.run(`card.shadowRoot.querySelectorAll(".zone").length`), 0);
});
test("the robot glides, and lands even if the card is taken away meanwhile", { skip }, async () => {
  await setup(); const start = await robot();
  await b.run("camera.entity_picture = pictures.docked"); await state("cleaning"); await b.wait(500);
  const midway = await robot();
  await b.run("card.remove(); document.body.prepend(card)"); await b.wait(100);
  const end = await robot();
  assert.ok(midway !== start && midway !== end, "it didn't glide");
  assert.match(end, /^translate\(16\.00 84\.00\)/);
});
test("the finished path is the whole path", { skip }, async () => {
  await setup(); await b.run("camera.entity_picture = pictures.docked"); await state("cleaning"); await b.wait(1500);
  const lines: string[] = await b.run(`[...card.shadowRoot.querySelectorAll("polyline.path")].map((l) => l.getAttribute("points")).filter(Boolean)`);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].split(" ").length, 6);
});
test("a mistyped vacuum is named; a damaged map is reported", { skip }, async () => {
  await setup({ vacuum: "vacuum.typo" });
  assert.match(await text(".message"), /Can't find vacuum\.typo/);
  await b.run('setup({}, "broken")'); await b.wait(300);
  assert.match(await text(".message"), /can't read/);
});
test("a zone is one drag, then swiping scrolls the page again", { skip }, async () => {
  await setup(); await click(TOOL.zones);
  assert.equal(await b.run(`getComputedStyle(${$(".map")}).touchAction`), "none");
  for (let i = 0; i <= 4; i++) await b.touch(i ? "touchMove" : "touchStart", [await at(0.2 + i / 10, 0.2 + i / 10)]);
  await b.touch("touchEnd", []); await b.wait(80);
  assert.equal(await text(".main"), "Clean 1 zone");
  assert.equal(await b.run(`getComputedStyle(${$(".map")}).touchAction`), "pan-y");
});
test("nothing in the page threw", { skip }, () => assert.deepEqual(b.errors, []));

const LATER = { later: { script: "script.later", enabled: "input_boolean.later", time: "input_datetime.later", rooms: "input_text.later", what: "input_select.later" } };
const hidden = (selector: string): Promise<boolean> => b.run(`${$(selector)}.hidden`);
const waiting = async (at: number, rooms: string, on = "on") => {
  await b.run(`waiting = ${JSON.stringify({
    "input_boolean.later": { state: on, attributes: {} }, "input_datetime.later": { state: "", attributes: { timestamp: at } },
    "input_text.later": { state: rooms, attributes: {} }, "input_select.later": { state: "Vacuum", attributes: {} } })}`);
  await state("docked");
};
const POSTPONE = ".bar button:nth-child(3)";

test("without the setting there is no trace of a delayed start", { skip }, async () => {
  await setup();
  assert.deepEqual([await hidden(POSTPONE), await hidden(".later"), await hidden(".waiting")], [true, true, true]);
  await setup({ later: { script: "script.later" } });
  assert.equal(await hidden(POSTPONE), true);
});
test("picked rooms can be cleaned in an hour", { skip }, async () => {
  await setup(LATER);
  await room(4); await room(2); await click(".bar button:nth-child(2)"); await click(POSTPONE);
  assert.equal(await text(".later span"), "Clean 2 rooms later:");
  const now = Date.now() / 1000;
  await click(".later button"); await b.wait(50);
  const all = await calls();
  assert.equal(all.length, 1);
  const [domain, service, { entity_id, variables: { at, ...rest } }] = all[0];
  assert.deepEqual([domain, service, entity_id, rest], ["script", "turn_on", "script.later", { rooms: ["4", "2"], passes: 2, mode: "mop" }]);
  assert.ok(at >= now + 3600 && at < now + 3661 && at % 60 === 0, `${at - now} s`);
  assert.equal(await hidden(".later"), true);
  assert.equal(await text(".main"), "Clean everything");
});
test("no rooms picked means all of them, by name", { skip }, async () => {
  await setup(LATER);
  await click(POSTPONE);
  assert.equal(await text(".later span"), "Clean everything later:");
  await b.run(`(() => { const i = ${$(".later input")}; i.value = "06:30"; i.dispatchEvent(new Event("input")); })()`);
  await click(".later input + button"); await b.wait(50);
  const { at, rooms } = (await calls())[0][2].variables;
  assert.equal(rooms.length, 4);
  assert.equal(new Date(at * 1000).toTimeString().slice(0, 5), "06:30");
  assert.ok(at * 1000 > Date.now());
});
test("passes that are no longer shown are not sent", { skip }, async () => {
  await setup(LATER);
  await room(2); await click(".bar button:nth-child(2)"); await room(2);
  await click(POSTPONE); await click(".later button"); await b.wait(50);
  assert.equal((await calls())[0][2].variables.passes, 1);
});
test("a map without rooms has nothing to plan", { skip }, async () => {
  await setup(LATER, "floorOnly");
  assert.equal(await hidden(POSTPONE), true);
});
test("a start that wasn't saved is reported", { skip }, async () => {
  await setup(LATER);
  await click(POSTPONE); await click(".later button");
  await b.until(`${$(".message")}.textContent.includes("wasn't saved")`, 6000);
});
test("the waiting start keeps up with the clock", { skip }, async () => {
  await setup(LATER);
  await waiting(Math.floor(Date.now() / 1000) + 3600, "2");
  assert.match(await text(".waiting span"), /^Starts/);
  await b.run(`window.realNow = Date.now; Date.now = () => realNow() + 7200e3; document.dispatchEvent(new Event("visibilitychange"))`);
  try { await b.until(`${$(".waiting span")}.textContent.startsWith("Missed the start")`); }
  finally { await b.run("Date.now = realNow"); }
});
test("a tap meant for 'Pause' doesn't start a job", { skip }, async () => {
  await setup(); await state("cleaning"); await room(2); await state("docked");
  await click(".main"); await b.wait(50);
  assert.deepEqual(await calls(), []);
  await b.wait(1000); await click(".main"); await b.wait(50);
  assert.equal((await calls()).length, 1);
});
test("suggests a map and a vacuum that belong together", { skip }, async () => {
  const suggest = (...ids: string[]) => b.run(`customElements.get("valetudo-interactive-map-card").getStubConfig({ states: Object.fromEntries(${JSON.stringify(ids)}.map((id) => [id, {}])) })`);
  assert.deepEqual(await suggest("vacuum.a", "vacuum.b", "camera.b_map_data"), { vacuum: "vacuum.b", map: "camera.b_map_data" });
  assert.deepEqual(await suggest("vacuum.a", "vacuum.b", "camera.c_map_data"), { vacuum: "", map: "camera.c_map_data" });
  assert.deepEqual(await suggest("vacuum.a", "camera.c_map_data"), { vacuum: "vacuum.a", map: "camera.c_map_data" });
});
test("a waiting start is shown and can be cancelled", { skip }, async () => {
  await setup(LATER);
  await waiting(Math.floor(Date.now() / 1000) + 3600, "2,4");
  assert.match(await text(".waiting span"), /^Starts (today|tomorrow) at \d\d:\d\d: Vacuum · Kitchen, Study$/);
  await click(".waiting button"); await b.wait(50);
  assert.deepEqual((await calls())[0], ["homeassistant", "turn_off", { entity_id: "input_boolean.later" }]);
  await waiting(Math.floor(Date.now() / 1000) + 3600, "1,2,3,4");
  assert.match(await text(".waiting span"), /everything$/);
  await waiting(Math.floor(Date.now() / 1000) - 300, "2");
  assert.match(await text(".waiting span"), /^Missed the start/);
  await waiting(0, "", "off");
  assert.equal(await hidden(".waiting"), true);
});
test("'Later' is only for rooms, and not while the robot is busy", { skip }, async () => {
  await setup(LATER);
  await click(POSTPONE);
  await click(TOOL.goto);
  assert.deepEqual([await hidden(POSTPONE), await hidden(".later")], [true, true]);
  await click(".tools button"); await state("cleaning");
  assert.equal(await hidden(POSTPONE), true);
});
