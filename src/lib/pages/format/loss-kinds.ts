/** What a change can lose. On its own, so that who only names losses loads no Markdown library. */

export const LOSS_KINDS = [
  /** The block itself. A single column counts as `columns`. */
  "image",
  "file",
  "database",
  "bookmark",
  "callout",
  "details",
  "columns",
  "unsupported",
  /** An attribute of such a block that has no value any more, such as the width of an image. */
  "attributes",
  /** Color, background or alignment of a paragraph or heading. */
  "style",
  /** Header, widths or single cells of a table. */
  "table",
  "reference",
  "weblink",
  "mention",
  "underline",
  "color",
] as const;
export type LossKind = (typeof LOSS_KINDS)[number];

/** `id` is that of the block before the change, `null` for a block of an unknown type without one. */
export interface Loss {
  id: string | null;
  kind: LossKind;
}
