import type { CSSProperties, ReactNode } from "react";
import { inReadingOrder, type Rect } from "@/lib/apps/format/grid";

/**
 * Where a block lies. `--h` is also what a block takes as its height until its content is there, so that not all blocks
 * of a phone are in sight at once. Whatever comes to nothing leaves its place empty, and none on a phone.
 */
const cellStyle = ({ x, y, w, h }: Rect) =>
  ({ "--x": x + 1, "--y": y + 1, "--w": w, "--h": h }) as CSSProperties;

/**
 * The blocks of a page in twelve columns, and below each other where their container is narrower than 480 pixels. Rows
 * are at least 44 pixels high and grow with what is in them, so that no block scrolls by itself.
 */
export function AppGrid<T extends Rect & { id: string }>({
  blocks,
  children,
}: {
  blocks: readonly T[];
  children: (block: T) => ReactNode;
}) {
  return (
    <div className="@container min-w-0">
      <div className="grid grid-cols-1 gap-3 @min-[30rem]:auto-rows-[minmax(2.75rem,auto)] @min-[30rem]:grid-cols-12">
        {inReadingOrder(blocks).map((block) => (
          <div
            key={block.id}
            data-block={block.id}
            style={cellStyle(block)}
            className="flex min-w-0 flex-col empty:hidden @min-[30rem]:col-[var(--x)/span_var(--w)] @min-[30rem]:row-[var(--y)/span_var(--h)]"
          >
            {children(block)}
          </div>
        ))}
      </div>
    </div>
  );
}
