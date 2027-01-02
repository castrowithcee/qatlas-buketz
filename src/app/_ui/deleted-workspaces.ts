/** In days, on the last day in hours. */
export type Remaining = { unit: "days" | "hours"; count: number };

/** A workspace its owners can still take back, as the frame lists it. */
export type DeletedPlace = {
  id: string;
  name: string;
  /** How long it can still be taken back. */
  left: Remaining;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function remaining(until: string, now: number): Remaining {
  const ms = Math.max(0, Date.parse(until) - now);
  if (ms > DAY) return { unit: "days", count: Math.ceil(ms / DAY) };
  return { unit: "hours", count: Math.max(1, Math.ceil(ms / HOUR)) };
}
