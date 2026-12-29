import { isAllowedUrl } from "./url";
import {
  CALLOUT_KINDS,
  MAX_BUTTON_LABEL,
  PALETTE,
  REFERENCE_KINDS,
} from "./types";

type Check = (value: unknown) => boolean;

export interface NodeSpec {
  /** `part` only stands inside its own parent. */
  group: "block" | "part" | "inline";
  id?: boolean;
  content:
    | "blocks"
    | "inline"
    | "text"
    | "code"
    | "none"
    /** A paragraph first, then blocks. */
    | "item"
    /** Exactly these, or any number of one of them. */
    | { exactly: string[] }
    | { anyOf: string[]; min: number; max?: number };
  attrs?: Record<string, Check>;
  required?: string[];
  /** Missing in the smaller schema of descriptions and comments. */
  pageOnly?: boolean;
}

const oneOf =
  (values: readonly unknown[]): Check =>
  (value) =>
    values.includes(value);
const integer =
  (min: number, max: number): Check =>
  (value) =>
    Number.isInteger(value) &&
    (value as number) >= min &&
    (value as number) <= max;
const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === "string" && pattern.test(value);

const color = oneOf(PALETTE);
/** ID of an object of the app. */
const target = matches(/^[A-Za-z0-9_-]{1,64}$/);
const line = matches(/^\P{Cc}+$/u);
const buttonLabel: Check = (value) =>
  line(value) &&
  (value as string).trim() !== "" &&
  (value as string).length <= MAX_BUTTON_LABEL;
const icon = matches(/^[^\s\p{Cc}]{1,32}$/u);
const language = matches(/^[^\s\p{Cc}`]{1,64}$/u);
const referenceKind = oneOf(REFERENCE_KINDS);
const cellAlign = oneOf(["left", "center", "right"]);
const colwidth: Check = (value) =>
  Array.isArray(value) && value.length === 1 && integer(1, 10_000)(value[0]);

const style = { color, background: color, align: oneOf(["center", "right"]) };

const cell: NodeSpec = {
  group: "part",
  content: "inline",
  attrs: { align: cellAlign, colwidth },
};

export const NODES = new Map<string, NodeSpec>(
  Object.entries<NodeSpec>({
    paragraph: { group: "block", id: true, content: "inline", attrs: style },
    heading: {
      group: "block",
      id: true,
      content: "inline",
      attrs: { ...style, level: integer(1, 6) },
      required: ["level"],
    },
    bulletList: {
      group: "block",
      id: true,
      content: { anyOf: ["listItem"], min: 1 },
    },
    orderedList: {
      group: "block",
      id: true,
      content: { anyOf: ["listItem"], min: 1 },
      // 1 is the default; CommonMark allows nine digits and 0.
      attrs: { start: (v) => v !== 1 && integer(0, 999_999_999)(v) },
    },
    listItem: { group: "part", id: true, content: "item" },
    taskList: {
      group: "block",
      id: true,
      content: { anyOf: ["taskItem"], min: 1 },
    },
    taskItem: {
      group: "part",
      id: true,
      content: "item",
      attrs: { checked: oneOf([true]) },
    },
    blockquote: { group: "block", id: true, content: "blocks" },
    codeBlock: {
      group: "block",
      id: true,
      content: "code",
      attrs: { language },
    },
    table: {
      group: "block",
      id: true,
      content: { anyOf: ["tableRow"], min: 1 },
    },
    tableRow: {
      group: "part",
      id: true,
      content: { anyOf: ["tableHeader", "tableCell"], min: 1 },
    },
    tableHeader: cell,
    tableCell: cell,
    horizontalRule: { group: "block", id: true, content: "none" },
    callout: {
      group: "block",
      id: true,
      content: "blocks",
      attrs: { kind: oneOf(CALLOUT_KINDS), icon, color },
      required: ["kind"],
      pageOnly: true,
    },
    details: {
      group: "block",
      id: true,
      content: { exactly: ["detailsSummary", "detailsContent"] },
      pageOnly: true,
    },
    detailsSummary: { group: "part", content: "text", pageOnly: true },
    detailsContent: { group: "part", content: "blocks", pageOnly: true },
    columns: {
      group: "block",
      id: true,
      content: { anyOf: ["column"], min: 2, max: 4 },
      pageOnly: true,
    },
    column: {
      group: "part",
      id: true,
      content: "blocks",
      attrs: { width: integer(1, 99) },
      pageOnly: true,
    },
    image: {
      group: "block",
      id: true,
      content: "none",
      attrs: {
        file: target,
        alt: line,
        caption: line,
        width: integer(1, 99),
        align: cellAlign,
      },
      required: ["file"],
      pageOnly: true,
    },
    file: {
      group: "block",
      id: true,
      content: "none",
      attrs: { file: target },
      required: ["file"],
      pageOnly: true,
    },
    base: {
      group: "block",
      id: true,
      content: "none",
      attrs: { base: target, view: target },
      required: ["base"],
      pageOnly: true,
    },
    app: {
      group: "block",
      id: true,
      content: "none",
      attrs: { app: target, start: target },
      required: ["app"],
      pageOnly: true,
    },
    board: {
      group: "block",
      id: true,
      content: "none",
      attrs: { board: target },
      required: ["board"],
      pageOnly: true,
    },
    form: {
      group: "block",
      id: true,
      content: "none",
      attrs: { base: target, form: target },
      required: ["base", "form"],
      pageOnly: true,
    },
    // About one entry, whose field starts the rule.
    button: {
      group: "block",
      id: true,
      content: "none",
      attrs: { base: target, field: target, entry: target, label: buttonLabel },
      required: ["base", "field", "entry", "label"],
      pageOnly: true,
    },
    bookmark: {
      group: "block",
      id: true,
      content: "none",
      // Which pairs belong together is checked with the node.
      attrs: { kind: referenceKind, target, href: isAllowedUrl, title: line },
      pageOnly: true,
    },
    hardBreak: { group: "inline", content: "none" },
    reference: {
      group: "inline",
      content: "none",
      attrs: { kind: referenceKind, target },
      required: ["kind", "target"],
    },
    weblink: {
      group: "inline",
      content: "none",
      attrs: { href: isAllowedUrl, title: line },
      required: ["href"],
    },
    mention: {
      group: "inline",
      content: "none",
      attrs: { account: target },
      required: ["account"],
    },
  }),
);

/** The blocks that stand for something of a base. Whoever does not see the base learns nothing of them. */
export const showsBase = (type: unknown) =>
  type === "base" || type === "form" || type === "button";

export const MARKS = new Map<
  string,
  { attrs?: Record<string, Check>; required?: string[] }
>([
  ["bold", {}],
  ["italic", {}],
  ["strike", {}],
  ["code", {}],
  ["underline", {}],
  ["link", { attrs: { href: isAllowedUrl, title: line }, required: ["href"] }],
  ["color", { attrs: { text: color, background: color } }],
]);

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Where a node stands: in the place of a block, among text, or somewhere below an unknown block, whose inside
 * is only counted and kept unique.
 */
export type Place = "block" | "inline" | "opaque";

export function childPlace(node: Record<string, unknown>, place: Place): Place {
  const spec = NODES.get(node.type as string);
  if (!spec || place === "opaque") return "opaque";
  return spec.content === "inline" ||
    spec.content === "text" ||
    spec.content === "code"
    ? "inline"
    : "block";
}

/** Whether a node counts against the block and level limits. */
export function isBlockAt(
  node: Record<string, unknown>,
  place: Place,
): boolean {
  const spec = NODES.get(node.type as string);
  if (node.type === "text" || spec?.group === "inline") return false;
  // A known block among text is an error, but still has to be counted.
  return spec !== undefined || place !== "inline";
}
