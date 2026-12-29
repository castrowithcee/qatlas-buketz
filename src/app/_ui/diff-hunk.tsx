import type { DiffBlock, DiffLine } from "@/lib/diff";
import { ChangeCard, Sides } from "./page-comparison";

/** The changed lines of a text with those around them. */
export function DiffHunk({
  block,
  heading,
}: {
  block: DiffBlock;
  heading: string;
}) {
  const side = (other: DiffLine["type"]) => {
    const lines = block.lines.filter(({ type }) => type !== other);
    if (lines.length === 0) return null;
    return (
      <div className="page-content page-compare break-words whitespace-pre-wrap">
        {lines.map(({ type, text }, index) => {
          const shown = text || "(leere Zeile)";
          return (
            <div key={index}>
              {type === "added" ? (
                <ins>{shown}</ins>
              ) : type === "removed" ? (
                <del>{shown}</del>
              ) : (
                shown
              )}
            </div>
          );
        })}
      </div>
    );
  };
  return (
    <ChangeCard change="changed" heading={heading}>
      <Sides before={side("added")} after={side("removed")} />
    </ChangeCard>
  );
}
