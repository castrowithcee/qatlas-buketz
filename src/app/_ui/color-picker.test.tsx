// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ColorPicker } from "./color-picker";

// Loaded ahead, so that waiting for the picker does not time out on a busy machine.
beforeAll(async () => {
  await import("./color-picker-parts");
});
afterEach(cleanup);

const onChange = vi.fn();

function Held() {
  const [value, setValue] = useState("#4a7fe0");
  return (
    <>
      <ColorPicker
        label="Farbe der App"
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
      <button type="button" onClick={() => setValue("#dc4a4a")}>
        Rot
      </button>
    </>
  );
}

const field = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Farbwert" });
const enter = (value: string) => {
  fireEvent.change(field(), { target: { value } });
  fireEvent.blur(field());
};

describe("the color picker", () => {
  it("names its parts in German and takes a typed value", async () => {
    render(<Held />);
    await screen.findByRole("textbox", { name: "Farbwert" });
    expect(screen.getByRole("slider", { name: /Farbton/ })).toBeTruthy();
    expect(
      screen.getAllByRole("slider", { name: /Farbe der App/ })[0],
    ).toBeTruthy();
    expect(field().value.toLowerCase()).toBe("#4a7fe0");

    enter("#102A6B");
    expect(onChange).toHaveBeenLastCalledWith("#102a6b");

    // What cannot be read changes nothing.
    onChange.mockClear();
    enter("");
    expect(onChange).not.toHaveBeenCalled();
    expect(field().value.toLowerCase()).toBe("#102a6b");
  });

  it("follows a value set from outside", async () => {
    render(<Held />);
    await screen.findByRole("textbox", { name: "Farbwert" });
    fireEvent.click(screen.getByRole("button", { name: "Rot" }));
    expect(field().value.toLowerCase()).toBe("#dc4a4a");
  });
});
