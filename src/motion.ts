/** Robot pose in robot coordinates (cm). */
export interface Pose { x: number; y: number; angle: number }
export interface Journey { from: Pose; to: Pose; /** Path already drawn. */ before: number[]; /** Points still to drive, from `from` to `to`. */ route: number[]; after: number[]; length: number }

/** Farther than the robot drives between two maps: it was carried, or we weren't looking. */
const TOO_FAR = 300;

/** How to get from what is on screen to the newest map, or undefined to jump there. */
export function plan(from: Pose, shown: number[], path: number[], to: Pose): Journey | undefined {
  // The last shown point is wherever the robot was drawn, so it needn't be in the new path.
  const kept = Math.max(0, shown.length - 2);
  const grows = path.length >= kept && shown.every((n, i) => i >= kept || n === path[i]);
  const before = grows ? path.slice(0, kept) : path;
  const route = [from.x, from.y, ...(grows ? path.slice(kept) : []), to.x, to.y];
  let length = 0;
  for (let i = 2; i < route.length; i += 2) length += Math.hypot(route[i] - route[i - 2], route[i + 1] - route[i - 1]);
  if (length > TOO_FAR) return undefined;
  return { from, to, before, route, after: path, length };
}

/** Pose and path at t = 0..1 of the journey. */
export function travel(j: Journey, t: number): { pose: Pose; path: number[] } {
  if (t >= 1) return { pose: j.to, path: j.after };
  const turn = ((((j.to.angle - j.from.angle) % 360) + 540) % 360) - 180;
  const angle = j.from.angle + turn * t;
  let left = j.length * t, i = 2, x = j.from.x, y = j.from.y;
  for (; i < j.route.length; i += 2) {
    const dx = j.route[i] - x, dy = j.route[i + 1] - y, step = Math.hypot(dx, dy);
    if (step > left) {
      x += (dx / step) * left;
      y += (dy / step) * left;
      break;
    }
    left -= step;
    x = j.route[i];
    y = j.route[i + 1];
  }
  const path = j.before === j.after ? j.after : [...j.before, ...j.route.slice(2, i), x, y];
  return { pose: { x, y, angle }, path };
}
