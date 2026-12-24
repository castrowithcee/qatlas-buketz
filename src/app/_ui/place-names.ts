/** How a place is named where one is chosen. The own personal area says who sees it. */
export function placeLabel(kind: string, name: string): string {
  // app.personal_name gives everybody else the name of the owner behind it.
  return kind === "personal" && name === "Persönlicher Bereich"
    ? `${name} (Nur für dich)`
    : name;
}
