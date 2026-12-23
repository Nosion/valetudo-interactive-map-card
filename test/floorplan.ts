import { deflateSync } from "node:zlib";
import type { RawMap } from "../src/map.ts";

const rect = (x: number, y: number, w: number, h: number) => Array.from({ length: h }, (_, i) => [x, y + i, w]).flat();
const room = (id: string, name: string, compressedPixels: number[]) => ({ type: "segment", metaData: { segmentId: id, name, active: false }, compressedPixels });

/** An invented flat, not anybody's home. */
export const floorplan: RawMap = {
  pixelSize: 5,
  layers: [
    room("1", "Living room", rect(100, 100, 60, 50)),
    room("2", "Kitchen", rect(161, 100, 40, 50)),
    // L-shaped: its bounding box centre is outside the room.
    room("3", "Hall", [...rect(100, 151, 101, 14), ...rect(100, 165, 14, 50)]),
    room("4", "Study", rect(115, 166, 86, 49)),
    { type: "wall", metaData: {}, compressedPixels: [...rect(99, 99, 103, 1), ...rect(99, 215, 103, 1), ...rect(99, 100, 1, 115), ...rect(201, 100, 1, 115), ...rect(160, 100, 1, 40), ...rect(110, 150, 91, 1), ...rect(114, 180, 1, 35), ...rect(115, 165, 86, 1)] },
  ],
  entities: [
    { type: "path", points: [520, 780, 520, 600, 760, 600, 760, 700, 560, 700] },
    { type: "charger_location", points: [520, 1050], metaData: { angle: 0 } },
    { type: "robot_position", points: [560, 700], metaData: { angle: 270 } },
    { type: "no_go_area", points: [900, 520, 980, 520, 980, 600, 900, 600] },
  ],
};

/** Packs a map the way Valetudo does: a PNG with a zTXt chunk. */
export function toPng(map: RawMap): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4);
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.alloc(13)),
    chunk("zTXt", Buffer.concat([Buffer.from("ValetudoMap\0\0"), deflateSync(JSON.stringify(map))])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
