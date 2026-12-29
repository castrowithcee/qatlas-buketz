/**
 * Reads the TOON answer of the entries of a table the way the API contract describes it and returns what
 * the JSON answer holds.
 */

type Members = Record<string, unknown>;

export function expandEntries(decoded: unknown): unknown {
  const { records, data, apart, ...more } = decoded as {
    records?: string[];
    data: Members[];
    apart?: Record<string, Members>;
  };
  if (!records) return decoded;
  const entries = data.map((row, index) => {
    const entry: Members = { ...row };
    for (const key of records) {
      entry[key] = Object.fromEntries(
        Object.entries((row[key] ?? {}) as Members).filter(
          ([, value]) => value !== null,
        ),
      );
    }
    for (const [key, held] of Object.entries(apart ?? {})) {
      if (!records.includes(key)) {
        if (Object.hasOwn(held, index)) entry[key] = held[index];
        continue;
      }
      for (const [fieldId, byRow] of Object.entries(held)) {
        const values = byRow as Members;
        if (Object.hasOwn(values, index)) {
          (entry[key] as Members)[fieldId] = values[index];
        }
      }
    }
    return entry;
  });
  return { data: entries, ...more };
}
