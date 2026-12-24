/**
 * The layers of a board as fractional indexes, in the form Excalidraw reads. The keys are made as by the CC0 package
 * `fractional-indexing`, after https://observablehq.com/@dgreensp/implementing-fractional-indexing.
 */

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SMALLEST = `A${"0".repeat(26)}`;

/** Of the integer part, which the first character of a key says. */
const lengthOf = (key: string) => {
  const head = key.charCodeAt(0);
  return head >= 97 ? head - 97 + 2 : 90 - head + 2;
};

/** Whether a key can be worked with. Excalidraw throws in the middle of updateScene on any other. */
export function isOrderKey(index: unknown): index is string {
  if (typeof index !== "string" || !/^[A-Za-z][0-9A-Za-z]+$/.test(index)) {
    return false;
  }
  const length = lengthOf(index);
  if (index.length < length || index === SMALLEST) return false;
  return index.length === length || !index.endsWith("0");
}

type Ordered = { id: string; index?: unknown };

/** From back to front. What has no usable index is in front, and the ID decides between equals. */
export function compareOrder(a: Ordered, b: Ordered): number {
  const [isKeyA, isKeyB] = [isOrderKey(a.index), isOrderKey(b.index)];
  if (isKeyA !== isKeyB) return isKeyA ? -1 : 1;
  if (isKeyA && a.index !== b.index) {
    return (a.index as string) < (b.index as string) ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A fraction between two, `b` null for the end. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const low = a ? DIGITS.indexOf(a[0]!) : 0;
  const high = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (high - low > 1) return DIGITS[Math.round((low + high) / 2)]!;
  if (b !== null && b.length > 1) return b[0]!;
  return DIGITS[low] + midpoint(a.slice(1), null);
}

/** The next or previous integer part, null beyond the last one. */
function step(integer: string, by: 1 | -1): string | null {
  const head = integer[0]!;
  const digits = integer.slice(1).split("");
  const [first, last] = [DIGITS[0]!, DIGITS.at(-1)!];
  for (let n = digits.length - 1; n >= 0; n--) {
    const digit = DIGITS[DIGITS.indexOf(digits[n]!) + by];
    if (digit !== undefined) {
      digits[n] = digit;
      return head + digits.join("");
    }
    digits[n] = by === 1 ? first : last;
  }
  if (by === 1 && head === "Z") return `a${first}`;
  if (by === -1 && head === "a") return `Z${last}`;
  if (head === (by === 1 ? "z" : "A")) return null;
  const next = String.fromCharCode(head.charCodeAt(0) + by);
  // Lowercase integers grow with the head, uppercase ones shrink.
  if (by === 1 ? next > "a" : next < "Z") {
    digits.push(by === 1 ? first : last);
  } else digits.pop();
  return next + digits.join("");
}

/** A key between two, each null for that end. */
function keyBetween(a: string | null, b: string | null): string {
  const integerOf = (key: string) => key.slice(0, lengthOf(key));
  if (a === null) {
    if (b === null) return "a0";
    const integer = integerOf(b);
    const fraction = b.slice(integer.length);
    if (integer === SMALLEST) return integer + midpoint("", fraction);
    return integer < b ? integer : step(integer, -1)!;
  }
  const integer = integerOf(a);
  const fraction = a.slice(integer.length);
  if (b !== null && integerOf(b) === integer) {
    return integer + midpoint(fraction, b.slice(integer.length));
  }
  const next = step(integer, 1);
  if (next !== null && (b === null || next < b)) return next;
  return integer + midpoint(fraction, null);
}

/** `count` keys in order between two, each null for that end. */
export function keysBetween(
  a: string | null,
  b: string | null,
  count: number,
): string[] {
  if (count === 0) return [];
  if (b === null || a === null) {
    const keys: string[] = [];
    let last = keyBetween(a, b);
    for (let n = 0; n < count; n++) {
      keys.push(last);
      last = b === null ? keyBetween(last, b) : keyBetween(a, last);
    }
    return b === null ? keys : keys.reverse();
  }
  const half = Math.floor(count / 2);
  const middle = keyBetween(a, b);
  return [
    ...keysBetween(a, middle, half),
    middle,
    ...keysBetween(middle, b, count - half - 1),
  ];
}

/**
 * New indexes for elements in this order that share one or have none. The first of those with the same index keeps
 * it. The same elements always get the same ones, so everybody sees the same order without anybody writing it.
 */
export function repairOrder(ordered: readonly Ordered[]): Map<string, string> {
  const repaired = new Map<string, string>();
  let last: string | null = null;
  for (let n = 0; n < ordered.length;) {
    const { index } = ordered[n]!;
    if (isOrderKey(index) && (last === null || index > last)) {
      last = index;
      n++;
      continue;
    }
    const start = n;
    let next: string | null = null;
    for (; n < ordered.length; n++) {
      const candidate = ordered[n]!.index;
      if (isOrderKey(candidate) && (last === null || candidate > last)) {
        next = candidate;
        break;
      }
    }
    const keys = keysBetween(last, next, n - start);
    keys.forEach((key, at) => repaired.set(ordered[start + at]!.id, key));
    last = keys.at(-1)!;
  }
  return repaired;
}
