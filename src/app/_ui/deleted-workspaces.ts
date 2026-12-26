/** A workspace its owners can still take back, as the frame lists it. */
export type DeletedPlace = {
  id: string;
  name: string;
  /** How long it can still be taken back. */
  left: string;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** In days, on the last day in hours. */
export function remainingText(until: string, now: number): string {
  const ms = Math.max(0, Date.parse(until) - now);
  if (ms > DAY) return `noch ${Math.ceil(ms / DAY)} Tage`;
  const hours = Math.max(1, Math.ceil(ms / HOUR));
  return hours === 1 ? "noch 1 Stunde" : `noch ${hours} Stunden`;
}
