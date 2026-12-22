import { diffArrays } from "diff";

/** The search costs about the square of the number of differences, so beyond this it is split up before. */
const MAX_DIFFERENCES = 300;
/** Beyond this what is left counts as not in order. */
const MAX_SPLITS = 8;

/** Pairs of places with equal values, in the same order on both sides and as many as can be found. */
export function commonSequence(a: number[], b: number[]): [number, number][] {
  const inA = new Set(a);
  const inB = new Set(b);
  const places = (values: number[], other: Set<number>) =>
    [...values.keys()].filter((index) => other.has(values[index]!));
  return findCommon(a, places(a, inB), b, places(b, inA));
}

/** `from` and `to` are the places to compare. */
function findCommon(
  a: number[],
  from: number[],
  b: number[],
  to: number[],
  splits = 0,
): [number, number][] {
  const patch = diffArrays(
    from.map((index) => a[index]!),
    to.map((index) => b[index]!),
    { maxEditLength: MAX_DIFFERENCES },
  );
  const pairs: [number, number][] = [];
  if (patch) {
    let [left, right] = [0, 0];
    for (const { added, removed, count } of patch) {
      if (!added && !removed) {
        for (let step = 0; step < count; step++) {
          pairs.push([from[left + step]!, to[right + step]!]);
        }
      }
      if (!added) left += count;
      if (!removed) right += count;
    }
    return pairs;
  }

  // Values that both sides have once divide the rest into parts.
  const single = uniquePlaces(a, from);
  const other = uniquePlaces(b, to);
  const common = [...single].filter(([value]) => other.has(value));
  const order = common.map(([value]) => other.get(value)!);
  const anchors = longestIncreasing(order).map((index): [number, number] => [
    common[index]![1],
    order[index]!,
  ]);
  if (anchors.length === 0 || splits > MAX_SPLITS) return [];
  let [left, right] = [0, 0];
  for (const [untilA, untilB] of [...anchors, [from.length, to.length]]) {
    const partA = from.slice(left, untilA);
    const partB = to.slice(right, untilB);
    if (partA.length > 0 && partB.length > 0) {
      for (const pair of findCommon(a, partA, b, partB, splits + 1)) {
        pairs.push(pair);
      }
    }
    if (untilA! < from.length) pairs.push([from[untilA!]!, to[untilB!]!]);
    [left, right] = [untilA! + 1, untilB! + 1];
  }
  return pairs;
}

function uniquePlaces(values: number[], places: number[]) {
  const result = new Map<number, number>();
  const repeated = new Set<number>();
  places.forEach((place, index) => {
    const value = values[place]!;
    if (result.has(value)) repeated.add(value);
    result.set(value, index);
  });
  for (const value of repeated) result.delete(value);
  return result;
}

/** Places of the longest part of the list that grows from left to right. */
export function longestIncreasing(values: number[]): number[] {
  /** For each length the place of its smallest last value. */
  const ends: number[] = [];
  const before: (number | undefined)[] = [];
  values.forEach((value, index) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[ends[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    before[index] = ends[low - 1];
    ends[low] = index;
  });
  const result: number[] = [];
  for (let at = ends.at(-1); at !== undefined; at = before[at]) result.push(at);
  return result.reverse();
}
