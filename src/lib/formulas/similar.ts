import { fold } from "./values";

/** The name that was probably meant, null when none is close. */
export function mostSimilar(
  name: string,
  candidates: Iterable<string>,
): string | null {
  if (name.length > 100) return null;
  const wanted = fold(name);
  let best: string | null = null;
  let limit = Math.max(1, Math.floor(wanted.length / 3));
  for (const candidate of candidates) {
    const folded = fold(candidate);
    if (Math.abs(folded.length - wanted.length) > limit) continue;
    const distance = editDistance(wanted, folded);
    if (distance > limit || (distance === limit && best !== null)) continue;
    // With a single letter everything would be similar to everything.
    if (distance >= Math.max(wanted.length, folded.length)) continue;
    best = candidate;
    limit = distance;
  }
  return best;
}

/** Swapped neighbours count as one mistake. */
function editDistance(a: string, b: string): number {
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      row[j] = Math.min(
        last[j]! + 1,
        row[j - 1]! + 1,
        last[j - 1]! + (same ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j]!, before[j - 2]! + 1);
      }
    }
    before = last;
    last = row;
  }
  return last[b.length]!;
}
