// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ViewSource } from "../aufgaben/view-options";
import { FieldSheet } from "./field-sheet";

const changed = vi.fn();

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {};
  window.matchMedia ??= () =>
    ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }) as never;
});
afterEach(cleanup);

const source: ViewSource = {
  me: "a",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  people: [],
  fields: [],
};

describe("FieldSheet", () => {
  it("orders and chooses columns with buttons, each step at once", () => {
    render(
      <FieldSheet
        source={source}
        columns={["status", "typ"]}
        onChange={changed}
        onClose={() => {}}
      />,
    );
    const forward = screen.getByRole("button", {
      name: "Typ nach vorn",
      hidden: true,
    });
    fireEvent.click(forward);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Typ nach vorn",
    );
    expect(changed).toHaveBeenLastCalledWith(["typ", "status"]);
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe(
      "Typ steht jetzt an Stelle 1 von 2.",
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Deadline", hidden: true }),
    );
    expect(changed).toHaveBeenLastCalledWith(["typ", "status", "deadline"]);
  });
});
