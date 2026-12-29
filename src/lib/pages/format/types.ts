/** Block format of pages, in the JSON shape of ProseMirror. An attribute with its default value is absent. */

/**
 * Goes up with every new type and attribute. 2 has added `board`, 3 `app`, 4 `form` and `button`,
 * 5 the callout kind `success` and its `color`, 6 eleven colours of the palette.
 */
export const FORMAT_VERSION = 6;

/** In the order of the hues, as a menu shows them. */
export const PALETTE = [
  "gray",
  "brown",
  "red",
  "coral",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "mint",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "magenta",
  "pink",
  "rose",
] as const;
export type PaletteColor = (typeof PALETTE)[number];

export const CALLOUT_KINDS = [
  "note",
  "tip",
  "success",
  "warning",
  "danger",
] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];
export const CALLOUT_LABELS: Record<CalloutKind, string> = {
  note: "Information",
  tip: "Tipp",
  success: "Bestätigung",
  warning: "Warnung",
  danger: "Kritisch",
};
/** What a menu offers. `tip` is only read. */
export const OFFERED_CALLOUT_KINDS = [
  "note",
  "success",
  "warning",
  "danger",
] as const satisfies readonly CalloutKind[];
/** The colour of a callout without one of its own. `tip` keeps its own look. */
export const CALLOUT_TONES: Partial<Record<CalloutKind, PaletteColor>> = {
  note: "blue",
  success: "green",
  warning: "yellow",
  danger: "red",
};
export const REFERENCE_KINDS = [
  "page",
  "task",
  "project",
  "teamspace",
  "file",
] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** Characters of what stands on a button. */
export const MAX_BUTTON_LABEL = 200;

/** The type under which reading Markdown returns an `::unsupported` directive. It is never stored. */
export const PLACEHOLDER = "unsupported";

/** Stands in an export for the id of an object that the account does not see. Valid wherever such an id is. */
export const HIDDEN_TARGET = "hidden";

/** A type this version does not know. It is kept as it is. */
export interface UnknownNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
  text?: string;
  marks?: (Mark | UnknownMark)[];
}
export interface UnknownMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export type Mark =
  | { type: "bold" | "italic" | "strike" | "code" | "underline" }
  | { type: "link"; attrs: { href: string; title?: string } }
  | {
      type: "color";
      attrs: { text?: PaletteColor; background?: PaletteColor };
    };

interface Marked {
  marks?: (Mark | UnknownMark)[];
}
export interface Text extends Marked {
  type: "text";
  text: string;
}
export type Inline =
  | Text
  | ({ type: "hardBreak" } & Marked)
  | ({
      type: "reference";
      attrs: { kind: ReferenceKind; target: string };
    } & Marked)
  | ({ type: "weblink"; attrs: { href: string; title?: string } } & Marked)
  | ({ type: "mention"; attrs: { account: string } } & Marked);

interface Node<T extends string, A, C> {
  type: T;
  attrs: A;
  content?: C[];
}
interface Leaf<T extends string, A> {
  type: T;
  attrs: A;
}
type Id = { id: string };
type Style = {
  color?: PaletteColor;
  background?: PaletteColor;
  align?: "center" | "right";
};
type InlineContent = Inline | UnknownNode;
type BlockContent = Block | UnknownNode;

export type ListItem = Node<"listItem", Id, BlockContent>;
export type TaskItem = Node<"taskItem", Id & { checked?: true }, BlockContent>;
export type TableCell = {
  type: "tableHeader" | "tableCell";
  attrs?: { align?: "left" | "center" | "right"; colwidth?: [number] };
  content?: InlineContent[];
};
export type TableRow = Node<"tableRow", Id, TableCell | UnknownNode>;
export type DetailsSummary = {
  type: "detailsSummary";
  content?: (Text | UnknownNode)[];
};
export type DetailsContent = {
  type: "detailsContent";
  content: BlockContent[];
};
export type Column = Node<"column", Id & { width?: number }, BlockContent>;

export type Block =
  | Node<"paragraph", Id & Style, InlineContent>
  | Node<
      "heading",
      Id & Style & { level: 1 | 2 | 3 | 4 | 5 | 6 },
      InlineContent
    >
  | Node<"bulletList", Id, ListItem | UnknownNode>
  | Node<"orderedList", Id & { start?: number }, ListItem | UnknownNode>
  | Node<"taskList", Id, TaskItem | UnknownNode>
  | Node<"blockquote", Id, BlockContent>
  | Node<"codeBlock", Id & { language?: string }, Text | UnknownNode>
  | Node<"table", Id, TableRow | UnknownNode>
  | Leaf<"horizontalRule", Id>
  | Node<
      "callout",
      Id & { kind: CalloutKind; icon?: string; color?: PaletteColor },
      BlockContent
    >
  | Node<"details", Id, DetailsSummary | DetailsContent | UnknownNode>
  | Node<"columns", Id, Column | UnknownNode>
  | Leaf<
      "image",
      Id & {
        file: string;
        alt?: string;
        caption?: string;
        width?: number;
        align?: "left" | "center" | "right";
      }
    >
  | Leaf<"file", Id & { file: string }>
  | Leaf<"base", Id & { base: string; view?: string }>
  /** `start`: the page of the app that is shown first. */
  | Leaf<"app", Id & { app: string; start?: string }>
  | Leaf<"board", Id & { board: string }>
  | Leaf<"form", Id & { base: string; form: string }>
  | Leaf<
      "button",
      Id & { base: string; field: string; entry: string; label: string }
    >
  | Leaf<
      "bookmark",
      Id &
        (
          | { kind: ReferenceKind; target: string }
          | { href: string; title?: string }
        )
    >;

export interface Page {
  formatVersion: number;
  type: "doc";
  content?: BlockContent[];
}
