/** Test helper: valid pages made of everything that is awkward in Markdown. The same seed gives the same page. */

import {
  FORMAT_VERSION,
  CALLOUT_KINDS,
  PALETTE,
  REFERENCE_KINDS,
  type Block,
  type Inline,
  type Mark,
  type Page,
  type TableCell,
  type UnknownNode,
} from "./types";
import type { SchemaName } from "./validate";

const WORDS = [
  ..."abZ09 ..,;!?()'\"-+=#>|_*~`[]{}<&:\\/^@$%",
  "wort",
  "Größe",
  "🚀",
  "👩‍💻",
  "⚠️",
  "€",
  "„Zitat“",
  "日本",
  "\u00A0",
  "\u2003",
  "\uFEFF",
  "  ",
  " ",
  " ",
  "**",
  "***",
  "__",
  "~~",
  "```",
  "~~~",
  "snake_case_name",
  "2*3*4",
  "# ",
  "## Titel",
  " #",
  "> ",
  "- ",
  "+ ",
  "1. ",
  "12) ",
  "2024.",
  "---",
  "===",
  "- - -",
  "| a | b |",
  "| --- |",
  ":-:|:-",
  "[ ] ",
  "[x] ",
  "[a](b)",
  "![a](b)",
  "[a]: b",
  "]: b",
  "[^1]",
  "[^1]: x",
  "]",
  "](",
  "!",
  ":::",
  ":::callout",
  "::blank",
  "::",
  ":",
  ":br[]",
  ":u[x]",
  ':ref[a]{page="b"}',
  "{#id}",
  "{",
  "}",
  "10:30",
  "a:b",
  ':style[x]{color="red"}',
  ":unsupported[x]{#a}",
  ":smile:",
  "std::vector",
  "C:\\Users\\*",
  "www.example.org",
  "www.",
  "https://example.org/a_b?c=1&d=2",
  "https://",
  "http://a.b.",
  "a@example.org",
  "a.b+c@example.org",
  "mailto:a@example.org",
  "&amp;",
  "&#42;",
  "&copy",
  "&",
  "<b>",
  "</b>",
  "<!-- x -->",
  "<https://a.b>",
  "<br>",
  "<",
  "\\",
  "\\\\",
  "\\*",
  "\\|",
  "|",
  "$x$",
  "\u2028",
  "\u200B",
];
const URLS = [
  "https://example.org",
  "https://example.org/a_(b)?c=1&copy=2&amp;d=[1]#x",
  "http://a.b/((",
  "/w/seite|x",
  "/",
  "mailto:a@example.org?subject=x&y",
  "tel:+49123",
  "https://example.org/*a*_b_~c~`d`<e>\"f\"'g'{h}",
  "https://example.org/ü/🚀",
];

/** mulberry32 */
export function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function randomPage(
  random: () => number,
  schema: SchemaName = "page",
): Page {
  let ids = 0;
  const below = (limit: number) => Math.floor(random() * limit);
  const chance = (probability: number) => random() < probability;
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  const many = <T>(min: number, max: number, make: () => T): T[] =>
    Array.from({ length: min + below(max - min + 1) }, make);
  const maybe = <T extends object>(probability: number, make: () => T) =>
    chance(probability) ? make() : {};
  const id = () => ({ id: `r${String(++ids).padStart(11, "0")}` });

  const string = () => many(1, chance(0.2) ? 8 : 3, () => pick(WORDS)).join("");
  const color = () => pick(PALETTE);
  const link = () => ({
    href: pick(URLS),
    ...maybe(0.4, () => ({ title: string() })),
  });
  const target = () =>
    pick(["t-1", "A_b", "019a0c1e-7f1b-7c55-9d1e-0242ac120002"]);

  const marks = (): Mark[] => {
    const all: (() => Mark)[] = [
      () => ({ type: "bold" }),
      () => ({ type: "italic" }),
      () => ({ type: "strike" }),
      () => ({ type: "code" }),
      () => ({ type: "underline" }),
      () => ({ type: "link", attrs: link() }),
      () => ({
        type: "color",
        attrs: pick([
          { text: color() },
          { background: color() },
          { background: color(), text: color() },
        ]),
      }),
    ];
    const frequent = chance(0.6) ? all.slice(0, 3) : all;
    return frequent
      .filter(() => chance(chance(0.5) ? 0.2 : 0.5))
      .map((make) => ({ make, order: random() }))
      .toSorted((a, b) => a.order - b.order)
      .map(({ make }) => make());
  };
  const inlines = (textOnly = false): Inline[] => {
    let last: Mark[] = [];
    return many(0, chance(0.2) ? 12 : 4, (): Inline => {
      // Neighbours share marks, so that they overlap and nest.
      const own = chance(0.6)
        ? marks()
        : last
            .filter(() => chance(0.7))
            .concat(
              marks().filter(
                ({ type }) => !last.some((it) => it.type === type),
              ),
            );
      last = own;
      const marked = own.length > 0 ? { marks: own } : {};
      if (textOnly || chance(0.75)) {
        return { type: "text", text: string(), ...marked };
      }
      return {
        ...pick<() => Inline>([
          () => ({ type: "hardBreak" }),
          () => ({
            type: "reference",
            attrs: { kind: pick(REFERENCE_KINDS), target: target() },
          }),
          () => ({ type: "weblink", attrs: link() }),
          () => ({ type: "mention", attrs: { account: target() } }),
        ])(),
        ...marked,
      };
    });
  };
  const content = <T>(list: T[]) => (list.length > 0 ? { content: list } : {});

  const paragraph = (): Block => ({
    type: "paragraph",
    attrs: { ...id(), ...style() },
    ...content(inlines()),
  });
  const style = () =>
    maybe(0.15, () => ({
      ...maybe(0.5, () => ({ color: color() })),
      ...maybe(0.5, () => ({ background: color() })),
      ...maybe(0.5, () => ({ align: pick(["center", "right"] as const) })),
    }));
  const unknown = (): UnknownNode =>
    pick<() => UnknownNode>([
      () => ({ type: "poll", attrs: { ...id(), question: string() } }),
      () => ({
        type: `x ${string()}`,
        attrs: id(),
        content: [{ type: "text", text: string() }],
      }),
      () => ({
        type: "paragraph",
        attrs: id(),
        content: [{ type: "text", text: string(), marks: [{ type: "glow" }] }],
      }),
    ])();
  const item = (depth: number) => [
    schema === "page" && chance(0.05) ? unknown() : paragraph(),
    ...(chance(0.3) ? blocks(depth, 0, 2) : []),
  ];

  const table = (): Block => {
    const width = 1 + below(4);
    const isPlain = chance(0.5);
    const aligns = many(4, 4, () => pick(["left", "center", "right", null]));
    const cell = (row: number, column: number): TableCell => {
      const align = isPlain
        ? aligns[column]
        : pick([aligns[column], "left", "right", null] as const);
      const attrs = {
        ...(align && { align }),
        ...(!isPlain &&
          chance(0.4) && { colwidth: [1 + below(500)] as [number] }),
      } as TableCell["attrs"];
      return {
        type: (isPlain ? row === 0 : chance(0.4)) ? "tableHeader" : "tableCell",
        ...(Object.keys(attrs!).length > 0 && { attrs }),
        ...content(inlines()),
      };
    };
    return {
      type: "table",
      attrs: id(),
      content: Array.from({ length: 1 + below(4) }, (_, row) => ({
        type: "tableRow" as const,
        attrs: id(),
        content: Array.from({ length: width }, (_, column) =>
          cell(row, column),
        ),
      })),
    };
  };

  const leaves: (() => Block)[] = [
    paragraph,
    paragraph,
    paragraph,
    () => ({
      type: "heading",
      attrs: {
        ...id(),
        level: (1 + below(6)) as 1,
        ...style(),
      },
      ...content(inlines()),
    }),
    () => ({
      type: "codeBlock",
      attrs: {
        ...id(),
        ...maybe(0.5, () => ({
          language: pick(["ts", "c++", "a&amp;b\\*", "🚀", ":x{y}"]),
        })),
      },
      ...content(
        many(0, 1, () => ({
          type: "text" as const,
          text: many(1, 5, () =>
            chance(0.3)
              ? pick([
                  "\n",
                  "\n\n",
                  "\t",
                  ":::",
                  "::::",
                  "  :::::",
                  "````",
                  "~~~",
                ])
              : `${string()}\n`,
          ).join(""),
        })),
      ),
    }),
    table,
    () => ({ type: "horizontalRule", attrs: id() }),
  ];
  const pageLeaves: (() => Block)[] = [
    () => ({
      type: "image",
      attrs: {
        ...id(),
        file: target(),
        ...maybe(0.5, () => ({ alt: string() })),
        ...maybe(0.5, () => ({ caption: string() })),
        ...maybe(0.3, () => ({ width: 1 + below(99) })),
        ...maybe(0.3, () => ({ align: pick(["left", "center", "right"]) })),
      },
    }),
    () => ({ type: "file", attrs: { ...id(), file: target() } }),
    () => ({
      type: "base",
      attrs: {
        ...id(),
        base: target(),
        ...maybe(0.5, () => ({ view: target() })),
      },
    }),
    () => ({
      type: "app",
      attrs: {
        ...id(),
        app: target(),
        ...maybe(0.5, () => ({ start: target() })),
      },
    }),
    () => ({ type: "board", attrs: { ...id(), board: target() } }),
    () => ({
      type: "form",
      attrs: { ...id(), base: target(), form: target() },
    }),
    () => ({
      type: "button",
      attrs: {
        ...id(),
        base: target(),
        field: target(),
        entry: target(),
        label: `Knopf${string()}`,
      },
    }),
    () => ({
      type: "bookmark",
      attrs: { ...id(), kind: pick(REFERENCE_KINDS), target: target() },
    }),
    () => ({ type: "bookmark", attrs: { ...id(), ...link() } }),
  ];
  const containers: ((depth: number) => Block)[] = [
    (depth) => ({
      type: "bulletList",
      attrs: id(),
      content: many(1, 3, () => ({
        type: "listItem",
        attrs: id(),
        content: item(depth),
      })),
    }),
    (depth) => ({
      type: "orderedList",
      attrs: {
        ...id(),
        ...maybe(0.4, () => ({ start: pick([0, 2, 9, 999_999_999]) })),
      },
      content: many(1, 3, () => ({
        type: "listItem",
        attrs: id(),
        content: item(depth),
      })),
    }),
    (depth) => ({
      type: "taskList",
      attrs: id(),
      content: many(1, 3, () => ({
        type: "taskItem",
        attrs: { ...id(), ...maybe(0.5, () => ({ checked: true as const })) },
        content: item(depth),
      })),
    }),
    (depth) => ({
      type: "blockquote",
      attrs: id(),
      content: blocks(depth, 1, 3),
    }),
  ];
  const pageContainers: ((depth: number) => Block)[] = [
    (depth) => ({
      type: "callout",
      attrs: {
        ...id(),
        kind: pick(CALLOUT_KINDS),
        ...maybe(0.5, () => ({ icon: pick(["💡", '"', "}", "&lt;", "]"]) })),
        ...maybe(0.5, () => ({ color: pick(PALETTE) })),
      },
      content: blocks(depth, 1, 3),
    }),
    (depth) => ({
      type: "details",
      attrs: id(),
      content: [
        {
          type: "detailsSummary",
          ...content(inlines(true) as { type: "text"; text: string }[]),
        },
        { type: "detailsContent", content: blocks(depth, 1, 2) },
      ],
    }),
    (depth) => ({
      type: "columns",
      attrs: id(),
      content: many(2, 4, () => ({
        type: "column",
        attrs: { ...id(), ...maybe(0.5, () => ({ width: 1 + below(99) })) },
        content: blocks(depth, 1, 2),
      })),
    }),
  ];

  function blocks(depth: number, min: number, max: number) {
    const isPage = schema === "page";
    return many(min, max, (): Block | UnknownNode => {
      if (isPage && chance(0.04)) return unknown();
      if (depth < 9 && chance(depth === 0 ? 0.45 : 0.35)) {
        const all = isPage ? [...containers, ...pageContainers] : containers;
        return pick(all)(depth + 1);
      }
      return pick(isPage && chance(0.3) ? pageLeaves : leaves)();
    });
  }
  return {
    formatVersion: FORMAT_VERSION,
    type: "doc",
    ...content(blocks(0, 0, 3)),
  };
}
