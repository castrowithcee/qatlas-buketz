import { describe, expect, it } from "vitest";
import { boardPath, pagePath } from "@/lib/auth/routes";
import type { BoardElement } from "@/lib/boards/format";
import type { Page } from "@/lib/pages/format/types";
import {
  entriesOf,
  type AppPart,
  type BoardPart,
  type EntriesPart,
  type PagePart,
  type PartEntry,
} from "./parts";
import { relinkAddress, relinkPart, targetsOf } from "./relink";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const INSTANCE = new URL("https://qatlas-one.test");
const WS = id(1);
const ORIGIN = { kind: "teamspace" as const, id: id(2) };
const TARGET = { kind: "project" as const, id: id(3) };
const [FIRST, SECOND, OUTER, HIDDEN, PERSON] = [10, 11, 12, 13, 14].map(id) as [
  string,
  string,
  string,
  string,
  string,
];
const [NEW_FIRST, NEW_SECOND] = [20, 21].map(id) as [string, string];
const [FILE, COPY] = [30, 31].map(id) as [string, string];

const pagePart = (own: string, content: unknown[]): PagePart => ({
  ...{ kind: "page", id: own, parentId: null, title: "Seite" },
  ...{ symbol: null, labels: [], fields: [] },
  page: { formatVersion: 6, type: "doc", content } as unknown as Page,
});
const text = (value: string, href?: string) => ({
  type: "text",
  text: value,
  ...(href && { marks: [{ type: "link", attrs: { href } }] }),
});
const reference = (target: string, kind = "page") => ({
  type: "reference",
  attrs: { kind, target },
});
const paragraph = (n: number, ...content: unknown[]) => ({
  type: "paragraph",
  attrs: { id: `block000000${n}` },
  content,
});

const next = new Map([
  [FIRST, NEW_FIRST],
  [SECOND, NEW_SECOND],
  [FILE, COPY],
]);
const relinking = (
  place: typeof TARGET | { kind: "base"; id: string } | null,
) => ({
  target: ({ id: target }: { id: string }) =>
    next.get(target) ?? (target === OUTER ? target : null),
  address: relinkAddress(INSTANCE, WS, place, ({ id: target }) =>
    next.get(target),
  ),
});

describe("a page", () => {
  it("names the new objects, forwards, backwards and in a circle", () => {
    const [first, second] = [
      pagePart(FIRST, [paragraph(1, reference(SECOND), reference(FIRST))]),
      pagePart(SECOND, [paragraph(1, reference(FIRST))]),
    ].map((part) => relinkPart(part, relinking(null)));
    expect(targetsOf(first!)).toEqual([
      { kind: "page", id: NEW_SECOND },
      { kind: "page", id: NEW_FIRST },
    ]);
    expect(targetsOf(second!)).toEqual([{ kind: "page", id: NEW_FIRST }]);
  });

  it("keeps what is outside by its id alone and says nothing of what is hidden", () => {
    const { page } = relinkPart(
      pagePart(FIRST, [
        paragraph(1, reference(OUTER, "task"), reference(HIDDEN, "task")),
        { type: "image", attrs: { id: "block0000002", file: FILE } },
        {
          type: "image",
          attrs: { id: "block0000003", file: HIDDEN, alt: "Plan" },
        },
      ]),
      relinking(null),
    );
    const written = JSON.stringify(page);
    expect(written).not.toContain(HIDDEN);
    expect(page.content).toMatchObject([
      { content: [reference(OUTER, "task"), { type: "text" }] },
      { type: "image", attrs: { file: COPY } },
      { type: "paragraph", attrs: { id: "block0000003" } },
    ]);
  });

  it("loses every mention without a trace, wherever it stands", () => {
    const mention = { type: "mention", attrs: { account: PERSON } };
    const { page } = relinkPart(
      pagePart(FIRST, [
        paragraph(1, text("Von "), mention, text(" am Montag")),
        paragraph(2, mention),
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              attrs: { id: "block0000003" },
              content: [paragraph(4, mention, text("Punkt"))],
            },
          ],
        },
      ]),
      relinking(null),
    );
    expect(JSON.stringify(page)).not.toMatch(new RegExp(`mention|${PERSON}`));
    expect(JSON.stringify(page)).not.toContain("nicht übernommen");
    expect(page.content![0]).toMatchObject({
      content: [{ type: "text", text: "Von  am Montag" }],
    });
  });

  it("changes neither the ids of its blocks nor the version of its format", () => {
    const part = pagePart(FIRST, [paragraph(1, text("Text"))]);
    const older = { ...part, page: { ...part.page, formatVersion: 5 } };
    expect(relinkPart(older, relinking(null)).page).toEqual(older.page);
  });

  it("has the new addresses in its links", () => {
    const { page } = relinkPart(
      pagePart(FIRST, [
        paragraph(
          1,
          text("a", `${INSTANCE.origin}${pagePath(WS, ORIGIN, SECOND)}#b1`),
          text("b", "https://example.org/"),
        ),
      ]),
      relinking(TARGET),
    );
    expect(JSON.stringify(page)).toContain(
      `${INSTANCE.origin}${pagePath(WS, TARGET, NEW_SECOND)}#b1`,
    );
    expect(JSON.stringify(page)).toContain("https://example.org/");
  });
});

describe("an address", () => {
  const { address: inTemplate } = relinking(null);
  const { address: inPlace } = relinking(TARGET);

  it("in a template names neither the host nor the place of the original", () => {
    for (const path of [pagePath, boardPath]) {
      const href = `${INSTANCE.origin}${path(WS, ORIGIN, FIRST)}?a=1#b1`;
      const kept = inTemplate(href);
      expect(kept).toMatch(/^\/.*\?a=1#b1$/);
      expect(kept).toContain(NEW_FIRST);
      expect(kept).not.toContain(ORIGIN.id);
      expect(kept).not.toContain(FIRST);
    }
  });

  it("goes through a template to the new place", () => {
    const back = relinkAddress(INSTANCE, WS, TARGET, ({ id: target }) =>
      target === NEW_FIRST ? OUTER : undefined,
    );
    const through = (href: string) => back(inTemplate(href));
    expect(through(`${pagePath(WS, ORIGIN, FIRST)}#b1`)).toBe(
      `${INSTANCE.origin}${pagePath(WS, TARGET, OUTER)}#b1`,
    );
    expect(through(boardPath(WS, ORIGIN, FIRST))).toBe(
      `${INSTANCE.origin}${boardPath(WS, TARGET, OUTER)}`,
    );
  });

  it("of a file leads to the copy", () => {
    expect(inTemplate(`/api/v1/files/${FILE}/content`)).toBe(
      `/api/v1/files/${COPY}/content`,
    );
    const shown = `/workspaces/${WS}/wissen/${ORIGIN.id}/dateien/${FILE}`;
    expect(inTemplate(shown)).toBe(`/workspaces/${WS}/dateien/${COPY}`);
    expect(inPlace(shown)).toBe(
      `${INSTANCE.origin}/workspaces/${WS}/projekte/${TARGET.id}/dateien/${COPY}`,
    );
  });

  it("of anything else stays as it is", () => {
    for (const href of [
      "https://example.org/a",
      pagePath(WS, ORIGIN, OUTER),
      `https://other.test${pagePath(WS, ORIGIN, FIRST)}`,
    ]) {
      expect(inTemplate(href)).toBe(href);
      expect(inPlace(href)).toBe(href);
    }
  });
});

describe("a board", () => {
  it("shows the copies and leaves an image empty whose file is hidden", () => {
    const element = (n: number, more: object) =>
      ({ id: `e${n}`, type: "image", ...more }) as unknown as BoardElement;
    const board: BoardPart = {
      ...{ kind: "board", id: FIRST, parentId: null, title: "B", symbol: null },
      look: { background: "#ffffff", gridSize: null, gridEnabled: false },
      elements: [
        element(1, { customData: { file: FILE } }),
        element(2, { customData: { file: HIDDEN } }),
        element(3, { type: "text", link: pagePath(WS, ORIGIN, SECOND) }),
      ],
    };
    expect(targetsOf(board)).toEqual([
      { kind: "file", id: FILE },
      { kind: "file", id: HIDDEN },
    ]);
    const moved = relinkPart(board, relinking(TARGET));
    expect(moved.elements.map(({ customData }) => customData)).toEqual([
      { file: COPY },
      {},
      undefined,
    ]);
    expect(moved.elements[2]!.link).toBe(
      `${INSTANCE.origin}${pagePath(WS, TARGET, NEW_SECOND)}`,
    );
  });
});

describe("entries of a base", () => {
  const part = (...entries: PartEntry[]): EntriesPart => ({
    ...{ kind: "base_entries", id: FIRST, parentId: SECOND, title: "" },
    ...{ symbol: null, table: id(40), count: entries.length },
    entries: JSON.stringify(entries),
  });
  const reference = `:ref[Geheim]{task="${HIDDEN}"}`;
  const mention = `:mention[Ada]{account="${PERSON}"}`;
  const entry: PartEntry = {
    id: id(41),
    values: { [id(42)]: `Aus ${FILE}` },
    links: { [id(43)]: [OUTER, id(44)] },
    files: { [id(45)]: [FILE, OUTER, HIDDEN] },
    attached: [HIDDEN, FILE],
    description: `Siehe ${reference}, ${mention} ![Plan](/api/v1/files/${FILE}/content)`,
  };

  it("have the copies of their files, and a description without anybody and anything hidden", () => {
    expect(
      targetsOf(part(entry)).filter(({ kind }) => kind === "file"),
    ).toEqual(
      expect.arrayContaining([
        { kind: "file", id: FILE },
        { kind: "file", id: HIDDEN },
      ]),
    );
    const base = { kind: "base" as const, id: id(46) };
    const [next] = entriesOf(relinkPart(part(entry), relinking(base)));
    expect(next).toMatchObject({
      ...{ id: entry.id, values: entry.values, links: entry.links },
      ...{ files: { [id(45)]: [COPY] }, attached: [COPY] },
    });
    expect(next!.description).toContain(COPY);
    for (const gone of [HIDDEN, "Geheim", PERSON, "Ada", FILE]) {
      expect(next!.description, gone).not.toContain(gone);
    }
  });

  it("stay as they are without files and a description", () => {
    const plain = part({ id: id(41) }, { id: id(42), values: { a: 1 } });
    expect(targetsOf(plain)).toEqual([]);
    expect(relinkPart(plain, relinking(TARGET))).toEqual(plain);
  });
});

describe("an app of a base", () => {
  const part = (background: object): AppPart =>
    ({
      ...{ kind: "base_app", id: FIRST, parentId: SECOND, title: "Büro" },
      ...{ symbol: null, description: "" },
      app: {
        ...{ version: 1, pages: [] },
        signIn: { layout: "left", background, showsSymbol: true },
      },
    }) as AppPart;
  const color = part({ kind: "color" });

  it("has a copy of the picture behind its sign-in, or its color without one", () => {
    const picture = part({ kind: "file", fileId: FILE });
    expect(targetsOf(picture)).toEqual([{ kind: "file", id: FILE }]);
    expect(relinkPart(picture, relinking(TARGET))).toEqual(
      part({ kind: "file", fileId: COPY }),
    );
    for (const fileId of [HIDDEN, OUTER]) {
      expect(
        relinkPart(part({ kind: "file", fileId }), relinking(TARGET)),
      ).toEqual(color);
    }
    expect(targetsOf(color)).toEqual([]);
    expect(relinkPart(color, relinking(TARGET))).toEqual(color);
  });
});
