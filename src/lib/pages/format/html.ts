/**
 * Blocks to HTML. The blocks are not trusted, whether they were checked when written or not: every attribute is
 * checked again with the rules of the format, what cannot be checked is dropped or shown as text, and the result
 * runs through an allow list.
 */

import type { Element, ElementContent, Properties, Root } from "hast";
import { sanitize, type Schema } from "hast-util-sanitize";
import { toHtml } from "hast-util-to-html";
import type {
  PublicBaseCell,
  PublicBaseContent,
} from "../../bases/public-format";
import { COLORS } from "../../catalogs/rules";
import type { ScanStatus } from "../../files/shown";
import { symbolImagePath, type PageSymbol } from "../../symbols/rules";
import { isBlockId } from "./ids";
import { MAX_DEPTH } from "./limits";
import { isObject, MARKS, NODES } from "./schema";
import {
  cutAtShortIds,
  runsOf,
  shortIdLink,
  type ShortIdTask,
} from "./short-ids";
import {
  CALLOUT_LABELS,
  PALETTE,
  type ReferenceKind,
  CALLOUT_TONES,
  type CalloutKind,
  type PaletteColor,
} from "./types";
import { isAllowedUrl } from "./url";
import { describeUnknown, textInside } from "./write";
import {
  DELETED_TITLE,
  NO_TITLE,
  type TitleKind,
  type Titles,
} from "./write-inline";

export interface HtmlOptions {
  titles?: Titles;
  /** What the virus scan says about a file the reader sees, unless it is clean. */
  scans?: (fileId: string) => ScanStatus | undefined;
  /** Address of an object in the UI. Without one, its title stands without a link. Files need none. */
  href?: (kind: TitleKind, id: string) => string | undefined;
  /** Address of the content of a file. Without one it is the usual one. */
  fileUrl?: (id: string) => string | undefined;
  /** The status of a task the reader may see, behind its title. */
  statuses?: (id: string) => string | undefined;
  /** Colour and sign of that status, which make it a label. */
  statusLooks?: (
    id: string,
  ) => { statusColor?: string; statusMark?: string } | undefined;
  /** The task that a short id in the text leads to for the reader. Without it, or a task, the text stays as it is. */
  shortIds?: (shortId: string) => ShortIdTask | undefined;
  /** Name of the project or teamspace of a target the reader may see, for its card. */
  places?: (kind: TitleKind, id: string) => string | undefined;
  /** The symbol of a target the reader may see. An icon needs `withSymbols` of the interface. */
  symbols?: (kind: TitleKind, id: string) => PageSymbol | undefined;
  /** Address of the picture of a board the reader may see. Without one only its name is shown. */
  pictures?: (boardId: string) => string | undefined;
  /** Of an app the reader may see, the ids of its pages that the reader gets. */
  appPages?: (appId: string) => readonly string[] | undefined;
  /** The interface puts what a block shows of a base or an app into it, so the block names that. */
  live?: boolean;
  /** What a public page shows of the base of a block. */
  publicBases?: (block: Node) => PublicBase | undefined;
  /** The stored preview of a foreign address. Without one the address stands there. */
  previews?: (href: string) => LinkCard | undefined;
  /**
   * For a comparison: what happened to a node, in small letters. Added and removed text becomes `ins` and `del`,
   * everything else gets `data-change`. Blocks have no `id` then, because both states may stand on one page.
   */
  changes?: ReadonlyMap<unknown, string>;
  /** Shown by the interface and not handed out: a title becomes what src/app/_ui/tooltips.tsx shows. */
  inInterface?: boolean;
}

/** What a stored preview says about a foreign page. Pictures are addresses of this instance. */
export type LinkCard = {
  title: string | null;
  description: string | null;
  siteName: string | null;
  image: string | null;
  icon: string | null;
};

/** A base on a public page. `withheld`: what stands in the place of a value. */
export type PublicBase = {
  name: string;
  table: string;
  content: Omit<PublicBaseContent, "groups"> & {
    groups: {
      name: string | null | { withheld: string };
      rows: (PublicBaseCell | { withheld: string })[][];
    }[];
  };
};

type Node = Record<string, unknown>;

/**
 * A mark that only `publishPage` sets, on the note in the place of something hidden. The same for
 * everything, so that it tells nothing about what was there.
 */
export const WITHHELD = "withheld";

/** What stands on a card for a target without a place of its own. */
const KIND_LABELS: Record<ReferenceKind, string> = {
  page: "Seite",
  task: "Aufgabe",
  project: "Projekt",
  teamspace: "Teamspace",
  file: "Datei",
};

const SCAN_NOTES: Partial<Record<ScanStatus, string>> = {
  pending: "Wird auf Viren geprüft. Andere sehen die Datei noch nicht.",
  unscanned:
    "Ungeprüft. Ob die Datei Schadsoftware enthält, ist nicht bekannt.",
  blocked: "Gesperrt: In dieser Datei wurde Schadsoftware gefunden.",
};

/**
 * Nesting of nodes, which bounds the recursion here and in both libraries. A valid page stays well below: a block
 * level takes at most two nodes. What lies deeper is shown as text.
 */
const MAX_NESTING = 4 * MAX_DEPTH;

const FILE_URL =
  /^\/api\/(v1\/(shared-pages\/[0-9a-f-]{36}\/)?|inspections\/[0-9a-f-]{36}\/)files\/[A-Za-z0-9_-]{1,64}\/content$/;
/** By the link, and on the domain of a teamspace. */
const PUBLIC_FILE_URL =
  /^\/(s\/[A-Za-z0-9_-]{1,64}\/[0-9a-f-]{36}\/dateien|dateien\/[0-9a-f-]{36})\/[0-9a-f-]{36}$/;
const PREVIEW_URL =
  /^\/api\/v1\/workspaces\/[0-9a-f-]{36}\/link-previews\/[0-9a-f-]{36}\/(image|icon)$/;
const BOARD_PICTURE_URL =
  /^\/api\/v1\/boards\/[A-Za-z0-9_-]{1,64}\/svg(\?v=\d+-\d+)?$/;
/** The format takes other ids as well, but no base has one. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Of a page of an app. */
const APP_PAGE = /^[a-z][a-z0-9]{11}$/;
const SYMBOL_IMAGE_URL = /^\/api\/symbol-images\/[0-9a-f-]{36}$/;
const SYMBOL_ICON = /^#symbol-[a-z0-9-]{1,60}$/;
const SYMBOL_COLOR = /^#[0-9a-f]{6}$/;
const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];

const colors = [
  ["dataColor", ...PALETTE],
  ["dataBackground", ...PALETTE],
] satisfies NonNullable<Schema["attributes"]>[string];
const align = ["dataAlign", "left", "center", "right"] satisfies [
  string,
  ...string[],
];
const width = ["dataWidth", /^\d{1,5}$/] satisfies [string, RegExp];
const styled = ["dataBlock", ...colors, align];

const SCHEMA: Schema = {
  tagNames: [
    ..."p br strong em s code u span a ul ol li blockquote pre table tbody tr th td hr".split(
      " ",
    ),
    ..."aside details summary div figure img figcaption ins del".split(" "),
    "svg",
    "use",
    ...HEADINGS,
  ],
  attributes: {
    "*": [["dataChange", /^[a-z ]{1,50}$/]],
    ...Object.fromEntries(HEADINGS.map((tag) => [tag, ["id", ...styled]])),
    p: ["id", ...styled, "dataPart"],
    tr: ["id"],
    span: [
      "dataBlock",
      "dataKind",
      "dataStatus",
      "dataMark",
      "dataSymbol",
      ["dataOption", ...COLORS],
      ...colors,
    ],
    svg: ["dataPart", "viewBox", "ariaHidden", ["dataColor", SYMBOL_COLOR]],
    use: [["href", SYMBOL_ICON]],
    a: [
      "href",
      "ariaLabel",
      "title",
      "dataKind",
      "dataStatus",
      "dataMark",
      "dataPart",
      ["rel", "noopener", "noreferrer"],
      ["target", "_blank"],
    ],
    img: [
      [
        "src",
        FILE_URL,
        PUBLIC_FILE_URL,
        PREVIEW_URL,
        BOARD_PICTURE_URL,
        SYMBOL_IMAGE_URL,
      ],
      "alt",
      ["loading", "lazy"],
      "dataPart",
    ],
    ul: ["dataBlock"],
    ol: ["start"],
    li: [["dataChecked", "true", "false"]],
    th: [align, width, ["scope", "col"]],
    td: [align, width],
    code: ["dataLanguage"],
    aside: ["dataBlock", "dataKind", ["dataTone", ...PALETTE], "dataEmoji"],
    div: ["dataBlock", "dataKind", "dataExternal", width],
    figure: [
      "dataBlock",
      ["dataBase", UUID],
      ["dataView", UUID],
      ["dataApp", UUID],
      ["dataStart", APP_PAGE],
      ["dataForm", UUID],
      ["dataField", UUID],
      ["dataEntry", UUID],
      "dataLabel",
      align,
      width,
    ],
  },
  // A prefix, so that no ID can stand for a property of the document.
  clobber: ["id"],
  clobberPrefix: "block-",
  protocols: { href: ["http", "https", "mailto", "tel"], src: [] },
  strip: ["script", "style"],
};

const text = (value: string): ElementContent => ({
  type: "text",
  value: value.toWellFormed().replace(/(?![\n\t\r])\p{Cc}/gu, " "),
});

const el = (
  tagName: string,
  properties: Properties = {},
  children: ElementContent[] = [],
): Element => ({ type: "element", tagName, properties, children });

const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value == null ? [] : [value];

/** The content of a node, with a text it should not have, so that nothing readable is lost. */
const contentOf = (node: Node): unknown[] =>
  typeof node.text === "string" && node.type !== "text"
    ? [node.text, ...list(node.content)]
    : list(node.content);

const typeOf = (node: unknown): string =>
  isObject(node) && typeof node.type === "string" ? node.type : "";

const attrsOf = (node: Node): Node => (isObject(node.attrs) ? node.attrs : {});

/** An attribute of a node or mark, if it passes the rule of the format. */
function attr<T = string>(
  spec: { attrs?: Record<string, (value: unknown) => boolean> } | undefined,
  node: Node,
  name: string,
): T | undefined {
  const attrs = attrsOf(node);
  return Object.hasOwn(attrs, name) && spec?.attrs?.[name]?.(attrs[name])
    ? (attrs[name] as T)
    : undefined;
}

const nodeAttr = <T = string>(node: Node, name: string) =>
  attr<T>(NODES.get(typeOf(node)), node, name);

/** An attribute that is only read, so any string will do. */
const readable = (node: Node, name: string): string => {
  const value = attrsOf(node)[name];
  return typeof value === "string" ? value : "";
};

const fileUrl = (id: string, options: HtmlOptions) =>
  options.fileUrl?.(id) ?? `/api/v1/files/${encodeURIComponent(id)}/content`;

function link(href: string, children: ElementContent[], title?: string) {
  const rel = href.startsWith("/") ? undefined : ["noopener", "noreferrer"];
  return el("a", { href, title, rel }, children);
}

const hasLink = (node: ElementContent): boolean =>
  node.type === "element" &&
  (node.tagName === "a" || node.children.some(hasLink));

/** The title of an object the reader may see, with a link to it where there is an address. */
function pointer(
  kind: TitleKind,
  id: string | undefined,
  options: HtmlOptions,
): ElementContent {
  const title = id === undefined ? undefined : options.titles?.(kind, id);
  // Without a title the reader learns nothing about the target, not even its ID.
  if (id === undefined || typeof title !== "string" || !title.trim()) {
    return text(title === null ? DELETED_TITLE : NO_TITLE);
  }
  const own = options.href?.(kind, id);
  // A file without an address in the interface, as in an export, leads to its content.
  const href =
    kind === "file" && !isAllowedUrl(own) ? fileUrl(id, options) : own;
  const shown = isAllowedUrl(href) ? link(href, [text(title)]) : text(title);
  const status = kind === "task" ? options.statuses?.(id) : undefined;
  if (!status) return shown;
  const state = statusOfTask(status, id, options);
  return el("span", {}, [shown, text(" "), state]);
}

function statusOfTask(status: string, id: string, options: HtmlOptions) {
  const look = options.statusLooks?.(id);
  return el(
    "span",
    {
      dataStatus: look?.statusColor ?? "",
      ...(look?.statusMark && { dataMark: look.statusMark }),
    },
    [text(status)],
  );
}

/** What stands before a title instead of the sign of its kind. Without the title there is nothing. */
function symbolOf(
  kind: TitleKind | undefined,
  id: string | undefined,
  { titles, symbols }: HtmlOptions,
): Element | undefined {
  if (!kind || id === undefined || !titles?.(kind, id)) return undefined;
  const symbol = symbols?.(kind, id);
  if (symbol?.imageId) {
    return picture(symbolImagePath(symbol.imageId), "symbol");
  }
  if (!symbol?.icon) return undefined;
  return symbolIcon(symbol.icon, symbol.color);
}

/** One icon of the symbol library, as `withSymbols` of the interface completes it. */
const symbolIcon = (icon: string, color?: string | null): Element =>
  el(
    "svg",
    {
      dataPart: "symbol",
      viewBox: "0 0 24 24",
      ariaHidden: "true",
      dataColor: color ?? undefined,
    },
    [el("use", { href: `#symbol-${icon}` })],
  );

const reference = (node: Node, options: HtmlOptions) => {
  // A bookmark has the same two attributes.
  const spec = NODES.get("reference");
  const kind = attr<ReferenceKind>(spec, node, "kind");
  const target = attr(spec, node, "target");
  const symbol = symbolOf(kind, target, options);
  return el("span", { dataKind: kind, dataSymbol: symbol && "" }, [
    ...(symbol ? [symbol] : []),
    kind ? pointer(kind, target, options) : text(NO_TITLE),
  ]);
};

const isForeign = (href: string) => /^(https?|mailto|tel):/i.test(href);

/** Shown with every foreign link, because a title can deceive. */
const hostOf = (href: string) =>
  isForeign(href) ? new URL(href).hostname : "";

/** A link of a chip or card: it opens beside this instance and names where it leads. */
function foreignLink(
  href: string,
  children: ElementContent[],
  dataKind?: string,
) {
  const foreign = isForeign(href);
  return el(
    "a",
    {
      href,
      title: hostOf(href) || undefined,
      dataKind,
      rel: foreign ? ["noopener", "noreferrer"] : undefined,
      target: foreign ? "_blank" : undefined,
    },
    children,
  );
}

const picture = (src: string, part: string) =>
  el("img", { src, alt: "", loading: "lazy", dataPart: part });

/** The address of a weblink or bookmark with what is stored about it. */
function linked(node: Node, options: HtmlOptions) {
  const href = attr(NODES.get("weblink"), node, "href");
  const preview = href === undefined ? undefined : options.previews?.(href);
  const label =
    readable(node, "title") || preview?.title || readable(node, "href");
  return { href, preview, label };
}

/** The chip of a foreign address. */
function weblink(node: Node, options: HtmlOptions): ElementContent {
  const { href, preview, label } = linked(node, options);
  if (!href) return el("span", {}, [text(label)]);
  const icon = preview?.icon ? [picture(preview.icon, "icon")] : [];
  return foreignLink(href, [...icon, text(label)], "web");
}

const part = (name: string, children: ElementContent[]) =>
  el("p", { dataPart: name }, children);

/** The card of a foreign address. */
function externalCard(node: Node, options: HtmlOptions): ElementContent[] {
  const { href, preview, label } = linked(node, options);
  if (!href) return [part("title", [text(label)])];
  const result: ElementContent[] = preview?.image
    ? [picture(preview.image, "image")]
    : [];
  result.push(part("title", [foreignLink(href, [text(label)])]));
  if (preview?.description) {
    result.push(part("description", [text(preview.description)]));
  }
  const host = hostOf(href);
  const site = [preview?.siteName, host].filter(Boolean).join(" · ");
  if (site) {
    const icon = preview?.icon ? [picture(preview.icon, "icon")] : [];
    result.push(part("site", [...icon, text(site)]));
  }
  return result;
}

/** The card of an object of this instance: title, place and for a task its status. */
function ownCard(node: Node, options: HtmlOptions): ElementContent[] {
  const spec = NODES.get("reference");
  const kind = attr<ReferenceKind>(spec, node, "kind");
  const target = attr(spec, node, "target");
  if (!kind) return [part("title", [text(NO_TITLE)])];
  const title = pointer(kind, target, { ...options, statuses: undefined });
  const symbol = symbolOf(kind, target, options);
  const result = [part("title", [...(symbol ? [symbol] : []), title])];
  // Without the title the reader learns neither the place nor the status.
  if (target === undefined || !options.titles?.(kind, target)) return result;
  const place = options.places?.(kind, target) ?? KIND_LABELS[kind];
  const status = kind === "task" ? options.statuses?.(target) : undefined;
  result.push(
    part("site", [
      text(place),
      ...(status ? [text(" · "), statusOfTask(status, target, options)] : []),
    ]),
  );
  return result;
}

/** What stands before the name of a board without a symbol of its own. */
const BOARD_SYMBOL: PageSymbol = { icon: "layers", color: null, imageId: null };

/** A board of this instance: its name and place, the way to it and its picture. */
function boardCard(node: Node, options: HtmlOptions): ElementContent[] {
  const id = nodeAttr(node, "board");
  const title = id === undefined ? undefined : options.titles?.("board", id);
  if (id === undefined || typeof title !== "string" || !title.trim()) {
    const gone = title === null ? DELETED_TITLE : NO_TITLE;
    return [part("title", [text(`Board: ${gone}`)])];
  }
  const symbol = symbolOf("board", id, {
    ...options,
    // In place of the sign that the style sheet gives other kinds.
    symbols:
      options.symbols &&
      ((kind, it) => options.symbols!(kind, it) ?? BOARD_SYMBOL),
  });
  const place = options.places?.("board", id);
  const href = options.href?.("board", id);
  const src = options.pictures?.(id);
  return [
    part("title", [...(symbol ? [symbol] : []), text(title)]),
    ...(place ? [part("site", [text(place)])] : []),
    ...(isAllowedUrl(href)
      ? [
          el("a", { href, ariaLabel: `Öffnen: ${title}`, dataPart: "open" }, [
            text("Öffnen"),
          ]),
        ]
      : []),
    ...(src
      ? [
          el("img", {
            src,
            alt: `Vorschau von ${title}`,
            loading: "lazy",
            dataPart: "preview",
          }),
        ]
      : []),
  ];
}

type Cell = PublicBase["content"]["groups"][number]["rows"][number][number];

const isAddress = (href: string) =>
  /^https?:\/\//i.test(href) && URL.canParse(href);

function cellContent(cell: Cell): ElementContent[] {
  if (!cell) return [];
  if ("withheld" in cell) {
    return [el("span", { dataBlock: WITHHELD }, [text(cell.withheld)])];
  }
  if ("options" in cell) {
    return cell.options.map(({ name, color, icon }) =>
      el("span", { dataOption: color }, [
        ...(icon ? [symbolIcon(icon)] : []),
        text(name),
      ]),
    );
  }
  return [
    "href" in cell && isAddress(cell.href)
      ? link(cell.href, [text(cell.text)])
      : text(cell.text),
  ];
}

/** The entries of a base on a public page, as a table, a list or cards, each with its groups. */
function publicBase({ name, table, content }: PublicBase): ElementContent[] {
  const { presentation, columns, groups, more } = content;
  const [title, ...beside] = columns;
  const asTable = (rows: Cell[][]) =>
    el("table", {}, [
      el("tbody", {}, [
        el(
          "tr",
          {},
          columns.map((column) => el("th", { scope: "col" }, [text(column)])),
        ),
        ...rows.map((row) =>
          el(
            "tr",
            {},
            row.map((cell) => el("td", {}, cellContent(cell))),
          ),
        ),
      ]),
    ]);
  const asItems = (rows: Cell[][]) =>
    el(
      "ul",
      { dataBlock: presentation === "list" ? "entries" : "cards" },
      rows.map(([first, ...values]) =>
        el("li", {}, [
          el("p", { dataPart: "entry" }, [
            el(
              "strong",
              {},
              first ? cellContent(first) : [text(`${title}: ohne Wert`)],
            ),
          ]),
          ...values.flatMap((cell, at) =>
            cell
              ? el("p", { dataPart: "value" }, [
                  text(`${beside[at]}: `),
                  ...cellContent(cell),
                ])
              : [],
          ),
        ]),
      ),
    );
  return [
    el("p", { dataPart: "title" }, [text(`${name} · ${table}`)]),
    ...(groups.length === 0 && !more
      ? [el("p", {}, [text("Keine Einträge.")])]
      : []),
    ...groups.flatMap(({ name: group, rows }) => [
      ...(group === null
        ? []
        : [
            el(
              "p",
              { dataPart: "group" },
              cellContent(typeof group === "string" ? { text: group } : group),
            ),
          ]),
      presentation === "table" ? asTable(rows) : asItems(rows),
    ]),
    ...(more
      ? [
          el("p", { dataPart: "more" }, [
            text("Es gibt weitere Einträge, die hier nicht stehen."),
          ]),
        ]
      : []),
  ];
}

/** Each known mark once, from the inside to the outside. */
function withMarks(inner: ElementContent, value: unknown): ElementContent {
  const marks = new Map<string, Node>();
  for (const mark of list(value)) {
    if (isObject(mark) && !marks.has(typeOf(mark))) {
      marks.set(typeOf(mark), mark);
    }
  }
  let result = inner;
  if (marks.has(WITHHELD)) {
    result = el("span", { dataBlock: WITHHELD }, [result]);
  }
  for (const [type, tag] of [
    ["code", "code"],
    ["strike", "s"],
    ["italic", "em"],
    ["bold", "strong"],
    ["underline", "u"],
  ] as const) {
    if (marks.has(type)) result = el(tag, {}, [result]);
  }
  const color = marks.get("color");
  if (color) {
    const spec = MARKS.get("color");
    const dataColor = attr(spec, color, "text");
    const dataBackground = attr(spec, color, "background");
    if (dataColor || dataBackground) {
      result = el("span", { dataColor, dataBackground }, [result]);
    }
  }
  const anchor = marks.get("link");
  if (anchor && !hasLink(result)) {
    const spec = MARKS.get("link");
    const href = attr(spec, anchor, "href");
    if (href) result = link(href, [result], attr(spec, anchor, "title"));
  }
  return result;
}

/** The nodes with their text cut at the short ids that lead to a task, and the links in place of these. */
function withShortIds(values: unknown[], { shortIds, changes }: HtmlOptions) {
  const links = new Map<unknown, Element>();
  // A comparison cuts the text by its words.
  if (!shortIds || changes) return { nodes: values, links };
  const cuts = cutAtShortIds(runsOf(values), (id) => shortIdLink(shortIds(id)));
  const nodes = values.flatMap((node, index) => {
    const pieces = cuts.get(index);
    if (!pieces) return [node];
    return pieces.map(({ text: value, link: attrs }) => {
      const piece = { ...(node as Node), text: value };
      if (attrs) {
        const element = link(attrs.href, [text(value)], attrs.title);
        Object.assign(element.properties, {
          dataKind: attrs["data-kind"],
          dataStatus: attrs["data-status"],
          dataMark: attrs["data-mark"],
        });
        links.set(piece, element);
      }
      return piece;
    });
  });
  return { nodes, links };
}

/** Flat: nothing among text holds further nodes. */
function inline(values: unknown[], options: HtmlOptions): ElementContent[] {
  const result: ElementContent[] = [];
  const { nodes, links } = withShortIds(values, options);
  for (const node of nodes) {
    if (typeof node === "string") result.push(text(node));
    if (!isObject(node)) continue;
    const type = typeOf(node);
    let own: ElementContent;
    if (type === "text") {
      own =
        links.get(node) ?? text(typeof node.text === "string" ? node.text : "");
    } else if (type === "hardBreak") {
      own = el("br");
    } else if (type === "reference") {
      own = reference(node, options);
    } else if (type === "weblink") {
      own = weblink(node, options);
    } else if (type === "mention") {
      own = el("span", { dataKind: "mention" }, [
        pointer("account", nodeAttr(node, "account"), options),
      ]);
    } else if (!type || NODES.has(type)) {
      // No block can stand among text, so only its text is shown.
      result.push(text(textInside([node])));
      continue;
    } else {
      own = el("span", { dataBlock: "unknown" }, [
        text(describeUnknown({ type, content: contentOf(node) })),
      ]);
    }
    const marked = withMarks(own, node.marks);
    const change = options.changes?.get(node);
    if (change === "added") result.push(el("ins", {}, [marked]));
    else if (change === "removed") result.push(el("del", {}, [marked]));
    else if (change) result.push(el("span", { dataChange: change }, [marked]));
    else result.push(marked);
    // Content that should not be there. An unknown object has shown it already.
    if (own.type === "element" && own.properties.dataBlock) continue;
    const rest = textInside(
      type === "text" ? list(node.content) : contentOf(node),
    );
    if (rest) result.push(text(rest));
  }
  return result;
}

export interface Heading {
  /** ID of the element, the target of a jump. */
  id: string;
  /** Of the block, 1 to 6. */
  level: number;
  text: string;
}

const textOf = (node: ElementContent): string =>
  node.type === "text"
    ? node.value
    : node.type === "element"
      ? node.children.map(textOf).join("")
      : "";

/**
 * Fits the checked tree into a page of the interface, below its title: headings start two levels
 * lower, and what scrolls sideways can be reached with the keyboard. Returns the headings.
 */
function embed(tree: Root): Heading[] {
  const headings: Heading[] = [];
  function walk(element: Element): Element {
    const depth = HEADINGS.indexOf(element.tagName) + 1;
    if (depth) {
      element.tagName = HEADINGS[Math.min(depth + 2, HEADINGS.length) - 1]!;
      const { id } = element.properties;
      const value = textOf(element).trim();
      if (typeof id === "string" && value) {
        headings.push({ id, level: depth, text: value });
      }
    }
    element.children = element.children.map((child) =>
      child.type === "element" ? walk(child) : child,
    );
    const scrolls = { tabIndex: 0, role: "group" };
    if (element.tagName === "pre") {
      Object.assign(element.properties, scrolls, { ariaLabel: "Code" });
    }
    return element.tagName === "table"
      ? el("div", { dataBlock: "table", ariaLabel: "Tabelle", ...scrolls }, [
          element,
        ])
      : element;
  }
  tree.children = tree.children.map((child) =>
    child.type === "element" ? walk(child) : child,
  );
  return headings;
}

/**
 * HTML of the blocks of a page, as a fragment. `titles` gives the names of the objects a page points to; one
 * without a name reads as not available and is not linked.
 */
export function pageToHtml(page: unknown, options: HtmlOptions = {}): string {
  const tree = pageTree(page, options);
  if (options.inInterface) explain(tree);
  return toHtml(tree);
}

/** The same for a page of the interface, with the headings to jump to. */
export function pageToEmbeddedHtml(
  page: unknown,
  options: HtmlOptions = {},
): { html: string; headings: Heading[] } {
  const tree = pageTree(page, options);
  const headings = embed(tree);
  explain(tree);
  return { html: toHtml(tree), headings };
}

/** After the allow list, which keeps `title`: a screen reader hears it from the description. */
function explain(node: Root | ElementContent) {
  if (node.type === "element" && typeof node.properties.title === "string") {
    const { title } = node.properties;
    delete node.properties.title;
    node.properties.dataTip = title;
    node.properties["aria-description"] = title;
  }
  if ("children" in node) (node.children as ElementContent[]).forEach(explain);
}

/** The blocks as a tree that has passed the allow list. */
function pageTree(page: unknown, options: HtmlOptions): Root {
  const ids = new Set<string>();
  const scanNote = (file: string | undefined): Element[] => {
    // Only about a file whose name the reader learns.
    const state =
      file === undefined || !options.titles?.("file", file)
        ? undefined
        : options.scans?.(file);
    const note = state && SCAN_NOTES[state];
    return note ? [el("p", { dataBlock: "scan" }, [text(note)])] : [];
  };
  /** Where a heading, or a notification about a mention, leads to. Each only once. */
  const anchor = (node: Node): string | undefined => {
    const { id } = attrsOf(node);
    if (options.changes || !isBlockId(id) || ids.has(id)) return undefined;
    ids.add(id);
    return id;
  };
  const mentions = (content: unknown[]) =>
    content.some((it) => typeOf(it) === "mention");
  const withChange = (node: unknown, element: Element): Element => {
    const dataChange = options.changes?.get(node);
    if (dataChange) element.properties.dataChange = dataChange;
    return element;
  };

  function blocks(values: unknown[], level: number): ElementContent[] {
    const result: ElementContent[] = [];
    for (const value of values) {
      for (const child of block(value, level + 1)) result.push(child);
    }
    return result;
  }

  function block(node: unknown, level: number): ElementContent[] {
    return write(node, level).map((it) =>
      it.type === "element" ? withChange(node, it) : it,
    );
  }

  function write(node: unknown, level: number): ElementContent[] {
    if (level > MAX_NESTING || typeof node === "string") {
      const value = textInside([node]);
      return value.trim() ? [el("p", {}, [text(value)])] : [];
    }
    if (!isObject(node)) return [];
    const type = typeOf(node);
    const spec = NODES.get(type);
    const content = contentOf(node);
    if (type === "text" || spec?.group === "inline") {
      return [el("p", {}, inline([node], options))];
    }
    if (!spec) {
      if (!type) return blocks(content, level);
      return [
        el("div", { dataBlock: "unknown" }, [
          el("p", {}, [el("strong", {}, [text("Unbekannter Baustein")])]),
          el("p", {}, [text(describeUnknown({ type, content }))]),
        ]),
      ];
    }
    const style = () => ({
      dataColor: nodeAttr(node, "color"),
      dataBackground: nodeAttr(node, "background"),
      dataAlign: nodeAttr(node, "align"),
    });
    const box = (tag: string, properties: Properties = {}) => [
      el(tag, properties, blocks(content, level)),
    ];
    /** A block without content; content it should not have follows it. */
    const leaf = (element: Element) => [element, ...blocks(content, level)];
    const labelled = (name: string, label: string, child: ElementContent) =>
      leaf(el("p", { dataBlock: name }, [text(`${label}: `), child]));

    switch (type) {
      case "paragraph":
        return [
          el(
            "p",
            { id: mentions(content) ? anchor(node) : undefined, ...style() },
            inline(content, options),
          ),
        ];
      case "heading": {
        const depth = nodeAttr<number>(node, "level");
        const id = anchor(node);
        return [
          el(
            depth ? HEADINGS[depth - 1]! : "p",
            { id: depth ? id : undefined, ...style() },
            inline(content, options),
          ),
        ];
      }
      case "bulletList":
        return [el("ul", {}, items(content, level))];
      case "orderedList":
        return [
          el(
            "ol",
            { start: nodeAttr<number>(node, "start") },
            items(content, level),
          ),
        ];
      case "taskList":
        return [el("ul", { dataBlock: "tasks" }, items(content, level))];
      case "blockquote":
        return box("blockquote");
      case "codeBlock":
        return [
          el("pre", {}, [
            el("code", { dataLanguage: nodeAttr(node, "language") }, [
              ...(content.some((it) => options.changes?.has(it))
                ? inline(content, options)
                : [text(textInside(content))]),
            ]),
          ]),
        ];
      case "table":
        return [el("table", {}, [el("tbody", {}, rows(content, level))])];
      case "horizontalRule":
        return leaf(el("hr"));
      case "callout": {
        const kind = nodeAttr<CalloutKind | undefined>(node, "kind");
        const icon = readable(node, "icon");
        const label = `${icon} ${CALLOUT_LABELS[kind ?? "note"]}`.trim();
        const dataTone =
          kind &&
          (nodeAttr<PaletteColor | undefined>(node, "color") ??
            CALLOUT_TONES[kind]);
        const dataEmoji = icon || undefined;
        return [
          el(
            "aside",
            { dataBlock: "callout", dataKind: kind, dataTone, dataEmoji },
            [
              el("p", {}, [el("strong", {}, [text(label)])]),
              ...blocks(content, level),
            ],
          ),
        ];
      }
      case "details": {
        const first = content.findIndex((c) => typeOf(c) === "detailsSummary");
        const summary = content[first];
        const title = isObject(summary)
          ? inline(contentOf(summary), options)
          : [];
        const rest = content.filter((_, index) => index !== first);
        return [
          el("details", {}, [
            el("summary", {}, title.length ? title : [text("Details")]),
            ...blocks(rest, level),
          ]),
        ];
      }
      case "columns":
        return box("div", { dataBlock: "columns" });
      case "column":
        return box("div", {
          dataBlock: "column",
          dataWidth: nodeAttr<number>(node, "width")?.toString(),
        });
      case "image": {
        const file = nodeAttr(node, "file");
        const title =
          file === undefined ? undefined : options.titles?.("file", file);
        const isShown = typeof title === "string" && title.trim() !== "";
        const alt = nodeAttr(node, "alt");
        const caption = readable(node, "caption");
        const children: ElementContent[] = [];
        // A blocked file cannot be downloaded, so there is no image to show.
        const isBlocked = isShown && options.scans?.(file!) === "blocked";
        if (isShown && !isBlocked) {
          const src = fileUrl(file!, options);
          const image = el("img", { src, alt: alt ?? "", loading: "lazy" });
          const href = options.href?.("file", file!);
          const ariaLabel = `Datei öffnen: ${alt || title}`;
          children.push(
            isAllowedUrl(href) ? el("a", { href, ariaLabel }, [image]) : image,
          );
        } else if (!isShown) {
          const gone = title === null ? DELETED_TITLE : NO_TITLE;
          children.push(el("p", {}, [text(`Bild: ${gone}`)]));
        }
        // An alternative text that no image carries is shown instead.
        const lost = readable(node, "alt");
        if (lost && (!isShown || isBlocked || alt === undefined)) {
          children.push(el("p", {}, [text(lost)]));
        }
        children.push(...scanNote(file));
        if (caption) {
          children.push(el("figcaption", {}, [text(caption)]));
        }
        return leaf(
          el(
            "figure",
            {
              dataBlock: "image",
              dataAlign: nodeAttr(node, "align"),
              dataWidth: nodeAttr<number>(node, "width")?.toString(),
            },
            children,
          ),
        );
      }
      case "file": {
        const file = nodeAttr(node, "file");
        const [line, ...rest] = labelled(
          "file",
          "Datei",
          pointer("file", file, options),
        );
        return [line!, ...scanNote(file), ...rest];
      }
      case "base": {
        const published = options.publicBases?.(node);
        if (published) {
          return [el("figure", { dataBlock: "base" }, publicBase(published))];
        }
        const id = nodeAttr(node, "base");
        const title = pointer("base", id, options);
        if (!options.live || !id || !options.titles?.("base", id)) {
          return labelled("base", "Base", title);
        }
        return leaf(
          el(
            "figure",
            {
              dataBlock: "base",
              dataBase: id,
              dataView: nodeAttr(node, "view"),
            },
            [part("title", [text("Base: "), title])],
          ),
        );
      }
      case "app": {
        const id = nodeAttr(node, "app");
        const title = pointer("app", id, options);
        if (!options.live || !id || !options.titles?.("app", id)) {
          return labelled("app", "App", title);
        }
        const start = nodeAttr(node, "start");
        return leaf(
          el(
            "figure",
            {
              dataBlock: "app",
              dataApp: id,
              // Nobody learns of a page of the app that is not for them.
              dataStart:
                start && options.appPages?.(id)?.includes(start)
                  ? start
                  : undefined,
            },
            [part("title", [text("App: "), title])],
          ),
        );
      }
      case "form":
      case "button": {
        const id = nodeAttr(node, "base");
        const title = pointer("base", id, options);
        const isSeen = Boolean(id && options.titles?.("base", id));
        const dataLabel = isSeen ? nodeAttr(node, "label") : undefined;
        const name =
          type === "form"
            ? "Formular"
            : dataLabel
              ? `Knopf „${dataLabel}“`
              : "Knopf";
        if (!options.live || !isSeen) return labelled(type, name, title);
        return leaf(
          el(
            "figure",
            {
              dataBlock: type,
              dataBase: id,
              dataForm: nodeAttr(node, "form"),
              dataField: nodeAttr(node, "field"),
              dataEntry: nodeAttr(node, "entry"),
              dataLabel,
            },
            [part("title", [text(`${name}: `), title])],
          ),
        );
      }
      case "board":
        return leaf(
          el("figure", { dataBlock: "board" }, boardCard(node, options)),
        );
      case "bookmark": {
        const attrs = attrsOf(node);
        const has = (name: string) => Object.hasOwn(attrs, name);
        const own = has("kind") || has("target");
        const foreign = has("href") || has("title");
        return leaf(
          el(
            "div",
            {
              dataBlock: "bookmark",
              dataKind: own
                ? attr(NODES.get("reference"), node, "kind")
                : undefined,
              dataExternal: foreign ? "" : undefined,
            },
            [
              ...(own ? ownCard(node, options) : []),
              ...(foreign ? externalCard(node, options) : []),
            ],
          ),
        );
      }
      default:
        // A part outside of its parent.
        return spec.content === "inline" || spec.content === "text"
          ? [el("p", {}, inline(content, options))]
          : box("div");
    }
  }

  function items(values: unknown[], level: number): ElementContent[] {
    return values.map((item) => {
      const type = typeOf(item);
      if (type !== "listItem" && type !== "taskItem") {
        return el("li", {}, blocks([item], level));
      }
      const node = item as Node;
      const children = blocks(contentOf(node), level + 1);
      if (type === "listItem") return withChange(node, el("li", {}, children));
      const checked = nodeAttr<boolean>(node, "checked") === true;
      return withChange(
        node,
        el("li", { dataChecked: String(checked) }, [
          el("span", {}, [text(checked ? "☑ Erledigt: " : "☐ Offen: ")]),
          ...children,
        ]),
      );
    });
  }

  function rows(values: unknown[], level: number): ElementContent[] {
    return values.map((row) => {
      if (typeOf(row) !== "tableRow") {
        return el("tr", {}, [el("td", {}, blocks([row], level))]);
      }
      const isNamed = contentOf(row as Node).some(
        (cell) => isObject(cell) && mentions(contentOf(cell)),
      );
      const cells = contentOf(row as Node).map((cell) => {
        const type = typeOf(cell);
        if (type !== "tableHeader" && type !== "tableCell") {
          return el("td", {}, blocks([cell], level + 1));
        }
        const node = cell as Node;
        return withChange(
          node,
          el(
            type === "tableHeader" ? "th" : "td",
            {
              dataAlign: nodeAttr(node, "align"),
              dataWidth: nodeAttr<[number]>(node, "colwidth")?.[0].toString(),
            },
            inline(contentOf(node), options),
          ),
        );
      });
      const id = isNamed ? anchor(row as Node) : undefined;
      return withChange(row, el("tr", { id }, cells));
    });
  }

  const content = isObject(page) ? list(page.content) : [];
  const tree: Root = { type: "root", children: blocks(content, 0) };
  return sanitize(tree, SCHEMA) as Root;
}
