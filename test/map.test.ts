import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMap, FIRST_ROOM, roomAt, sameHome, toGrid } from "../src/map.ts";
import { cleanZones, goTo, normalize } from "../src/commands.ts";
import { clamp, HOME_VIEW, toMap, zoom } from "../src/view.ts";
import { plan, travel } from "../src/motion.ts";
import { decodePayload } from "../src/payload.ts";
import { floorplan, toPng } from "./floorplan.ts";

const map = buildMap(floorplan);
const bytes = (b: Buffer) => new Uint8Array(b).buffer;

test("reads the map hidden in the PNG", async () => {
  assert.deepEqual(await decodePayload(bytes(toPng(floorplan))), floorplan);
});
test("rejects other and truncated images", async () => {
  await assert.rejects(decodePayload(bytes(Buffer.from("not a png at all"))), /Not a Valetudo/);
  await assert.rejects(decodePayload(bytes(toPng(floorplan).subarray(0, 60))), /No Valetudo map data/);
});
test("finds every room by position", () => {
  for (const [x, y, name] of [[120, 120, "Living room"], [180, 120, "Kitchen"], [105, 200, "Hall"], [160, 190, "Study"]] as const)
    assert.equal(roomAt(map, x - map.left, y - map.top)?.name, name);
});
test("a tap on a wall picks the nearest room, far outside picks none", () => {
  assert.equal(roomAt(map, 202 - map.left, 120 - map.top)?.name, "Kitchen");
  assert.equal(roomAt(map, -50, -50), undefined);
});
test("labels sit inside their own room", () => {
  map.rooms.forEach((room, n) => assert.equal(map.cells[Math.floor(room.y) * map.width + Math.floor(room.x)], FIRST_ROOM + n, room.name));
});
test("robot coordinates land on the same grid as the rooms", () => {
  const [x, y] = toGrid(map, 560, 700);
  assert.equal(roomAt(map, x, y)?.name, "Living room");
});
test("supports uncompressed pixels and rejects an empty map", () => {
  const small = buildMap({ pixelSize: 5, entities: [], layers: [{ type: "segment", metaData: { segmentId: 7 }, pixels: [1, 1, 2, 1] }] });
  assert.deepEqual([small.rooms[0].id, small.rooms[0].name, small.width], ["7", "Room 7", 8]);
  assert.throws(() => buildMap({ pixelSize: 5, layers: [], entities: [] }), /no map yet/);
});
test("recognises another floor on maps without rooms", () => {
  const flat = (...pixels: number[]) => buildMap({ ...floorplan, layers: [{ type: "floor", metaData: {}, compressedPixels: pixels }] });
  const rows = (x: number, width: number, height: number) => Array.from({ length: height }, (_, y) => [x, 100 + y, width]).flat();
  const old = flat(...rows(100, 50, 50));
  assert.equal(sameHome(old, flat(...rows(98, 60, 70))), true, "a map that grew");
  assert.equal(sameHome(old, flat(...rows(130, 50, 50))), false, "another floor");
  assert.equal(sameHome(old, buildMap(floorplan)), true, "the same place, now with rooms");
});
test("a room without any floor is left out", () => {
  const empty = { type: "segment", metaData: { segmentId: "9", name: "Ghost", active: false }, compressedPixels: [] };
  const rooms = buildMap({ ...floorplan, layers: [empty, ...floorplan.layers] }).rooms;
  assert.deepEqual(rooms, map.rooms);
});
test("zones and go-to use robot coordinates", () => {
  const zone = normalize([10, 20, 5, 8], map);
  assert.deepEqual(zone, [5, 8, 10, 20]);
  assert.deepEqual(cleanZones(map, [zone], 2)[1], {
    zones: [{ points: { pA: { x: 505, y: 520 }, pB: { x: 530, y: 520 }, pC: { x: 530, y: 580 }, pD: { x: 505, y: 580 } } }],
    iterations: 2,
  });
  const [x, y] = toGrid(map, 560, 700);
  assert.deepEqual(goTo(map, x, y)[1], { coordinates: { x: 560, y: 700 } });
});
test("zooming keeps the point under the finger and never leaves the map", () => {
  const at: [number, number] = [0.3, 0.6], view = zoom(HOME_VIEW, 3, at);
  toMap(view, at).forEach((n, i) => assert.ok(Math.abs(n - at[i]) < 1e-9));
  assert.deepEqual(clamp({ k: 2, x: 5, y: -5 }), { k: 2, x: 0, y: -1 });
  assert.deepEqual(zoom(view, 0.01, at), HOME_VIEW);
});
test("the robot follows its new path instead of cutting corners", () => {
  const j = plan({ x: 0, y: 0, angle: 350 }, [0, 0], [0, 0, 100, 0, 100, 100], { x: 100, y: 100, angle: 10 })!;
  const half = travel(j, 0.5), late = travel(j, 0.75);
  assert.deepEqual([half.pose.x, half.pose.y, ((half.pose.angle % 360) + 360) % 360], [100, 0, 0]);
  assert.deepEqual([late.pose.x, late.pose.y, late.path], [100, 50, [0, 0, 100, 0, 100, 50]]);
  assert.deepEqual(travel(j, 1).path, [0, 0, 100, 0, 100, 100]);
});
test("a new map halfway through a glide continues from there", () => {
  const first = travel(plan({ x: 0, y: 0, angle: 0 }, [0, 0], [0, 0, 100, 0], { x: 100, y: 0, angle: 0 })!, 0.5);
  const next = plan(first.pose, first.path, [0, 0, 100, 0, 100, 50], { x: 100, y: 50, angle: 0 })!;
  assert.equal(next.length, 100);
  assert.deepEqual(travel(next, 0.5).path.slice(0, 4), [0, 0, 100, 0]);
});
test("a restarted path glides straight, a carried robot jumps", () => {
  assert.equal(plan({ x: 0, y: 0, angle: 0 }, [5, 5, 9, 9, 0, 0], [], { x: 30, y: 40, angle: 0 })!.length, 50);
  assert.equal(plan({ x: 0, y: 0, angle: 0 }, [], [], { x: 900, y: 0, angle: 0 }), undefined);
});
test("refuses damaged maps and skips damaged entities", () => {
  assert.throws(() => buildMap({} as never), /can't read/);
  assert.throws(() => buildMap({ ...floorplan, layers: [{ type: "floor", metaData: {}, compressedPixels: [0, 0, 1, 1e6, 1e6, 1] }] }), /can't read/);
  assert.throws(() => buildMap({ ...floorplan, layers: [{ type: "floor", metaData: {}, compressedPixels: [0, 0, NaN] }] }), /can't read/);
  assert.equal(buildMap({ ...floorplan, entities: [{ type: "path" } as never, { type: "path", points: [1, null as never] }, ...floorplan.entities] }).entities.length, floorplan.entities.length);
});
