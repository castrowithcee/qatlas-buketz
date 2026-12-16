/** Calendar dates (YYYY-MM-DD) have no time zone, so they are formatted as UTC. */
export function formatDate(date: string, long = false): string {
  return new Intl.DateTimeFormat("de-DE", {
    day: long ? "numeric" : "2-digit",
    month: long ? "long" : "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }).format(
    value,
  );
}
