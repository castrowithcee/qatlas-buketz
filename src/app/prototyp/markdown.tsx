import { Fragment, type ReactNode } from "react";

function inline(text: string): ReactNode {
  return text
    .split(/\*\*(.+?)\*\*/)
    .map((part, at) =>
      at % 2 ? (
        <strong key={at}>{part}</strong>
      ) : (
        <Fragment key={at}>{part}</Fragment>
      ),
    );
}

/** Headings, paragraphs, lists and bold text: what the sample texts use, not a Markdown parser. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-3 text-base leading-relaxed">
      {text.split("\n\n").map((block, at) => {
        if (block.startsWith("# ")) {
          return (
            <h3 key={at} className="pt-2 text-lg font-semibold">
              {block.slice(2)}
            </h3>
          );
        }
        if (block.startsWith("- ")) {
          return (
            <ul key={at} className="list-disc space-y-1 pl-5">
              {block.split("\n").map((line) => (
                <li key={line}>{inline(line.slice(2))}</li>
              ))}
            </ul>
          );
        }
        return <p key={at}>{inline(block)}</p>;
      })}
    </div>
  );
}
