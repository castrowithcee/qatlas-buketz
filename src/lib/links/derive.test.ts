import { describe, expect, it } from "vitest";
import {
  findDescriptionLinks,
  headingAbove,
  listBlockFiles,
  listBlockReferences,
  listShownBases,
} from "./derive";

const instance = new URL("http://qatlas-one.localhost:27000");
const w = "11111111-1111-4111-8111-111111111111";
const p = "22222222-2222-4222-8222-222222222222";
const id = (digit: number) =>
  `${digit}${digit}${digit}${digit}${digit}${digit}${digit}${digit}-0000-4000-8000-000000000000`;
const path = (digit: number) =>
  `/workspaces/${w}/projekte/${p}/aufgaben/${id(digit)}`;
const url = (digit: number) => `${instance.origin}${path(digit)}`;
const found = (markdown: string) =>
  findDescriptionLinks(markdown, instance).map((target) => target.id);

describe("links of a description", () => {
  it("finds every way to write a link, each target once", () => {
    const markdown = [
      `[one](${url(1)}) and <${url(2)}> and ${url(3)}.`,
      `[root](${path(4)}) [ref][r] [again](${url(1)})`,
      `| a |\n|---|\n| [cell](${url(5)}) |`,
      `[r]: ${url(6)}`,
    ].join("\n\n");
    expect(found(markdown).sort()).toEqual([1, 2, 3, 4, 5, 6].map(id));
    expect(found(markdown.replaceAll("\n", "\r\n"))).toHaveLength(6);
  });

  it("takes none from code, images, plain paths or other instances", () => {
    expect(
      found(
        [
          `\`${url(1)}\``,
          `\`\`\`\n[x](${url(2)})\n\`\`\``,
          `    ${url(3)}`,
          `![image](${url(4)})`,
          `see ${path(5)}`,
          `[x](http://other.localhost:27000${path(6)})`,
          `[unused]: ${url(7)}`,
        ].join("\n\n"),
      ),
    ).toEqual([]);
  });

  it("finds none in a text beyond the limits of the parser", () => {
    expect(found(`${"> ".repeat(200)}${url(1)}`)).toEqual([]);
  });
});

describe("references of blocks", () => {
  const reference = (kind: string, target: string) => ({
    type: "reference",
    attrs: { kind, target },
  });

  it("names the block around each one, and leaves out other kinds", () => {
    expect(
      listBlockReferences(
        [
          {
            type: "paragraph",
            attrs: { id: "a" },
            content: [
              reference("page", id(1).toUpperCase()),
              reference("page", id(1)),
              reference("teamspace", id(2)),
              reference("file", id(3)),
            ],
          },
          { type: "bookmark", attrs: { id: "b", kind: "task", target: id(4) } },
          { type: "bookmark", attrs: { id: "c", href: url(5) } },
          {
            type: "table",
            attrs: { id: "d" },
            content: [
              {
                type: "tableRow",
                attrs: { id: "e" },
                content: [
                  {
                    type: "tableCell",
                    content: [reference("project", id(6))],
                  },
                ],
              },
            ],
          },
          { type: "later", content: [reference("page", id(7))] },
        ],
        instance,
      ),
    ).toEqual([
      { block: "a", kind: "page", id: id(1) },
      { block: "b", kind: "task", id: id(4) },
      { block: "e", kind: "project", id: id(6) },
    ]);
  });
});

it("takes the address of a board out of links, weblinks and bookmarks", () => {
  const board = (digit: number, kind = "projekte") =>
    `${instance.origin}/workspaces/${w}/${kind}/${p}/boards/${id(digit)}`;
  const linked = (href: string) => ({
    type: "text",
    text: "plan",
    marks: [{ type: "bold" }, { type: "link", attrs: { href } }],
  });
  expect(
    listBlockReferences(
      [
        {
          type: "paragraph",
          attrs: { id: "a" },
          content: [
            linked(board(1)),
            linked(board(1)),
            linked(url(2)),
            { type: "weblink", attrs: { href: board(3, "wissen") } },
            { type: "text", text: board(4) },
          ],
        },
        { type: "bookmark", attrs: { id: "b", href: board(5, "persoenlich") } },
        { type: "bookmark", attrs: { id: "c", href: `${board(6)}/x` } },
      ],
      instance,
    ),
  ).toEqual([
    { block: "a", kind: "board", id: id(1) },
    { block: "a", kind: "board", id: id(3) },
    { block: "b", kind: "board", id: id(5) },
  ]);
});

it("takes the boards that a page shows", () => {
  expect(
    listBlockReferences(
      [
        { type: "board", attrs: { id: "a", board: id(1).toUpperCase() } },
        {
          type: "blockquote",
          attrs: { id: "b" },
          content: [{ type: "board", attrs: { id: "c", board: id(1) } }],
        },
        { type: "board", attrs: { id: "d", board: 5 } },
      ],
      instance,
    ),
  ).toEqual([
    { block: "a", kind: "board", id: id(1) },
    { block: "c", kind: "board", id: id(1) },
  ]);
});

describe("the files of a page", () => {
  it("names each block that shows one, and nothing else", () => {
    expect(
      listBlockFiles([
        { type: "image", attrs: { id: "a", file: id(1).toUpperCase() } },
        { type: "file", attrs: { id: "b", file: id(1) } },
        {
          type: "paragraph",
          attrs: { id: "c" },
          content: [
            { type: "reference", attrs: { kind: "file", target: id(2) } },
            { type: "reference", attrs: { kind: "file", target: id(2) } },
            { type: "reference", attrs: { kind: "page", target: id(3) } },
          ],
        },
        { type: "bookmark", attrs: { id: "d", kind: "file", target: id(4) } },
        { type: "file", attrs: { id: "e", file: "file-1" } },
        { type: "later", content: [{ type: "file", attrs: { file: id(5) } }] },
      ]),
    ).toEqual([
      { block: "a", id: id(1) },
      { block: "b", id: id(1) },
      { block: "c", id: id(2) },
      { block: "d", id: id(4) },
    ]);
  });
});

describe("the bases of a page", () => {
  it("names each one that a block shows once, and nothing else", () => {
    const base = (attrs: object) => ({ type: "base", attrs });
    expect(
      listShownBases([
        base({ id: "a", base: id(1).toUpperCase(), view: id(2) }),
        { type: "callout", content: [base({ base: id(1) })] },
        base({ base: "hidden" }),
        { type: "later", content: [base({ base: id(3) })] },
        { type: "board", attrs: { board: id(4) } },
        { type: "form", attrs: { base: id(5), form: id(6) } },
        { type: "button", attrs: { base: id(7), field: id(8), entry: id(9) } },
      ]),
    ).toEqual([id(1), id(5), id(7)]);
  });
});

describe("headingAbove", () => {
  const node = (type: string, id: string, content?: unknown[]) => ({
    type,
    attrs: { id },
    content,
  });
  const content = [
    node("paragraph", "a"),
    node("heading", "h1"),
    node("callout", "b", [node("paragraph", "c")]),
    node("heading", "h2"),
  ];

  it("names the heading the block stands under, or the block itself", () => {
    expect(headingAbove(content, "c")).toBe("h1");
    expect(headingAbove(content, "h2")).toBe("h2");
    expect(headingAbove(content, "a")).toBeNull();
    expect(headingAbove(content, "missing")).toBeNull();
  });
});
