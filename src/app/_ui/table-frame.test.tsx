// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_VIEW,
  displayChoices,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import { DisplayContext } from "./display-context";
import { TableFrame } from "./table-frame";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
const changed = vi.fn();
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const source: ViewSource = {
  me: "me",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  people: [],
  fields: [
    {
      fieldId: "n",
      name: "Aufwand",
      type: "number",
      archived: false,
      options: [],
    },
  ],
};
const choices = displayChoices(source);

function Host({ start }: { start: Partial<ViewOptions> }) {
  const [options, set] = useState<ViewOptions>({
    ...DEFAULT_VIEW,
    fields: ["status", "deadline", "feld.n"],
    ...start,
  });
  return (
    <DisplayContext
      value={{
        choices,
        options,
        onChange: (next) => {
          changed(viewQuery(next as ViewOptions));
          set(next as ViewOptions);
        },
        fieldLinks: { "feld.n": "/felder" },
      }}
    >
      <TableFrame
        label="Aufgaben"
        name={{ id: "titel", title: "Aufgabe", width: 280 }}
        columns={(options.fields ?? []).map((id) => ({
          id,
          title: choices.columns.find((one) => one.id === id)!.name,
          width: 144,
        }))}
        menu
      >
        <tbody />
      </TableFrame>
    </DisplayContext>
  );
}
const show = (start: Partial<ViewOptions> = {}) =>
  render(<Host start={start} />);
const heading = (name: string) => screen.getByRole("columnheader", { name });
const menu = (name: string) =>
  within(screen.getByRole("menu", { name: `Spalte ${name}`, hidden: true }));
const grip = (name: string) =>
  screen.getByRole("separator", { name: `Breite von ${name}` });
const COLUMNS = "felder=status&felder=deadline&felder=feld.n";

describe("the headings of a table", () => {
  it("are menus that say what is sorted and filtered by", () => {
    show({ sort: "deadline", filters: { status: ["x"] } });
    expect(heading("Deadline").getAttribute("aria-sort")).toBe("ascending");
    expect(heading("Status").getAttribute("aria-sort")).toBeNull();
    expect(within(heading("Status")).getByRole("button").textContent).toContain(
      "gefiltert",
    );
    // Nothing sorts or filters by the title.
    expect(within(heading("Aufgabe")).queryByRole("button")).toBeNull();
  });

  it("filter in the same menu", () => {
    show();
    fireEvent.click(menu("Deadline").getByText("Danach filtern"));
    fireEvent.click(screen.getByText("Überfällig"));
    expect(changed).toHaveBeenLastCalledWith(
      `?${COLUMNS}&deadline=ueberfaellig`,
    );
  });

  it("lead to the field, for who may edit it", () => {
    show();
    expect(menu("Deadline").queryByText("Feld bearbeiten")).toBeNull();
    fireEvent.click(menu("Aufwand").getByText("Feld bearbeiten"));
    expect(router.push).toHaveBeenCalledWith("/felder");
  });

  it("keep the focus when their column is hidden", () => {
    show();
    fireEvent.click(menu("Status").getByText("Ausblenden"));
    expect(changed).toHaveBeenLastCalledWith("?felder=deadline&felder=feld.n");
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
    expect(document.activeElement).toBe(
      within(heading("Deadline")).getByRole("button"),
    );
  });
});

describe("the width of a column", () => {
  it("changes with the arrow keys, and is kept once the key is released", () => {
    show();
    const edge = grip("Status");
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    expect(edge.getAttribute("aria-valuenow")).toBe("176");
    expect(heading("Status").getAttribute("style")).toContain("11rem");
    expect(changed).not.toHaveBeenCalled();
    fireEvent.keyUp(edge, { key: "ArrowRight" });
    // The name keeps the width it had.
    expect(changed).toHaveBeenLastCalledWith(
      `?${COLUMNS}&breite=status%3A176&breite=titel%3A280`,
    );
    fireEvent.click(menu("Deadline").getByText("Alle Breiten zurücksetzen"));
    expect(changed).toHaveBeenLastCalledWith(`?${COLUMNS}`);
  });

  it("follows the pointer down to the least one", () => {
    show();
    const edge = grip("Status");
    edge.setPointerCapture = () => {};
    fireEvent.pointerDown(edge, { button: 0, clientX: 300 });
    fireEvent.pointerMove(edge, { clientX: 340 });
    expect(edge.getAttribute("aria-valuenow")).toBe("184");
    fireEvent.pointerMove(edge, { clientX: 0 });
    expect(changed).not.toHaveBeenCalled();
    fireEvent.lostPointerCapture(edge);
    expect(changed.mock.lastCall![0]).toContain("breite=status%3A64");
  });

  it("stays as it was with Escape and without a move", () => {
    show();
    const edge = grip("Status");
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    fireEvent.keyDown(edge, { key: "Escape" });
    fireEvent.keyUp(edge, { key: "Escape" });
    edge.setPointerCapture = () => {};
    fireEvent.pointerDown(edge, { button: 0, clientX: 300 });
    fireEvent.lostPointerCapture(edge);
    expect(changed).not.toHaveBeenCalled();
    expect(edge.getAttribute("aria-valuenow")).toBe("144");
  });
});
