/** Zoom state. x and y are offsets as a fraction of the map's size, so resizing keeps the view. */
export interface View { k: number; x: number; y: number }

export const MAX_ZOOM = 6;
export const HOME_VIEW: View = { k: 1, x: 0, y: 0 };

export function clamp(view: View): View {
  const k = Math.min(MAX_ZOOM, Math.max(1, view.k));
  const fit = (offset: number) => Math.min(0, Math.max(1 - k, offset));
  return { k, x: fit(view.x), y: fit(view.y) };
}

/** Zoom by a factor so the map point under `from` ends up under `to` (both 0..1 of the box). */
export function zoom(view: View, factor: number, from: [number, number], to = from): View {
  const k = Math.min(MAX_ZOOM, Math.max(1, view.k * factor)), ratio = k / view.k;
  return clamp({ k, x: to[0] - (from[0] - view.x) * ratio, y: to[1] - (from[1] - view.y) * ratio });
}

/** A position in the box (0..1) to a position on the map (0..1). */
export function toMap(view: View, [x, y]: [number, number]): [number, number] {
  return [(x - view.x) / view.k, (y - view.y) / view.k];
}
