// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ShownSymbols } from "@/lib/symbols/rules";
import {
  Named,
  Sign,
  SymbolsProvider,
  SymbolTile,
  type ObjectSymbol,
} from "./symbol";

afterEach(cleanup);

const NONE = { icon: null, color: null, imageId: null, paletteColor: null };
const known: ShownSymbols = {
  icon: { ...NONE, icon: "wine", color: "#4a7fe0" },
  image: { ...NONE, icon: "wine", imageId: "i" },
  palette: { ...NONE, paletteColor: "red" },
  own: { ...NONE, color: "#ffffff", paletteColor: "gray" },
};
const show = (node: React.ReactNode) =>
  render(<SymbolsProvider value={known}>{node}</SymbolsProvider>).container;

describe("the sign before a name", () => {
  it("shows the icon of a place that the frame knows", () => {
    const sign = show(<Sign kind="teamspace" id="icon" />);
    expect(sign.querySelector("use")!.getAttribute("href")).toMatch(/#wine$/);
    expect(sign.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows an image instead of the icon beside it", () => {
    const sign = show(<Sign kind="project" id="image" />);
    const image = sign.querySelector("img")!;
    expect(image.getAttribute("src")).toBe("/api/symbol-images/i");
    expect(image.getAttribute("alt")).toBe("");
    expect(sign.querySelector("use")).toBeNull();
  });

  it("shows the symbol a page brings along", () => {
    const symbol: ObjectSymbol = { icon: "wine", color: null, imageId: null };
    const sign = show(<Sign kind="page" id="p" symbol={symbol} />);
    expect(sign.querySelector("use")).not.toBeNull();
  });

  it("falls back to what the kind has always had", () => {
    const plain = show(<Sign kind="project" id="unknown" />);
    expect(plain.querySelector("svg.lucide, svg")).not.toBeNull();
    expect(plain.querySelector("use, img")).toBeNull();
    cleanup();
    // The dot of a project, also with a color that nobody has loaded yet.
    for (const sign of [
      <Sign key="a" kind="project" id="palette" />,
      <Sign key="b" kind="project" id="unknown" color="red" />,
      <Sign key="c" kind="project" id="own" />,
    ]) {
      expect(show(sign).querySelector("svg, img")).toBeNull();
      cleanup();
    }
  });

  it("leaves the name of an entry alone", () => {
    const entry = show(<Named kind="project" id="image" name="Weinhandel" />);
    expect(entry.textContent).toBe("Weinhandel");
  });
});

describe("the tile", () => {
  it("has the first letter of a workspace without an icon", () => {
    expect(
      show(
        <SymbolTile kind="workspace" id="own" name="qatlas-one" size="large" />,
      ).textContent,
    ).toBe("q");
    cleanup();
    const chosen = show(
      <SymbolTile kind="workspace" id="icon" name="qatlas-one" size="mark" />,
    );
    expect(chosen.textContent).toBe("");
    expect(chosen.querySelector("use")).not.toBeNull();
  });
});
