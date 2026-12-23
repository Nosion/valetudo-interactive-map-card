import type { MapModel } from "./map.ts";

/** Two opposite corners in grid cells. */
export type Zone = [number, number, number, number];
export const MAX_ZONES = 4;

/** Grid cells to robot coordinates (cm). */
export function toRobot(map: MapModel, x: number, y: number): { x: number; y: number } {
  return { x: Math.round((x + map.left) * map.pixelSize), y: Math.round((y + map.top) * map.pixelSize) };
}

export function normalize([x1, y1, x2, y2]: Zone, map: MapModel): Zone {
  const inX = (n: number) => Math.min(map.width, Math.max(0, n)), inY = (n: number) => Math.min(map.height, Math.max(0, n));
  return [inX(Math.min(x1, x2)), inY(Math.min(y1, y2)), inX(Math.max(x1, x2)), inY(Math.max(y1, y2))];
}

export const cleanRooms = (ids: string[], iterations: number) =>
  ["MapSegmentationCapability/clean/set", { segment_ids: ids, iterations, customOrder: true }] as const;

export const cleanZones = (map: MapModel, zones: Zone[], iterations: number) =>
  ["ZoneCleaningCapability/start/set", {
    zones: zones.map(([x1, y1, x2, y2]) => ({
      points: { pA: toRobot(map, x1, y1), pB: toRobot(map, x2, y1), pC: toRobot(map, x2, y2), pD: toRobot(map, x1, y2) },
    })),
    iterations,
  }] as const;

export const goTo = (map: MapModel, x: number, y: number) =>
  ["GoToLocationCapability/go/set", { coordinates: toRobot(map, x, y) }] as const;
