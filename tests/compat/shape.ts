/**
 * What of a sample a later payload lacks: a version only gains fields. Values differ, their kinds
 * must not, and a list is judged by the first entry of the sample. A null in the sample tells that
 * the field may be empty, not what else it holds.
 */
export function missingFields(
  sample: unknown,
  live: unknown,
  path = "$",
): string[] {
  const kind = (value: unknown) =>
    value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (sample === null) return [];
  if (kind(sample) !== kind(live)) {
    return [`${path}: ${kind(sample)} became ${kind(live)}`];
  }
  if (Array.isArray(sample)) {
    return sample.length === 0
      ? []
      : (live as unknown[]).flatMap((entry, i) =>
          missingFields(sample[0], entry, `${path}[${i}]`),
        );
  }
  if (kind(sample) !== "object") return [];
  const object = live as Record<string, unknown>;
  return Object.entries(sample as object).flatMap(([key, value]) =>
    key in object
      ? missingFields(value, object[key], `${path}.${key}`)
      : [`${path}.${key}: gone`],
  );
}
