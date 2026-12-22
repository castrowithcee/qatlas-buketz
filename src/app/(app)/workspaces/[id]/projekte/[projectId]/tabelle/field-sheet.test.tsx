// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_VIEW, type ViewSource } from "../aufgaben/view-options";
import { FieldsButton } from "./field-sheet";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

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

describe("FieldsButton", () => {
  it("orders and chooses columns with buttons and writes the address", () => {
    render(
      <FieldsButton
        path="/t"
        source={source}
        options={DEFAULT_VIEW}
        columns={["status", "typ"]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Felder" }));
    const forward = screen.getByRole("button", { name: "Typ nach vorn" });
    fireEvent.click(forward);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Typ nach vorn",
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Typ steht jetzt an Stelle 1 von 2.",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Deadline" }));
    fireEvent.click(screen.getByRole("button", { name: "Anwenden" }));
    expect(push).toHaveBeenCalledWith(
      "/t?felder=typ&felder=status&felder=deadline",
      { scroll: false },
    );
  });
});
