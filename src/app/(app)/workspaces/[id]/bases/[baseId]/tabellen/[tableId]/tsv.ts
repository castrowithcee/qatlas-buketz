/** Cells as spreadsheets put them into the clipboard: tabs between them, a line for each row. */

/** What stands in quotes from here on and where it ends, null when they are not closed. */
function quoted(text: string, start: number) {
  let value = "";
  for (let at = start + 1; at < text.length; at++) {
    if (text[at] !== '"') value += text[at];
    else if (text[at + 1] === '"') {
      value += '"';
      at++;
    } else {
      const next = text[at + 1];
      return next === undefined || next === "\t" || next === "\n"
        ? { value, end: at + 1 }
        : null;
    }
  }
  return null;
}

export function readTsv(raw: string): string[][] {
  const text = raw.replace(/\r\n?/g, "\n");
  const rows: string[][] = [[]];
  // Without a closing quote somewhere none of the others needs to be looked at twice.
  const lastQuote = text.lastIndexOf('"');
  let at = 0;
  while (at <= text.length) {
    const inQuotes =
      text[at] === '"' && at < lastQuote ? quoted(text, at) : null;
    const end = inQuotes?.end ?? at + text.slice(at).search(/[\t\n]|$/);
    rows.at(-1)!.push(inQuotes?.value ?? text.slice(at, end));
    // A line break at the end closes the last row and begins none.
    if (text[end] === "\n" && end < text.length - 1) rows.push([]);
    else if (text[end] !== "\t") break;
    at = end + 1;
  }
  return rows;
}

/** Several rows end with a line break each, or an empty last one would be lost. */
export function writeTsv(rows: string[][]): string {
  const lines = rows.map((cells) =>
    cells
      .map((text) =>
        /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text,
      )
      .join("\t"),
  );
  return lines.length === 1 ? lines[0]! : lines.map((it) => `${it}\n`).join("");
}
