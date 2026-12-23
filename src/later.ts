/** Entities that keep a delayed start. Home Assistant does the waiting, so the page may be closed. */
export interface Later {
  /** Called with at (Unix time), rooms (ids), passes and mode. */
  script: string;
  /** On while a start is waiting; Cancel turns it off. */
  enabled: string;
  /** input_datetime with date and time. */
  time: string;
  /** Optional: text with the waiting room ids, separated by commas. */
  rooms?: string;
  /** Optional: its state is shown as what will be done. */
  what?: string;
}

const MINUTE = 60_000;

/** Whole minutes, never earlier than asked. */
export const inHours = (hours: number, now: number): number => (Math.ceil((now + hours * 60 * MINUTE) / MINUTE) * MINUTE) / 1000;

/** The next time the clock shows hh:mm, as Unix time. */
export function nextTime(clock: string, now: number): number | undefined {
  const [, hours, minutes] = clock.match(/^(\d\d):(\d\d)/) ?? [];
  if (!hours) return undefined;
  const at = new Date(now);
  at.setHours(+hours, +minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime() / 1000;
}

export function describe(at: number, now: number): string {
  const time = new Date(at * 1000), day = (offset: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return d.toDateString() === time.toDateString();
  };
  const clock = `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
  return `${day(0) ? "today" : day(1) ? "tomorrow" : time.toLocaleDateString(undefined, { day: "numeric", month: "short" })} at ${clock}`;
}
