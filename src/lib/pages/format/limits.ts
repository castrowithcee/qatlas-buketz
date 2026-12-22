/**
 * A block is every node of a block type, including parts without an ID (cells, summary and content of details),
 * and every unknown node in the place of a block. Text and inline objects are no blocks.
 * A level is one block inside another, the top level being 1. Parts (items, rows, cells, columns, summary and
 * content of details) add no level of their own, so nine lists fit into each other with their paragraph.
 */
export const MAX_BLOCKS = 5_000;
export const MAX_DEPTH = 10;
/** Markdown of one write, in bytes as UTF-8. */
export const MAX_MARKDOWN_BYTES = 1_000_000;

export function isMarkdownTooLarge(markdown: string): boolean {
  // A UTF-16 unit takes at least one byte, which spares encoding huge input.
  return (
    markdown.length > MAX_MARKDOWN_BYTES ||
    new TextEncoder().encode(markdown).length > MAX_MARKDOWN_BYTES
  );
}
