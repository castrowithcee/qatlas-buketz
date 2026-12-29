// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppBlock } from "@/lib/apps/format";
import { frame, note } from "./test-draft";
import { BlockColorSettings } from "./block-colors";

// Loaded ahead, so that waiting for the picker does not time out on a busy machine.
beforeAll(async () => {
  HTMLElement.prototype.showPopover ??= () => {};
  await import("../color-picker-parts");
});
afterEach(cleanup);

const button = {
  ...frame("knopf", 0, 0, 4, 1),
  ...{ type: "button", label: "Bestellen", ruleId: "r" },
} as unknown as Exclude<AppBlock, { type: "view" }>;

const changed = vi.fn();
const gestures: (string | undefined)[] = [];

function Settings({
  start = button,
  recent = [],
}: {
  start?: Exclude<AppBlock, { type: "view" }>;
  recent?: string[];
}) {
  const [block, setBlock] = useState(start);
  return (
    <BlockColorSettings
      {...{ block, recent }}
      onChange={(change, gesture) => {
        gestures.push(gesture);
        setBlock((one) => {
          const next = change(one) as typeof one;
          changed(next);
          return next;
        });
      }}
    />
  );
}

const open = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name: `${name} wählen` }));
const radio = (name: string) => screen.getByRole("radio", { name });
const last = () => changed.mock.lastCall![0];
const warning = () => screen.getByRole("status").textContent;

describe("the colors of a block", () => {
  it("are three for a button and two for the rest", () => {
    render(<Settings />);
    expect(screen.getAllByRole("button", { name: /wählen$/ })).toHaveLength(3);
    cleanup();
    render(<Settings start={note("a", 0)} />);
    expect(screen.queryByRole("button", { name: /Knopfs/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /wählen$/ })).toHaveLength(2);
  });

  it("are chosen from the palette and taken away", () => {
    render(<Settings />);
    open("Farbe des Knopfs");
    fireEvent.click(radio("Himmelblau"));
    expect(last().color).toBe("sky");
    fireEvent.click(screen.getByRole("button", { name: "Ohne Farbe" }));
    expect(last()).not.toHaveProperty("color");
  });

  it("offer the colors of the app, one step back for one opening", () => {
    gestures.length = 0;
    render(<Settings recent={["#112233"]} />);
    open("Farbe der Fläche");
    fireEvent.click(radio("#112233"));
    expect(last().fill).toBe("#112233");
    fireEvent.click(radio("Rot"));
    expect(gestures[1]).toBe(gestures[0]);
    open("Farbe der Fläche");
    open("Farbe der Fläche");
    fireEvent.click(radio("Blau"));
    expect(gestures[2]).not.toBe(gestures[0]);
  });

  it("take an own color from the field of the picker", async () => {
    render(<Settings />);
    open("Farbe der Fläche");
    const field = await screen.findByRole("textbox", { name: "Farbwert" });
    fireEvent.change(field, { target: { value: "#102a6b" } });
    fireEvent.blur(field);
    expect(last().fill).toBe("#102a6b");
  });

  it("warn about a text that is hard to read, for light and dark apart", () => {
    render(<Settings />);
    expect(warning()).toBe("");
    open("Farbe der Fläche");
    fireEvent.click(radio("Gelb"));
    expect(warning()).toBe("");
    cleanup();
    const hard = (textColor: string) =>
      render(<Settings start={{ ...note("a", 0), textColor, fill: "gray" }} />);
    hard("#777777");
    expect(warning()).toContain("in Hell und Dunkel.");
    cleanup();
    hard("#eeeeee");
    expect(warning()).toContain("in Hell.");
    cleanup();
    hard("#222222");
    expect(warning()).toContain("in Dunkel.");
  });
});
