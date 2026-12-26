import { INLINE_CONTENT_TYPES } from "@/lib/files/rules";
import type { UnknownNode } from "./format/types";

/**
 * What can be put into a page from elsewhere, for the server, the frame of the app and the editor alike.
 * One more kind is one more entry here, and what the compiler then asks for.
 */

type Embeddable = {
  /** What stands for it on the page, still without an ID. It names the object by nothing but its ID. */
  block: (object: { id: string; contentType?: string | null }) => UnknownNode;
  /** In the place of the page it is open to whoever reads the page through a share. */
  opensWithPage: boolean;
};

export const EMBEDDABLE = {
  board: {
    block: ({ id }) => ({ type: "board", attrs: { board: id } }),
    opensWithPage: false,
  },
  /** Its first table. Another view is chosen on the page. */
  base: {
    block: ({ id }) => ({ type: "base", attrs: { base: id } }),
    opensWithPage: false,
  },
  file: {
    block: ({ id, contentType }) => ({
      type: INLINE_CONTENT_TYPES.has(contentType ?? "") ? "image" : "file",
      attrs: { file: id },
    }),
    opensWithPage: true,
  },
  /** Never shown itself: a reference in a line of its own. */
  page: {
    block: ({ id }) => ({
      type: "paragraph",
      content: [{ type: "reference", attrs: { kind: "page", target: id } }],
    }),
    opensWithPage: false,
  },
} satisfies Record<string, Embeddable>;

export type EmbedKind = keyof typeof EMBEDDABLE;
export const EMBED_KINDS = Object.keys(EMBEDDABLE) as EmbedKind[];
export type EmbedObject = { kind: EmbedKind; id: string };
/** What a page shows itself, which can also be put at its end from outside. */
export const SHOWN_KINDS = [
  "board",
  "base",
  "file",
] as const satisfies EmbedKind[];
export type ShownObject = { kind: (typeof SHOWN_KINDS)[number]; id: string };

/** Who of those that see the page also sees what is shown on it, see app.embedding_reach. */
export type EmbeddingReach = "all" | "some" | "personal";
