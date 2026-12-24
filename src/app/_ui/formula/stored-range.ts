import { tokenize } from "@/lib/formulas/lexer";
import type { Analysis } from "./analysis";
import { idsIn } from "./document";

type Range = { start: number; end: number };

/** Where a stretch of the stored formula is in the one with names. Both only differ in their fields. */
export function fromStored(
  stored: string,
  { written, pieces }: Analysis,
  { start, end }: Range,
): Range {
  const ids = tokenize(stored).filter((token) => idsIn(token));
  let next = 0;
  const fields = pieces.flatMap((piece) => {
    if (piece.kind !== "field" || piece.path.length === 0) return [];
    const first = ids[next];
    next += piece.path.length;
    const last = ids[next - 1];
    return first && last
      ? [{ start: first.start, end: last.end, at: piece.start }]
      : [];
  });
  fields.push({
    start: stored.length,
    end: stored.length,
    at: written.text.length,
  });
  const place = (at: number, isEnd: boolean) => {
    const inside = fields.find((it) => it.start < at && at < it.end);
    const from = inside ? (isEnd ? inside.end : inside.start) : at;
    const behind = fields.find((it) => it.start >= from) ?? fields.at(-1)!;
    return Math.max(0, behind.at - (behind.start - from));
  };
  const from = place(start, false);
  return { start: from, end: Math.max(from, place(end, true)) };
}
