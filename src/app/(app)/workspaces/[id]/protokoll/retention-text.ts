export function monthsLabel(months: number): string {
  return months === 1 ? "1 Monat" : `${months} Monate`;
}

/** What a shorter time takes with it. */
export function retentionLoss(lines: number): string {
  if (lines === 0) {
    return "Die Aufbewahrung wird kürzer. Jetzt wird dadurch nichts gelöscht. Bitte bestätige die Verkürzung.";
  }
  const what =
    lines === 1
      ? "1 Vorgang im Protokoll ist damit abgelaufen und wird"
      : `${lines.toLocaleString("de-DE")} Vorgänge im Protokoll sind damit abgelaufen und werden`;
  return `${what} endgültig gelöscht. Das lässt sich nicht rückgängig machen.`;
}
