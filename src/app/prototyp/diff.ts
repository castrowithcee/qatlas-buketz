export type DiffPart = { kind: "same" | "removed" | "added"; text: string };

/** Longest common subsequence over tokens. */
function diffTokens(before: string[], after: string[]): DiffPart[] {
  const table = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  const length = (i: number, j: number) => table[i]![j]!;
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      table[i]![j] =
        before[i] === after[j]
          ? length(i + 1, j + 1) + 1
          : Math.max(length(i + 1, j), length(i, j + 1));
    }
  }
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      parts.push({ kind: "same", text: before[i++]! });
      j++;
    } else if (
      i < before.length &&
      (j === after.length || length(i + 1, j) >= length(i, j + 1))
    ) {
      parts.push({ kind: "removed", text: before[i++]! });
    } else {
      parts.push({ kind: "added", text: after[j++]! });
    }
  }
  return parts;
}

export interface DiffLine {
  kind: DiffPart["kind"];
  /** Words of a changed line, so that only what differs is marked. */
  words: DiffPart[];
}

export function diffLines(before: string, after: string): DiffLine[] {
  const lines = (text: string) => text.split("\n").filter(Boolean);
  const parts = diffTokens(lines(before), lines(after));
  const words = (text: string) => text.split(/(?<=\s)/);
  return parts.map((part, at) => {
    const partner =
      part.kind === "removed" && parts[at + 1]?.kind === "added"
        ? parts[at + 1]
        : part.kind === "added" && parts[at - 1]?.kind === "removed"
          ? parts[at - 1]
          : undefined;
    if (!partner) return { kind: part.kind, words: [part] };
    const [old, next] =
      part.kind === "removed"
        ? [part.text, partner.text]
        : [partner.text, part.text];
    return {
      kind: part.kind,
      words: diffTokens(words(old), words(next)).filter(
        (word) => word.kind === "same" || word.kind === part.kind,
      ),
    };
  });
}
