// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AppBlock } from "./block";

afterEach(cleanup);

const show = (colors: { fill?: string; textColor?: string }) => {
  render(
    <AppBlock
      block={{
        ...{ id: "b", x: 0, y: 0, w: 3, h: 1, ...colors },
        type: "text",
        text: "Hallo",
      }}
    />,
  );
  return screen.getByText("Hallo").parentElement!;
};

it("adds nothing around a block without colors", () => {
  expect(show({}).className).toBe("");
});

it("gives a block the surface of the palette, or a free one with text that reads on it", () => {
  expect(show({ fill: "sky" }).style.background).toBe("var(--mark-sky)");
  cleanup();
  const free = show({ fill: "#101010" });
  expect(free.style.background).toBe("#101010");
  expect(free.style.getPropertyValue("--block-text")).toBe("#ffffff");
  expect(free.className).not.toContain("bg-bg");
});
