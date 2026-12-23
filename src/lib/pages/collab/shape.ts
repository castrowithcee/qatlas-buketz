/** Names that every copy of a page in Yjs shares. Without imports, a browser loads them too. */

/** The default of Tiptap's Collaboration extension. */
export const FRAGMENT = "default";
/** y-tiptap has no place for the marks of anything but text and drops them, so they travel as an attribute. */
export const MARKS_ATTRIBUTE = "_marks";
/**
 * Name of the shared map that holds the Markdown of a description under `text`, as it was written last. It can hold
 * what is gone from the blocks by now, so no browser gets it, and no change of one may touch it.
 */
export const MARKDOWN = "markdown";
