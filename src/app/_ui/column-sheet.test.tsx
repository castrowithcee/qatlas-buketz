// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ColumnSheet } from "./column-sheet";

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

const choices = {
  columns: [
    { id: "status", name: "Status" },
    { id: "typ", name: "Typ" },
    { id: "deadline", name: "Deadline" },
  ],
  defaultColumns: ["status"],
};

describe("ColumnSheet", () => {
  it("orders and chooses columns with buttons, each step at once", () => {
    render(
      <ColumnSheet
        choices={choices}
        hint="Der Titel steht immer vorn."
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
