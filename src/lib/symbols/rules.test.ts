import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isSymbolName, knownSymbol, SYMBOL_LIBRARY } from "./library";
import {
  nearestPaletteColor,
  normalizeSymbolColor,
  SYMBOL_COLORS,
} from "./rules";
import { detectSymbolImage } from "./write";

describe("the color of a symbol", () => {
  it("is six hex digits", () => {
    expect(normalizeSymbolColor("#4A7FE0")).toBe("#4a7fe0");
    for (const input of ["", "4a7fe0", "#4a7", "#4a7fe0ff", "red", "#4a7fe0\n"])
      expect(normalizeSymbolColor(input), input).toBeNull();
    expect(new Set(SYMBOL_COLORS).size).toBe(20);
    for (const color of SYMBOL_COLORS)
      expect(normalizeSymbolColor(color)).toBe(color);
  });

  it("leads to the nearest color of the palette", () => {
    for (const [color, name] of [
      ["#dc4a4a", "red"],
      ["#e8683a", "orange"],
      ["#d8b11e", "yellow"],
      ["#8fae2b", "green"],
      ["#1f8f6b", "green"],
      ["#0f7f96", "teal"],
      ["#3a9bd9", "blue"],
      ["#2f5fd0", "blue"],
      ["#8a6fd1", "purple"],
      ["#d2559b", "pink"],
      ["#7c8493", "gray"],
      ["#3d4450", "gray"],
      ["#000000", "gray"],
      ["#ffffff", "gray"],
      ["#102a6b", "blue"],
    ] as const)
      expect(nearestPaletteColor(color), color).toBe(name);
  });

  it("knows the palette of the app", () => {
    const css = readFileSync(
      join(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    const labels = [...css.matchAll(/--label-(\w+): (#[0-9a-f]{6});/g)];
    expect(labels).toHaveLength(9);
    for (const [, name, color] of labels)
      expect(nearestPaletteColor(color!), color).toBe(name);
  });
});

describe("the library of symbols", () => {
  const names = SYMBOL_LIBRARY.flatMap(({ symbols }) =>
    symbols.map(([name]) => name),
  );

  it("has every symbol once, with a group and words", () => {
    expect(names.length).toBeGreaterThanOrEqual(400);
    expect(new Set(names).size).toBe(names.length);
    const groups = SYMBOL_LIBRARY.map(({ group }) => group);
    expect(new Set(groups).size).toBe(groups.length);
    for (const { group, symbols } of SYMBOL_LIBRARY) {
      expect(group).not.toBe("");
      for (const [name, words] of symbols) {
        expect(name).toMatch(/^[a-z0-9-]{1,60}$/);
        expect(words, name).toMatch(/^[a-z0-9äöüßé]+( [a-z0-9äöüßé]+)*$/);
      }
    }
  });

  it("has the shape of every symbol and of no other", () => {
    const sprite = readFileSync(join(__dirname, "symbols.svg"), "utf8");
    const shapes = [
      ...sprite.matchAll(
        /<symbol id="([^"]+)" viewBox="0 0 24 24">(<.+>)<\/symbol>/g,
      ),
    ];
    expect(shapes.map(([, name]) => name)).toEqual(names.toSorted());
    expect(sprite).not.toMatch(/<script|<style|href|\son\w+=/i);
  });

  it("does not know a name it does not have", () => {
    expect(isSymbolName("wine")).toBe(true);
    expect(isSymbolName("constructor")).toBe(false);
    expect(knownSymbol("no-longer-there")).toBeNull();
    expect(knownSymbol(null)).toBeNull();
  });
});

describe("the image of a symbol", () => {
  const start = (text: string) => Buffer.from(text, "latin1");

  it("is a PNG, JPEG or WebP by its content", () => {
    for (const [content, type] of [
      ["\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "image/png"],
      ["\xff\xd8\xff\xe0", "image/jpeg"],
      ["RIFF\0\0\0\0WEBPVP8 ", "image/webp"],
    ] as const)
      expect(detectSymbolImage(start(content))).toBe(type);
  });

  it("is nothing else", () => {
    for (const content of [
      "",
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
      '<?xml version="1.0"?><svg/>',
      "\x89PNG\r\n\x1a\n\0\0\0\rIHDR<svg onload=alert(1)>",
      "GIF89a",
      "%PDF-1.7",
    ])
      expect(detectSymbolImage(start(content)), content).toBeNull();
  });
});
