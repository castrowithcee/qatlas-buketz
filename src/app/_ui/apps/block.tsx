import type { ReactNode } from "react";
import type { AppEntry, OpenAppBlock } from "@/lib/apps";
import { BoardView } from "./board-view";
import { ButtonBlock } from "./button-block";
import { ChartView } from "./chart-view";
import { blockStyle } from "./colors";
import { EntriesView } from "./entries-view";
import { FieldBlock, LinkedBlock } from "./entry-blocks";
import { FormBlock } from "./form-block";
import type { BlockOf } from "./types";

function TextBlock({ block: { text, heading } }: { block: BlockOf<"text"> }) {
  return heading ? (
    <h2 className="text-lg leading-6 font-semibold wrap-anywhere whitespace-pre-line">
      {text}
    </h2>
  ) : (
    <p className="text-sm wrap-anywhere whitespace-pre-line">{text}</p>
  );
}

function ViewBlock({ block }: { block: BlockOf<"view"> }) {
  const { presentation, options } = block;
  if (presentation === "chart") return <ChartView block={block} />;
  if (presentation === "board") {
    return options.group ? (
      <BoardView block={block} fieldId={options.group.fieldId} />
    ) : (
      <EntriesView block={block} look="list" />
    );
  }
  return <EntriesView block={block} look={presentation} />;
}

/** `entry`: the one that is chosen on a page of kind list, null without any. Undefined on one of kind free. */
type Parts = {
  [T in OpenAppBlock["type"]]: (
    block: BlockOf<T>,
    entry: AppEntry | null | undefined,
  ) => ReactNode;
};
/** What each type of a block shows. Nothing at all leaves its place empty. */
const PARTS: Parts = {
  text: (block) => <TextBlock block={block} />,
  field: (block, entry) => entry && <FieldBlock block={block} entry={entry} />,
  linked: (block, entry) =>
    entry && <LinkedBlock block={block} entry={entry} />,
  view: (block) => <ViewBlock block={block} />,
  form: (block) => <FormBlock block={block} />,
  button: (block, entry) =>
    entry !== null && (
      <ButtonBlock key={entry?.id} block={block} entry={entry} />
    ),
};

/** One block of an app, wherever that is shown. What stands around it, such as a grip, is up to the caller. */
export function AppBlock({
  block,
  entry,
}: {
  block: OpenAppBlock;
  entry?: AppEntry | null;
}) {
  const part = PARTS[block.type] as (
    block: OpenAppBlock,
    entry: AppEntry | null | undefined,
  ) => ReactNode;
  const shown = part(block, entry);
  // A view has a surface of its own.
  if (!shown || block.type === "view") return shown;
  const { background, fill, textColor } = block;
  const isSurface = background || fill;
  if (!isSurface && !textColor) return shown;
  return (
    <div
      className={`flex flex-1 flex-col ${isSurface ? "border-line rounded-content border p-4" : ""} ${isSurface && !fill ? "bg-bg" : ""} ${fill || textColor ? "block-colored" : ""}`}
      style={blockStyle(block)}
    >
      {shown}
    </div>
  );
}
