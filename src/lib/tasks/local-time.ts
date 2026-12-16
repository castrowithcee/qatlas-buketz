/** Conversion between an instant and what people enter: date, time and IANA time zone. */

export type LocalTime = { date: string; time: string };

/** What a clock in the time zone shows at the instant, to the minute. */
export function toLocalTime(at: string, timeZone: string): LocalTime {
  const wall = new Date(
    new Date(at).getTime() + offset(new Date(at), timeZone),
  );
  const iso = wall.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * The instant of a local time (YYYY-MM-DD, HH:MM) in UTC. A time that a change of the clock skips
 * moves behind the gap, one that occurs twice means the first. Null when it is no valid time.
 */
export function fromLocalTime(
  { date, time }: LocalTime,
  timeZone: string,
): string | null {
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wall)) return null;
  try {
    const day = 86_400_000;
    const before = wall - offset(new Date(wall - day), timeZone);
    const after = wall - offset(new Date(wall + day), timeZone);
    const instant =
      [before, after].find(
        (time) => time + offset(new Date(time), timeZone) === wall,
      ) ?? before;
    return new Date(instant).toISOString();
  } catch {
    return null; // unknown time zone or out of range
  }
}

/** Milliseconds a clock in the time zone is ahead of UTC at the instant. */
function offset(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)!.value);
  const wall = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}
