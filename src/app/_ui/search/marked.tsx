import type { TextMatch } from "@/lib/search";

/** Text of others with its matches marked. It only ever becomes text, whatever it holds. */
export function Marked({
  text,
  matches,
}: {
  text: string;
  /** Pairs [start, end) in the order of the text. */
  matches: TextMatch[];
}) {
  return (
    <>
      {matches.map(([start, end], at) => [
        text.slice(at > 0 ? matches[at - 1]![1] : 0, start),
        <mark
          key={start}
          className="bg-mark-yellow rounded-[0.1875rem] text-inherit"
        >
          {text.slice(start, end)}
        </mark>,
      ])}
      {text.slice(matches.at(-1)?.[1] ?? 0)}
    </>
  );
}
