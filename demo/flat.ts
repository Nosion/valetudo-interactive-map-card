import type { RawMap } from "../src/map.ts";

/** An invented flat for the demo and the README, with the ragged edges and gaps of a real robot map. */
const W = 200, H = 230, X = 14, Y = 18;
const cells = new Uint8Array(W * H);
const at = (x: number, y: number) => cells[(y + Y) * W + x + X];
const fill = (value: number, x: number, y: number, w: number, h: number) => {
  for (let i = 0; i < h; i++) cells.fill(value, (y + i + Y) * W + x + X, (y + i + Y) * W + x + X + w);
};

// The same "random" numbers every time, so that the picture only changes when this file does.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const names = ["Living room", "Kitchen", "Hall", "Bathroom", "Bedroom", "Study"];
fill(1, 0, 0, 99, 79); fill(1, 22, -9, 46, 9);
fill(2, 102, 0, 67, 79);
fill(3, 0, 82, 169, 20);
fill(4, 0, 105, 44, 44);
fill(5, 47, 105, 64, 92);
fill(6, 114, 105, 55, 74);
// Doorways belong to one of the two rooms.
fill(1, 40, 79, 17, 3); fill(2, 99, 44, 3, 17); fill(2, 128, 79, 16, 3);
fill(4, 16, 102, 14, 3); fill(5, 72, 102, 15, 3); fill(6, 130, 102, 15, 3);
// Furniture the robot can't get under: sofa, shelf, TV bench, kitchen units and island, bath, toilet, beds, wardrobe, desk.
for (const [x, y, w, h] of [
  [0, 14, 17, 44], [17, 14, 12, 15], [76, 0, 23, 7], [90, 12, 9, 28],
  [102, 0, 67, 12], [157, 12, 12, 34], [124, 28, 20, 11],
  [150, 82, 19, 6], [0, 131, 44, 18], [35, 105, 9, 12],
  [73, 150, 38, 34], [47, 105, 11, 36], [101, 141, 10, 8], [101, 185, 10, 8],
  [139, 105, 30, 0], [157, 118, 12, 36], [114, 165, 30, 14],
]) fill(0, x, y, w, h);
// Table and chair legs, a floor lamp, a plant.
for (const [x, y] of [[42, 30], [42, 44], [62, 30], [62, 44], [115, 54], [115, 68], [139, 54], [139, 68], [121, 50], [131, 50], [121, 72], [131, 72], [149, 128], [150, 138]]) fill(0, x, y, 2, 2);
fill(0, 4, 68, 6, 6); fill(0, 91, 69, 5, 6);

// Wear the edges down unevenly: a slow wave along each edge, with a little noise on top.
const worn = cells.slice();
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
  const i = y * W + x;
  if (!cells[i]) continue;
  const edge = [i - 1, i + 1, i - W, i + W].some((n) => !cells[n]);
  if (edge && random() < 0.28 + 0.24 * Math.sin(x / 5.3) * Math.cos(y / 6.1)) worn[i] = 0;
}
cells.set(worn);

// The robot sees walls where the floor stops, but misses bits of furniture.
const wall = new Uint8Array(W * H);
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
  const i = y * W + x;
  if (cells[i]) continue;
  let near = 0;
  for (const n of [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1]) if (cells[i + n]) near++;
  if (near && random() < (near > 1 ? 0.95 : 0.5)) wall[i] = 1;
}

const runs = (has: (i: number) => boolean) => {
  const pixels: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const from = x;
    while (x < W && has(y * W + x)) x++;
    if (x > from) pixels.push(from, y, x - from);
  }
  return pixels;
};

// Along the hall, into the living room, then back and forth between the furniture.
const path: [number, number][] = [[8, 92], [30, 91], [47, 90], [48, 76]];
const free = (x: number, y: number) => { for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) if (at(x + i, y + j) !== 1) return false; return true; };
let x = 48, right = true;
for (let y = 74; y > 33; y -= 4) {
  if (!free(x, y)) for (let d = 1; d < 40; d++) { if (free(x - d, y)) { x -= d; break; } if (free(x + d, y)) { x += d; break; } }
  let a = x, b = x;
  while (free(a - 1, y)) a--;
  while (free(b + 1, y)) b++;
  const [from, to] = right ? [a, b] : [b, a];
  path.push([from, y]);
  for (let s = from; Math.abs(s - to) > 12; s += right ? 9 : -9) path.push([s, y + (random() - 0.5) * 0.7]);
  path.push([to, y]);
  x = to;
  right = !right;
}
const cm = ([x, y]: [number, number]) => [Math.round((x + X) * 5), Math.round((y + Y) * 5)];
const last = path.at(-1)!;
const box = (x: number, y: number, w: number, h: number) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].flatMap((p) => cm(p as [number, number]));

export const flat: RawMap = {
  pixelSize: 5,
  layers: [
    ...names.map((name, n) => ({ type: "segment", metaData: { segmentId: String(n + 1), name, active: false }, compressedPixels: runs((i) => cells[i] === n + 1) })),
    { type: "wall", metaData: {}, compressedPixels: runs((i) => wall[i] === 1) },
  ],
  entities: [
    { type: "path", points: path.flatMap(cm) },
    { type: "charger_location", points: cm([5, 92]), metaData: { angle: 90 } },
    { type: "robot_position", points: cm(last), metaData: { angle: right ? 270 : 90 } },
    { type: "no_go_area", points: box(114, 105, 18, 20) },
  ],
};
