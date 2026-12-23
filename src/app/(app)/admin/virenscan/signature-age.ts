const DAY_MS = 24 * 60 * 60 * 1000;

/** How old the signatures of the scanner are, in full days. */
export function signatureAge(made: Date, now: Date): string {
  const days = Math.floor((now.getTime() - made.getTime()) / DAY_MS);
  if (days < 1) return "weniger als einen Tag alt";
  return days === 1 ? "1 Tag alt" : `${days} Tage alt`;
}
