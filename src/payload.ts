import type { RawMap } from "./map.ts";

/** Real maps are well under 1 MB; this only stops damaged data from eating the memory. */
const MAX_BYTES = 32_000_000;

/** Find the compressed "ValetudoMap" zTXt chunk Valetudo hides in its PNG. */
export function findMapChunk(png: Uint8Array): Uint8Array<ArrayBuffer> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 8 || view.getUint32(0) !== 0x89504e47) throw new Error("Not a Valetudo map image");
  for (let pos = 8; pos + 12 <= png.length; ) {
    const length = view.getUint32(pos);
    const data = pos + 8;
    if (data + length > png.length) break;
    if (view.getUint32(pos + 4) === 0x7a545874 /* zTXt */) {
      const separator = png.indexOf(0, data);
      const keyword = new TextDecoder().decode(png.subarray(data, separator));
      // The separator is followed by one compression-method byte.
      if (keyword === "ValetudoMap") return png.slice(separator + 2, data + length);
    }
    pos = data + length + 4;
  }
  throw new Error("No Valetudo map data in this camera image");
}

export async function decodePayload(buffer: ArrayBuffer): Promise<RawMap> {
  const stream = new Blob([findMapChunk(new Uint8Array(buffer))])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  let size = 0;
  const limit = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, control) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new Error("The map data is too big");
      control.enqueue(chunk);
    },
  });
  return new Response(stream.pipeThrough(limit)).json();
}
