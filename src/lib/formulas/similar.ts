import { fold } from "./values";

/** More mistakes than this make another name, however long it is. */
const MAX_MISTAKES = 8;

/** The name that was probably meant, null when none is close. */
export function mostSimilar(
  name: string,
  candidates: Iterable<string>,
): string | null {
  if (name.length > 100) return null;
  const wanted = fold(name);
  let best: string | null = null;
  let limit = Math.min(
    MAX_MISTAKES,
    Math.max(1, Math.floor(wanted.length / 3)),
  );
  for (const candidate of candidates) {
    const folded = fold(candidate);
    if (Math.abs(folded.length - wanted.length) > limit) continue;
    const distance = editDistance(wanted, folded, limit);
    if (distance > limit || (distance === limit && best !== null)) continue;
    // With a single letter everything would be similar to everything.
    if (distance >= Math.max(wanted.length, folded.length)) continue;
    best = candidate;
    limit = distance;
  }
  return best;
}

/** Swapped neighbours count as one mistake. Any number above the limit stands for all of them. */
function editDistance(a: string, b: string, limit: number): number {
  const over = limit + 1;
  // Further from the diagonal there are more mistakes than allowed, so those stay as they are.
  let before = new Uint8Array(b.length + 2).fill(over);
  let last = before.slice();
  let row = before.slice();
  for (let j = 0; j <= Math.min(limit, b.length); j++) last[j] = j;
  let lastLeast = 0;
  for (let i = 1; i <= a.length; i++) {
    const start = Math.max(1, i - limit);
    const end = Math.min(b.length, i + limit);
    row[start - 1] = start === 1 ? Math.min(i, over) : over;
    let least = row[start - 1]!;
    for (let j = start; j <= end; j++) {
      const same = a[i - 1] === b[j - 1];
      let count = Math.min(
        last[j]! + 1,
        row[j - 1]! + 1,
        last[j - 1]! + (same ? 0 : 1),
        over,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        count = Math.min(count, before[j - 2]! + 1);
      }
      row[j] = count;
      least = Math.min(least, count);
    }
    if (least > limit && lastLeast > limit) return over;
    [before, last, row] = [last, row, before];
    lastLeast = least;
  }
  return last[b.length]!;
}
