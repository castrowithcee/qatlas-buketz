// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BaseDiagram } from "@/lib/bases/diagram";
import { Relations } from "./relations";

const actions = vi.hoisted(() => ({ arrangeAction: vi.fn() }));
vi.mock("./actions", () => actions);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const diagram: BaseDiagram = {
  tables: [
    {
      id: "a",
      baseId: "b",
      baseName: null,
      name: "Weine",
      fields: [
        { id: "a0", name: "Name", type: "text" },
        { id: "a1", name: "Lieferant", type: "link" },
        { id: "a2", name: "Geheim", type: "link" },
      ],
    },
    {
      id: "c",
      baseId: "d",
      baseName: "Einkauf",
      name: "Lieferanten",
      fields: [{ id: "c0", name: "Sortiment", type: "link" }],
    },
  ],
  relations: [
    {
      tableId: "a",
      fieldId: "a1",
      to: "c",
      toFieldId: "c0",
      many: false,
      shared: true,
    },
    {
      tableId: "a",
      fieldId: "a2",
      to: "hidden",
      toFieldId: null,
      many: true,
      shared: true,
    },
  ],
  positions: [{ node: "a", x: 0, y: 16 }],
  canArrange: true,
};
const show = (props: Partial<Parameters<typeof Relations>[0]> = {}) =>
  render(<Relations workspaceId="w" baseId="b" diagram={diagram} {...props} />);
const card = (node: string) =>
  document.querySelector<HTMLElement>(`[data-card="${node}"]`)!;

describe("the relations of a base", () => {
  it("lists what the diagram shows and offers no editing", () => {
    show();
    const rows = screen.getAllByRole("listitem");
    const list = rows
      .filter((row) => row.textContent!.includes("Feld „"))
      .map((row) => row.textContent);
    expect(list).toEqual([
      "Weine zu Einkauf / LieferantenFeld „Lieferant“, viele zu einem. Am anderen Ende: „Sortiment“",
      "Weine zu Keine BerechtigungFeld „Geheim“, viele zu vielen. Am anderen Ende nicht sichtbar",
    ]);
    expect(screen.queryByRole("button", { name: /Bearbeiten/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Weine/ })).toBeTruthy();
  });

  it("offers editing at line, field and row once a function is passed", () => {
    const onEdit = vi.fn();
    show({ onEdit });
    const edit = screen.getAllByRole("button", { name: /Feld Lieferant, zu/ });
    expect(edit).toHaveLength(2);
    fireEvent.click(edit[0]!);
    fireEvent.click(screen.getByRole("button", { name: /^Lieferant/ }));
    expect(onEdit.mock.calls).toEqual([["a1"], ["a1"]]);
  });

  it("offers editing only for the links that can be edited", () => {
    const onEdit = vi.fn();
    show({ onEdit, editable: new Set(["a1"]) });
    expect(screen.queryByRole("button", { name: /Geheim/ })).toBeNull();
    // The field of the other side opens the link that it belongs to.
    fireEvent.click(screen.getByRole("button", { name: /^Sortiment/ }));
    expect(onEdit.mock.calls).toEqual([["a1"]]);
  });

  it("moves a card with the arrow keys and stores it once", async () => {
    actions.arrangeAction.mockResolvedValue(null);
    show();
    const head = screen.getByRole("link", { name: /Weine/ });
    fireEvent.keyDown(head, { key: "ArrowRight" });
    fireEvent.keyDown(head, { key: "ArrowRight" });
    fireEvent.keyUp(head, { key: "ArrowRight" });
    expect(card("a").style.left).toBe("1.25rem");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "„Weine“ verschoben und gespeichert",
      ),
    );
    expect(actions.arrangeAction).toHaveBeenCalledTimes(1);
    const [, , moved, placed] = actions.arrangeAction.mock.calls[0]!;
    expect(moved).toEqual([{ node: "a", x: 20, y: 16 }]);
    // The cards without a stored place keep theirs.
    expect(placed.map(({ node }: { node: string }) => node)).toEqual([
      "c",
      "hidden",
    ]);
  });

  it("puts the card back when the server refuses", async () => {
    actions.arrangeAction.mockResolvedValue("Die Base ist archiviert.");
    show();
    const head = screen.getByRole("link", { name: /Weine/ });
    fireEvent.keyDown(head, { key: "ArrowDown" });
    fireEvent.keyUp(head, { key: "ArrowDown" });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Die Base ist archiviert.",
    );
    expect(card("a").style.top).toBe("1rem");
  });

  it("moves nothing without the right", () => {
    show({ diagram: { ...diagram, canArrange: false } });
    const head = screen.getByRole("link", { name: /Weine/ });
    fireEvent.keyDown(head, { key: "ArrowRight" });
    expect(card("a").style.left).toBe("0rem");
    expect(actions.arrangeAction).not.toHaveBeenCalled();
  });
});
