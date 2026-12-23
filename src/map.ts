export interface RawLayer {
  type: string;
  metaData: { segmentId?: string | number; name?: string; active?: boolean };
  compressedPixels?: number[];
  pixels?: number[];
}
export interface RawEntity {
  type: string;
  points: number[];
  metaData?: { angle?: number };
}
export interface RawMap {
  pixelSize: number;
  layers: RawLayer[];
  entities: RawEntity[];
}
export interface Room {
  id: string;
  name: string;
  active: boolean;
  /** Label position in grid cells: the point farthest from the room's edges. */
  x: number;
  y: number;
}
export interface MapModel {
  width: number;
  height: number;
  left: number;
  top: number;
  pixelSize: number;
  /** One byte per cell: 0 empty, 1 floor, 2 wall, 3 + n = rooms[n]. */
  cells: Uint8Array;
  rooms: Room[];
  entities: RawEntity[];
}

export const FLOOR = 1;
export const WALL = 2;
export const FIRST_ROOM = 3;
const MARGIN = 3;
/** 200 x 200 m at 5 cm per cell. Anything bigger is damaged data, not a home. */
const MAX_CELLS = 16_000_000;

function forEachRun(layer: RawLayer, visit: (x: number, y: number, length: number) => void): void {
  const runs = layer.compressedPixels;
  if (runs?.length) {
    for (let i = 0; i + 2 < runs.length; i += 3) visit(runs[i], runs[i + 1], runs[i + 2]);
    return;
  }
  const pixels = layer.pixels ?? [];
  for (let i = 0; i + 1 < pixels.length; i += 2) visit(pixels[i], pixels[i + 1], 1);
}

export function buildMap(raw: RawMap): MapModel {
  if (!Array.isArray(raw?.layers) || !(raw.pixelSize > 0)) throw new Error("The robot sent a map this card can't read");
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const layer of raw.layers) {
    forEachRun(layer, (x, y, length) => {
      if (x < left) left = x;
      if (y < top) top = y;
      if (x + length > right) right = x + length;
      if (y >= bottom) bottom = y + 1;
    });
  }
  if (left === Infinity) throw new Error("The robot has no map yet");
  left -= MARGIN; top -= MARGIN; right += MARGIN; bottom += MARGIN;

  const width = right - left, height = bottom - top;
  // Written this way round so that NaN is refused too.
  if (!(width > 0 && height > 0 && width * height <= MAX_CELLS)) throw new Error("The robot sent a map this card can't read");
  const cells = new Uint8Array(width * height);
  const paint = (layer: RawLayer, value: number) =>
    forEachRun(layer, (x, y, length) => {
      const start = (y - top) * width + x - left;
      cells.fill(value, start, start + length);
    });

  const rooms: Room[] = [];
  for (const layer of raw.layers) if (layer.type === "floor") paint(layer, FLOOR);
  for (const layer of raw.layers) {
    const id = layer.metaData?.segmentId;
    if (layer.type !== "segment" || id === undefined || rooms.length > 255 - FIRST_ROOM) continue;
    let size = 0;
    forEachRun(layer, (_x, _y, length) => { size += length; });
    if (!size) continue;
    paint(layer, FIRST_ROOM + rooms.length);
    rooms.push({ id: String(id), name: layer.metaData.name || `Room ${id}`, active: !!layer.metaData.active, x: 0, y: 0 });
  }
  for (const layer of raw.layers) if (layer.type === "wall") paint(layer, WALL);

  placeLabels(cells, width, height, rooms);
  return { width, height, left, top, pixelSize: raw.pixelSize, cells, rooms, entities: usable(raw.entities) };
}

function usable(entities: RawEntity[]): RawEntity[] {
  if (!Array.isArray(entities)) return [];
  return entities
    .filter((e) => Array.isArray(e?.points) && e.points.every(Number.isFinite))
    .map((e) => (e.metaData?.angle === undefined || Number.isFinite(e.metaData.angle) ? e : { ...e, metaData: {} }));
}

/** Two-pass distance transform, so labels land inside L-shaped rooms too. */
function placeLabels(cells: Uint8Array, width: number, height: number, rooms: Room[]): void {
  const distance = new Uint16Array(cells.length);
  for (let i = width + 1; i < cells.length; i++) {
    const c = cells[i];
    if (c < FIRST_ROOM) continue;
    distance[i] = 1 + Math.min(
      cells[i - 1] === c ? distance[i - 1] : 0,
      cells[i - width] === c ? distance[i - width] : 0,
      cells[i - width - 1] === c ? distance[i - width - 1] : 0,
      cells[i - width + 1] === c ? distance[i - width + 1] : 0,
    );
  }
  const best = new Uint16Array(rooms.length);
  const sumX = new Float64Array(rooms.length), sumY = new Float64Array(rooms.length), count = new Float64Array(rooms.length);
  for (let i = cells.length - width - 2; i >= 0; i--) {
    const c = cells[i];
    if (c < FIRST_ROOM) continue;
    const d = Math.min(
      distance[i],
      1 + (cells[i + 1] === c ? distance[i + 1] : 0),
      1 + (cells[i + width] === c ? distance[i + width] : 0),
      1 + (cells[i + width - 1] === c ? distance[i + width - 1] : 0),
      1 + (cells[i + width + 1] === c ? distance[i + width + 1] : 0),
    );
    distance[i] = d;
    const n = c - FIRST_ROOM;
    if (d > best[n]) best[n] = d;
    sumX[n] += i % width;
    sumY[n] += Math.floor(i / width);
    count[n]++;
  }
  // Long rooms have many equally roomy spots: take the one nearest the room's middle.
  const nearest = rooms.map(() => Infinity);
  for (let i = 0; i < cells.length; i++) {
    const n = cells[i] - FIRST_ROOM;
    if (n < 0 || distance[i] < best[n] * 0.9) continue;
    const x = i % width, y = Math.floor(i / width);
    const away = (x - sumX[n] / count[n]) ** 2 + (y - sumY[n] / count[n]) ** 2;
    if (away < nearest[n]) {
      nearest[n] = away;
      rooms[n].x = x + 0.5;
      rooms[n].y = y + 0.5;
    }
  }
}

/** The room at a grid position, forgiving taps that land on furniture or a wall. */
export function roomAt(map: MapModel, x: number, y: number, reach = 4): Room | undefined {
  const cx = Math.floor(x), cy = Math.floor(y);
  let found: Room | undefined, nearest = Infinity;
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const px = cx + dx, py = cy + dy, d = dx * dx + dy * dy;
      if (px < 0 || py < 0 || px >= map.width || py >= map.height || d >= nearest) continue;
      const c = map.cells[py * map.width + px];
      if (c >= FIRST_ROOM) { found = map.rooms[c - FIRST_ROOM]; nearest = d; }
    }
  }
  return found;
}

/** Whether the robot could be sent to this grid position. */
export function reachable(map: MapModel, x: number, y: number): boolean {
  const inside = x >= 0 && y >= 0 && x < map.width && y < map.height;
  return !!roomAt(map, x, y) || (inside && map.cells[Math.floor(y) * map.width + Math.floor(x)] === FLOOR);
}

/** Whether a room of the old map is still in the same place, under the same id, in the new one. */
export function stillThere(old: MapModel, room: Room, map: MapModel): boolean {
  const x = Math.floor(room.x) + old.left - map.left, y = Math.floor(room.y) + old.top - map.top;
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  return map.rooms[map.cells[y * map.width + x] - FIRST_ROOM]?.id === room.id;
}

/** False when the robot switched to another stored map, say another floor. */
export function sameHome(old: MapModel, map: MapModel): boolean {
  if (old.pixelSize !== map.pixelSize) return false;
  if (!old.rooms.length) return sameFloor(old, map);
  return old.rooms.filter((room) => stillThere(old, room, map)).length * 2 >= old.rooms.length;
}

/** Without rooms to go by: nearly all of the old floor is still floor. */
function sameFloor(old: MapModel, map: MapModel): boolean {
  const isFloor = (c: number) => c === FLOOR || c >= FIRST_ROOM;
  let floor = 0, kept = 0;
  for (let i = 0; i < old.cells.length; i++) {
    if (!isFloor(old.cells[i])) continue;
    floor++;
    const x = (i % old.width) + old.left - map.left, y = Math.floor(i / old.width) + old.top - map.top;
    if (x >= 0 && y >= 0 && x < map.width && y < map.height && isFloor(map.cells[y * map.width + x])) kept++;
  }
  return kept >= floor * 0.8;
}

/** Robot coordinates (cm) to grid cells. */
export function toGrid(map: MapModel, x: number, y: number): [number, number] {
  return [x / map.pixelSize - map.left, y / map.pixelSize - map.top];
}
