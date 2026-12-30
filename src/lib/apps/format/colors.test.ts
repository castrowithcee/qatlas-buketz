import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PALETTE } from "@/lib/pages/format/types";
import { contrast } from "@/lib/symbols/color";
import {
  blockColorSchema,
  hardToRead,
  INK,
  MARK,
  recentColors,
} from "./colors";
import { readApp, showApp, type AppDocument } from "./index";

const css = readFileSync(
  fileURLToPath(new URL("../../../app/globals.css", import.meta.url)),
  "utf8",
);
const token = (name: string) =>
  new RegExp(`--${name}: light-dark\\((#\\w{6}), (#\\w{6})\\)`)
    .exec(css)!
    .slice(1);

it("knows the colors of the theme", () => {
  for (const name of PALETTE) {
    expect(token(`ink-${name}`)).toEqual(INK[name]);
    expect(token(`mark-${name}`)).toEqual(MARK[name]);
  }
});

it("can label a button of every color of the palette", () => {
  const bg = token("bg");
  for (const name of PALETTE)
    for (const at of [0, 1])
      expect(contrast(bg[at]!, INK[name][at]!)).toBeGreaterThanOrEqual(4.5);
});

it("takes names of the palette and #rrggbb alone", () => {
  expect(blockColorSchema.parse("teal")).toBe("teal");
  expect(blockColorSchema.parse("#A1B2C3")).toBe("#a1b2c3");
  for (const value of [
    "#abc",
    "#abcdef00",
    "rgb(0, 0, 0)",
    "url(https://evil.test)",
    "#000000;background:url(x)",
    "var(--fg)",
    "crimson",
    "",
    { r: 0 },
    null,
  ])
    expect(blockColorSchema.safeParse(value).success).toBe(false);
});

const frame = { x: 0, w: 3, h: 1 };
const id = (n: number) => `a${String(n).padStart(11, "0")}`;
const app = (...blocks: object[]) => ({
  version: 1,
  pages: [
    {
      id: id(0),
      kind: "free",
      name: "Start",
      blocks: blocks.map((block, at) => ({
        ...frame,
        id: id(at + 1),
        y: at,
        type: "text",
        text: "Hallo",
        ...block,
      })),
    },
  ],
});
const read = (input: object): AppDocument => {
  const result = readApp(input);
  if (!result.ok) throw new Error(result.issues[0]!.message);
  return result.app;
};

it("leaves an app without colors as it is", () => {
  expect(read(app({}))).toEqual(app({}));
});

it("shows the colors to whoever only uses the app", () => {
  const colored = read(app({ fill: "#102030", textColor: "rose" }));
  const shown = showApp({ app: colored, views: {} });
  expect(shown.app.pages[0]!.blocks[0]).toMatchObject({
    fill: "#102030",
    textColor: "rose",
  });
});

it("refuses a color on a view, and one of a button on another block", () => {
  const view = { type: "view", text: undefined, viewId: crypto.randomUUID() };
  expect(readApp(app({ ...view, fill: "red" })).ok).toBe(false);
  expect(readApp(app({ color: "red" })).ok).toBe(false);
});

describe("text on a chosen surface", () => {
  const no = { light: false, dark: false };

  it("is readable with the usual colors", () => {
    expect(hardToRead({})).toEqual(no);
    for (const name of PALETTE) {
      expect(hardToRead({ fill: name })).toEqual(no);
      expect(hardToRead({ textColor: name })).toEqual(no);
    }
    for (const color of ["#000000", "#ffffff", "#777777"]) {
      expect(hardToRead({ fill: color })).toEqual(no);
      expect(hardToRead({ textColor: color })).toEqual(no);
    }
  });

  it("is judged apart for light and dark", () => {
    expect(hardToRead({ fill: "#ffffff", textColor: "#eeeeee" })).toEqual({
      light: true,
      dark: true,
    });
    expect(hardToRead({ fill: "#ffffff", textColor: "blue" })).toEqual({
      light: false,
      dark: true,
    });
  });
});

it("collects the free colors that were used, the latest first", () => {
  const used = read(
    app(
      { fill: "#111111", textColor: "red" },
      { textColor: "#222222" },
      { fill: "#111111" },
    ),
  );
  expect(recentColors(used)).toEqual(["#111111", "#222222"]);
  expect(recentColors(used, 1)).toEqual(["#111111"]);
});
