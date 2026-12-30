/**
 * The block format as extensions of an editor. Structure and attributes come from the table of the format, so that
 * an editor can neither hold nor write what the format does not know. An attribute without a value is `null`, which
 * y-tiptap leaves out.
 */

import { Mark, Node, type Extensions } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import type {
  DOMOutputSpec,
  Mark as PmMark,
  Node as PmNode,
} from "@tiptap/pm/model";
import { MARKS_ATTRIBUTE } from "@/lib/pages/collab/shape";
import { MARK_ORDER } from "@/lib/pages/format/canonical";
import { isBlockId } from "@/lib/pages/format/ids";
import { MARKS, NODES, type NodeSpec } from "@/lib/pages/format/schema";
import {
  CALLOUT_LABELS,
  CALLOUT_TONES,
  type CalloutKind,
} from "@/lib/pages/format/types";
import type { SchemaName } from "@/lib/pages/format/validate";
import type { UnknownNodeType, UnknownTypes } from "./unknown-types";

type Attrs = Record<string, unknown>;
type Checks = Record<string, (value: unknown) => boolean>;

/** Holds the content of a node whose element has other parts, too. */
const HOLE = "data-content";

const optional = (names: Iterable<string>, dropsOnSplit: string[] = []) =>
  Object.fromEntries(
    [...names].map((name) => [
      name,
      {
        default: null,
        rendered: false,
        parseHTML: () => null,
        keepOnSplit: !dropsOnSplit.includes(name),
      },
    ]),
  );

/** Only what passes the rule of the format, for the element that shows it. */
function shown(checks: Checks | undefined, attrs: Attrs, names: string[]) {
  return Object.fromEntries(
    names.flatMap((name) =>
      attrs[name] !== null && checks?.[name]?.(attrs[name])
        ? [[`data-${name}`, String(attrs[name])]]
        : [],
    ),
  );
}

/** What an element says for the clipboard. A copy of a known block gets an ID of its own. */
function data(type: string, attrs: Attrs) {
  const values = Object.entries(attrs).filter(
    ([name, value]) => value !== null && !(name === "id" && NODES.has(type)),
  );
  return {
    "data-type": type,
    ...(values.length > 0 && {
      "data-attrs": JSON.stringify(Object.fromEntries(values)),
    }),
  };
}

/** Attributes of an element from any clipboard: only those the schema has, with values the format allows. */
function readData(
  element: HTMLElement,
  names: Iterable<string>,
  checks?: Checks,
  required: string[] = [],
): Attrs | false {
  let given: Attrs = {};
  try {
    const parsed: unknown = JSON.parse(element.dataset.attrs ?? "{}");
    if (typeof parsed === "object" && parsed !== null) given = parsed as Attrs;
  } catch {
    // Not from an editor: all of them are missing.
  }
  const attrs = Object.fromEntries(
    [...names].flatMap((name) =>
      Object.hasOwn(given, name) &&
      given[name] !== null &&
      (name === MARKS_ATTRIBUTE
        ? Array.isArray(given[name])
        : (checks?.[name]?.(given[name]) ?? !checks))
        ? [[name, given[name]]]
        : [],
    ),
  );
  return required.every((name) => Object.hasOwn(attrs, name)) && attrs;
}

/** Tags of any other page, tried after the elements of an editor. */
const TAGS: Record<string, [tag: string, attrs?: Attrs][]> = {
  paragraph: [["p"]],
  heading: [1, 2, 3, 4, 5, 6].map((level) => [`h${level}`, { level }]),
  bulletList: [["ul"]],
  orderedList: [["ol"]],
  listItem: [["li"]],
  blockquote: [["blockquote"]],
  codeBlock: [["pre"]],
  table: [["table"]],
  tableRow: [["tr"]],
  tableHeader: [["th"]],
  tableCell: [["td"]],
  horizontalRule: [["hr"]],
  hardBreak: [["br"]],
};

/** An element that shows a node. The look comes from the classes of `page-content`. */
function element(node: PmNode): DOMOutputSpec {
  const type = node.type.name;
  const { attrs } = node;
  const checks = NODES.get(type)?.attrs;
  const own = data(type, attrs);
  const look = (...names: string[]) => shown(checks, attrs, names);
  const styled = { ...own, ...look("color", "background", "align") };
  switch (type) {
    case "paragraph":
      return ["p", styled, 0];
    case "heading": {
      // Below the title of the page, like in its HTML.
      const tag = `h${Math.min(Number(attrs.level) + 2, 6)}`;
      const id = isBlockId(attrs.id) && { id: `block-${attrs.id}` };
      return [tag, { ...styled, ...id }, 0];
    }
    case "bulletList":
      return ["ul", own, 0];
    case "orderedList":
      return ["ol", { ...own, start: attrs.start }, 0];
    case "listItem":
      return ["li", own, 0];
    case "taskList":
      return ["ul", { ...own, "data-block": "tasks" }, 0];
    case "taskItem":
      return ["li", own, ["div", { [HOLE]: "" }, 0]];
    case "blockquote":
      return ["blockquote", own, 0];
    case "codeBlock":
      return ["pre", own, ["code", { [HOLE]: "", spellcheck: "false" }, 0]];
    case "table":
      return [
        "div",
        { ...own, "data-block": "table" },
        ["table", ["tbody", { [HOLE]: "" }, 0]],
      ];
    case "tableRow":
      return ["tr", own, 0];
    case "tableHeader":
    case "tableCell": {
      const { colwidth } = look("colwidth") as { colwidth?: string };
      return [
        type === "tableHeader" ? "th" : "td",
        { ...own, ...look("align"), "data-width": colwidth },
        0,
      ];
    }
    case "horizontalRule":
      return ["hr", own];
    case "callout": {
      const kind = attrs.kind as CalloutKind;
      const name = CALLOUT_LABELS[kind] ?? "";
      const label = `${attrs.icon ?? ""} ${name}`.trim();
      const { "data-color": color } = look("color") as {
        "data-color"?: string;
      };
      return [
        "aside",
        {
          ...own,
          "data-block": "callout",
          ...look("kind"),
          "data-tone": color ?? CALLOUT_TONES[kind],
          "data-emoji": attrs.icon,
        },
        ["p", { contenteditable: "false" }, ["strong", label]],
        [
          "button",
          {
            type: "button",
            contenteditable: "false",
            "data-part": "icon",
            "aria-label": `${name}: Art und Farbe ändern`,
            "data-tip": "Art und Farbe ändern",
          },
        ],
        ["div", { [HOLE]: "" }, 0],
      ];
    }
    case "columns":
    case "column":
      return ["div", { ...own, "data-block": type, ...look("width") }, 0];
    case "details":
    case "detailsSummary":
    case "detailsContent":
      return ["div", { ...own, "data-block": type }, 0];
    case "hardBreak":
      return ["br", own];
    default: {
      const tag = node.isInline ? "span" : "div";
      return node.isLeaf ? [tag, own] : [tag, own, 0];
    }
  }
}

/** The types whose element has the content in one of its parts. */
const HAS_HOLE = new Set(["taskItem", "codeBlock", "table", "callout"]);

/** Content of a known node. An unknown block may stand between its parts, an unknown object in its text. */
function contentOf(
  { content }: NodeSpec,
  { nodes }: UnknownTypes,
): string | undefined {
  const types = [...nodes.values()];
  const strange = types.some((it) => !it.isInline) ? " | unknown" : "";
  const strangeInline = types.some((it) => it.isInline)
    ? " | unknownInline"
    : "";
  switch (content) {
    case "blocks":
      return "block+";
    case "inline":
      return "inline*";
    case "text":
    case "code":
      return `(text${strangeInline})*`;
    case "item":
      return `(paragraph${strange}) block*`;
    case "none":
      return undefined;
  }
  if ("exactly" in content) {
    return content.exactly.map((name) => `(${name}${strange})`).join(" ");
  }
  const { anyOf, min, max = "" } = content;
  return `(${anyOf.join(" | ")}${strange}){${min},${max}}`;
}

function knownNode(name: string, spec: NodeSpec, unknown: UnknownTypes) {
  const { group, attrs: checks = {}, required } = spec;
  const inline = group === "inline";
  const names = [
    ...(spec.id ? ["id"] : []),
    ...(inline ? [MARKS_ATTRIBUTE] : []),
    ...Object.keys(checks),
  ];
  const isCode = spec.content === "code";
  return Node.create({
    name,
    group: `${group} ${inline ? "" : "any"}`.trim(),
    inline,
    content: contentOf(spec, unknown),
    // Those of the format cannot stand on code.
    ...(isCode && { marks: [...unknown.marks.keys()].join(" ") }),
    code: isCode,
    atom: spec.content === "none",
    selectable: spec.content === "none" && name !== "hardBreak",
    defining: /^(heading|blockquote|callout|codeBlock|listItem|taskItem)$/.test(
      name,
    ),
    isolating: /^(table|details|column)/.test(name),
    addAttributes: () => optional(names, ["checked"]),
    parseHTML: () => [
      {
        tag: `[data-type="${name}"]`,
        priority: 60,
        ...(HAS_HOLE.has(name) && { contentElement: `[${HOLE}]` }),
        ...(isCode && { preserveWhitespace: "full" as const }),
        getAttrs: (it) => readData(it, names, checks, required),
      },
      ...(TAGS[name] ?? []).map(([tag, attrs]) => ({
        tag,
        ...(isCode && { preserveWhitespace: "full" as const }),
        attrs: attrs ?? {},
      })),
    ],
    renderHTML: ({ node }) => element(node),
  });
}

function unknownNode(
  name: string,
  { isInline, attrs, holds }: UnknownNodeType,
) {
  const names = [
    ...new Set([...(isInline ? [MARKS_ATTRIBUTE] : ["id"]), ...attrs]),
  ];
  return Node.create({
    name,
    group: isInline ? "inline unknownInline" : "block unknown any",
    inline: isInline,
    content: holds.has("text")
      ? "inline*"
      : holds.has("blocks")
        ? "any*"
        : undefined,
    atom: true,
    addAttributes: () => optional(names),
    parseHTML: () => [
      {
        tag: `[data-type="${CSS.escape(name)}"]`,
        priority: 60,
        getAttrs: (it) => readData(it, names),
      },
    ],
    renderHTML: ({ node }) => element(node),
  });
}

const MARK_TAGS: Record<string, string[]> = {
  bold: ["strong", "b"],
  italic: ["em", "i"],
  strike: ["s", "del"],
  code: ["code"],
  underline: ["u"],
};

function markElement({ type: { name }, attrs }: PmMark): DOMOutputSpec {
  const checks = MARKS.get(name)?.attrs;
  if (name === "link") {
    const { href, title } = attrs;
    if (!checks!.href!(href)) return ["span", 0];
    return ["a", { href, title, rel: "noopener noreferrer" }, 0];
  }
  if (name === "color") {
    return [
      "span",
      {
        "data-mark": name,
        ...(checks!.text!(attrs.text) && { "data-color": attrs.text }),
        ...(checks!.background!(attrs.background) && {
          "data-background": attrs.background,
        }),
      },
      0,
    ];
  }
  const tag = MARK_TAGS[name]?.[0];
  if (tag) return [tag, 0];
  return ["span", { ...data(name, attrs), "data-mark": name }, 0];
}

/** As the editor shows a link. What is copied comes from `markElement` and keeps its title. */
function linkView({ mark }: { mark: PmMark }) {
  const view = DOMSerializer.renderSpec(document, markElement(mark));
  const dom = view.dom as HTMLElement;
  if (dom.title) {
    dom.dataset.tip = dom.title;
    dom.setAttribute("aria-description", dom.title);
    dom.removeAttribute("title");
  }
  return { dom, contentDOM: view.contentDOM as HTMLElement };
}

function knownMark(name: string) {
  const { attrs: checks = {} } = MARKS.get(name)!;
  const read = (it: HTMLElement, from: Record<string, string | null>) => {
    const attrs = Object.fromEntries(
      Object.keys(checks).flatMap((key) =>
        checks[key]!(from[key]) ? [[key, from[key]]] : [],
      ),
    );
    return Object.keys(attrs).length > 0 && attrs;
  };
  return Mark.create({
    name,
    inclusive: name !== "link",
    addAttributes: () => optional(Object.keys(checks)),
    parseHTML: () =>
      name === "link"
        ? [
            {
              // A short id that a reader or an editor shows as a link is only text.
              tag: 'a[href]:not([data-kind="task"])',
              getAttrs: (it) => {
                const href = it.getAttribute("href");
                return (
                  checks.href!(href) &&
                  read(it, {
                    href,
                    // The editor itself shows it as data-tip.
                    title:
                      it.getAttribute("title") ?? it.getAttribute("data-tip"),
                  })
                );
              },
            },
          ]
        : name === "color"
          ? [
              {
                tag: "span[data-mark=color]",
                getAttrs: ({ dataset }) =>
                  read(dataset as never, {
                    text: dataset.color ?? null,
                    background: dataset.background ?? null,
                  }),
              },
            ]
          : MARK_TAGS[name]!.map((tag) => ({ tag })),
    renderHTML: ({ mark }) => markElement(mark),
    ...(name === "link" && { addMarkView: () => linkView }),
  });
}

const unknownMark = (name: string, attrs: Set<string>) =>
  Mark.create({
    name,
    // The same text may have it more than once.
    excludes: "",
    addAttributes: () => optional(attrs),
    parseHTML: () => [
      {
        tag: `span[data-mark="${CSS.escape(name)}"]`,
        getAttrs: (it) => readData(it, attrs),
      },
    ],
    renderHTML: ({ mark }) => markElement(mark),
  });

/** The paragraph is the first block, so it is what an editor adds where a block is missing. */
export const formatExtensions = (
  unknown: UnknownTypes,
  schema: SchemaName,
): Extensions => [
  Node.create({ name: "doc", topNode: true, content: "block+" }),
  Node.create({ name: "text", group: "inline" }),
  ...[...NODES]
    .filter(([, { pageOnly }]) => schema === "page" || !pageOnly)
    .map(([name, spec]) => knownNode(name, spec, unknown)),
  ...[...unknown.nodes].map(([name, type]) => unknownNode(name, type)),
  ...MARK_ORDER.map(knownMark),
  ...[...unknown.marks].map(([name, attrs]) => unknownMark(name, attrs)),
];
