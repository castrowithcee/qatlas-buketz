import { describe, expect, it } from "vitest";
import { applyMarkdown } from "./apply";
import type { Loss } from "./losses";
import { markdownToPage } from "./read";
import { assignBlockIds } from "./ids";
import type { Page, UnknownNode } from "./types";

/** The page that the Markdown stands for. */
function read(markdown: string): Page {
  const result = markdownToPage(markdown);
  if (!result.ok) throw new Error(result.error.code);
  return assignBlockIds(result.page) as Page;
}

/** What changing one Markdown into the other loses, each with the place of its top level block. */
function lossesOf(before: string, after: string): string[] {
  const base = read(before);
  const result = applyMarkdown({ base, markdown: after });
  if (result.ok) return [];
  if (result.error.code !== "content_would_be_lost") {
    throw new Error(result.error.code);
  }
  const placeOf = ({ id }: Loss) =>
    base.content!.findIndex((block) =>
      JSON.stringify(block).includes(`"${id}"`),
    );
  return result.error.losses.map((loss) => `${placeOf(loss)} ${loss.kind}`);
}

const REF = ':ref[Plan]{page="p1"}';
const RED = ':color[wichtig]{text="red"}';

describe("losses", () => {
  it.each<[string, string, string, string[]]>([
    ["plain text", "a\n\n**b** [c](https://example.org)\n\n- d", "x", []],
    ["a plain table", "|a|b|\n|-|-:|\n|1|2|", "x", []],
    [
      "a language and a number",
      "```ts\na\n```\n\n3. b",
      "```\na\n```\n\n1. b",
      [],
    ],

    ["a reference", `a ${REF} b`, "a b", ["0 reference"]],
    [
      "one of two equal references",
      `a ${REF} b\n\nc ${REF}`,
      `a ${REF} b\n\nc`,
      ["1 reference"],
    ],
    ["a reference that moved", `a ${REF} b\n\nc`, `a b\n\nc ${REF}`, []],
    [
      "another target",
      `a ${REF} b`,
      'a :ref[Plan]{page="p2"} b',
      ["0 reference"],
    ],
    ["another title", `a ${REF} b`, 'a :ref[Neu]{page="p1"} b', []],
    [
      "a reference as a link",
      `a ${REF} b`,
      "a [Plan](https://example.org/p1) b",
      ["0 reference"],
    ],
    [
      "a mention",
      'Hallo :mention[Anna]{account="a1"}!',
      "Hallo Anna!",
      ["0 mention"],
    ],
    [
      "a web link",
      ':web[T]{href="https://example.org"}',
      "[T](https://example.org)",
      ["0 weblink"],
    ],
    [
      "an object in a cell",
      `|a|\n|-|\n|${REF}|`,
      "|a|\n|-|\n|b|",
      ["0 reference"],
    ],

    ["an underline", "a :u[b] c", "a b c", ["0 underline"]],
    [
      "an underline with its text",
      "ein :u[langer] Satz",
      "ein Satz",
      ["0 underline"],
    ],
    ["other underlined text", "ein :u[langer] Satz", "ein :u[kurzer] Satz", []],
    [
      "one of two underlines",
      ":u[a] und :u[b]",
      ":u[a] und b",
      ["0 underline"],
    ],
    [
      "an underline that got shorter",
      "ein :u[langer Satz]",
      "ein :u[langer] Satz",
      ["0 underline"],
    ],
    ["a color", `das ist ${RED} hier`, "das ist wichtig hier", ["0 color"]],
    [
      "another color",
      `das ist ${RED} hier`,
      'das ist :color[wichtig]{text="blue"} hier',
      [],
    ],
    [
      "a text color for a background",
      `das ist ${RED} hier`,
      'das ist :color[wichtig]{background="red"} hier',
      ["0 color"],
    ],
    [
      "a color on other text",
      `das ist ${RED} hier`,
      'das ist wichtig :color[hier]{text="red"}',
      ["0 color"],
    ],
    ["a color with its block", `a\n\nb ${RED}\n\nc`, "a\n\nc", ["1 color"]],
    [
      "a color that moved",
      `das ist ${RED} hier\n\nzwei`,
      `das ist hier\n\nzwei ${RED}`,
      [],
    ],
    [
      "a color in a title",
      `:::details[a ${RED}]\nb\n:::`,
      ":::details[a wichtig]\nb\n:::",
      ["0 color"],
    ],

    [
      "a style",
      ':::style{color="red" align="right"}\na\n:::',
      ':::style{color="red"}\na\n:::',
      ["0 style"],
    ],
    [
      "another style",
      ':::style{color="red"}\na\n:::',
      ':::style{color="blue"}\na\n:::',
      [],
    ],
    [
      "a style in a task",
      '- [ ] :style[a]{color="red"}',
      "- [ ] a",
      ["0 style"],
    ],
    [
      "a style with its block",
      'a\n\n:::style{color="red"}\nb\n:::',
      "a",
      ["1 style"],
    ],

    ["a callout as a quote", ":::callout\na\n:::", "> a", ["0 callout"]],
    ["a title", ":::details[a]\nb\n:::", "**a**\n\nb", ["0 details"]],
    [
      "what stands in a deleted block",
      `:::callout\n::image[]{file="f"}\n\n${REF}\n:::`,
      "a",
      ["0 callout", "0 image", "0 reference"],
    ],
    [
      "one of three columns",
      "::::columns\n:::column\na\n:::\n:::column\nb\n:::\n:::column\nc\n:::\n::::",
      "::::columns\n:::column\na\n:::\n:::column\nb c\n:::\n::::",
      ["0 columns"],
    ],
    [
      "the width of a column",
      '::::columns\n:::column{width="30"}\na\n:::\n:::column\nb\n:::\n::::',
      "::::columns\n:::column\na\n:::\n:::column\nb\n:::\n::::",
      ["0 attributes"],
    ],
    [
      "an image for another one",
      '::image[]{file="f1"}',
      '::image[]{file="f2"}',
      ["0 image"],
    ],
    ["a bookmark as a link", '::bookmark[]{page="p1"}', REF, ["0 bookmark"]],

    [
      "the header of a table",
      ":::table{header=none}\n|a|\n|-|\n|b|\n:::",
      "|a|\n|-|\n|b|",
      ["0 table"],
    ],
    [
      "another header",
      ":::table{header=none}\n|a|\n|-|\n|b|\n:::",
      ":::table{header=both}\n|a|\n|-|\n|b|\n:::",
      [],
    ],
    [
      "the width of a deleted column",
      ':::table{widths="50,60"}\n|a|b|\n|-|-|\n:::',
      ":::table{widths=50}\n|a|\n|-|\n:::",
      ["0 table"],
    ],
  ])("%s", (_, before, after, expected) => {
    expect(lossesOf(before, after)).toEqual(expected);
  });

  it("finds missing attributes of a block with its ID", () => {
    const base: Page = {
      formatVersion: 1,
      type: "doc",
      content: [
        { type: "image", attrs: { id: "image0000001", file: "f", width: 50 } },
        {
          type: "callout",
          attrs: { id: "callout00001", kind: "danger" },
          content: [{ type: "paragraph", attrs: { id: "text00000001" } }],
        },
      ],
    };
    const markdown = (image: string, callout: string) =>
      `::image[]{#image0000001 file="f"${image}}\n\n:::callout{#callout00001${callout}}\n::blank\n:::`;
    const lost = (image: string, callout: string) => {
      const result = applyMarkdown({
        base,
        markdown: markdown(image, callout),
      });
      if (result.ok) return [];
      return (
        "losses" in result.error && result.error.losses.map(({ id }) => id)
      );
    };
    expect(lost(" width=60", " kind=tip")).toEqual([]);
    expect(lost(" width=60", ' kind="note"')).toEqual([]);
    // Neither is there any more, and what the reader ignores does not count as a change.
    expect(lost("", "")).toEqual(["image0000001", "callout00001"]);
    expect(lost(" width=500", " kind=red")).toEqual([
      "image0000001",
      "callout00001",
    ]);
  });

  it("compares very different texts without a long search", () => {
    const words = (count: number, name: string) =>
      Array.from({ length: count }, (_, i) => `${name}${i}`).join(" ");
    const before = `${words(400, "a")} ${RED} ${words(400, "b")}`;
    expect(lossesOf(before, `${words(400, "c")} ${RED}`)).toEqual([]);
    expect(lossesOf(before, `${words(400, "c")} wichtig`)).toEqual(["0 color"]);
  });

  it("takes any list of allowances", () => {
    const base = read("a");
    const allowLoss = [
      { id: "__proto__", kind: "constructor" },
      { id: null, kind: "unsupported" },
    ] as Loss[];
    const result = applyMarkdown({ base, markdown: "b", allowLoss });
    expect(result).toMatchObject({ ok: true, unusedAllowances: allowLoss });
  });
});

it("does not count what stands in unknown blocks", () => {
  const poll: UnknownNode = {
    type: "poll",
    attrs: { id: "poll00000001" },
    content: [{ type: "image", attrs: { id: "image0000001", file: "f" } }],
  };
  const base = { formatVersion: 1, type: "doc", content: [poll] } as Page;
  expect(applyMarkdown({ base, markdown: "" })).toMatchObject({
    error: { losses: [{ id: "poll00000001", kind: "unsupported" }] },
  });
});
