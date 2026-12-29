/**
 * TOON writes a list as one table only if every row has the same keys and plain values. Entries of a base
 * have neither, so their TOON answer has a form of its own, described at the endpoint.
 */

type Members = Record<string, unknown>;

/** The properties of an entry that are keyed by fieldId. */
const BY_FIELD = ["values", "links", "files", "lookups", "formulas"];

const isCell = (value: unknown) => value === null || typeof value !== "object";

const member = (of: Members, key: string) => (of[key] ??= {}) as Members;

export function compactEntries({
  data,
  ...more
}: Record<string, unknown>): Record<string, unknown> {
  // What JSON leaves out or turns into text counts as the JSON answer has it.
  const entries = JSON.parse(JSON.stringify(data)) as Members[];
  if (entries.length === 0) return { data: entries, ...more };
  const keys = [...new Set(entries.flatMap(Object.keys))];
  const inAll = (key: string) =>
    entries.every((entry) => Object.hasOwn(entry, key));
  const records = keys.filter((key) => BY_FIELD.includes(key) && inAll(key));
  const columns = keys.filter(
    (key) => inAll(key) && entries.every((entry) => isCell(entry[key])),
  );
  const rows: Members[] = entries.map((entry) =>
    Object.fromEntries(columns.map((key) => [key, entry[key]])),
  );
  const apart: Members = {};

  for (const key of keys) {
    if (columns.includes(key)) continue;
    if (!records.includes(key)) {
      entries.forEach((entry, row) => {
        if (Object.hasOwn(entry, key)) member(apart, key)[row] = entry[key];
      });
      continue;
    }
    const held = entries.map((entry) => entry[key] as Members);
    for (const fieldId of new Set(held.flatMap(Object.keys))) {
      // An empty cell means that the field is not there, so a null of its own goes apart.
      const fits = (value: unknown) => value !== null && isCell(value);
      const column = held.some((of) => fits(of[fieldId]));
      held.forEach((of, row) => {
        const value = of[fieldId];
        if (column) {
          member(rows[row]!, key)[fieldId] = fits(value) ? value : null;
        }
        if (Object.hasOwn(of, fieldId) && !fits(value)) {
          member(member(apart, key), fieldId)[row] = value;
        }
      });
    }
  }

  return {
    records,
    data: rows,
    ...(Object.keys(apart).length > 0 && { apart }),
    ...more,
  };
}
