// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShownConversion } from "../../../../conversion-actions";
import { ConvertSection } from "./convert-section";
import type { ShownField } from "./types";
import { selectOf } from "@/app/_ui/select-test";

const actions = vi.hoisted(() => ({
  previewConversionAction: vi.fn(),
  convertFieldAction: vi.fn(),
}));
vi.mock("../../../../conversion-actions", () => actions);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const place = { workspaceId: "w", baseId: "b", tableId: "t" };
const field = (extra: Partial<ShownField> = {}): ShownField => ({
  id: "f",
  name: "Art",
  description: "",
  type: "text",
  format: null,
  required: false,
  defaultValue: null,
  version: 1,
  detail: null,
  options: [],
  ...extra,
});
const preview = (lost = 0, state = "s1"): ShownConversion => ({
  type: "single_select",
  state,
  values: {
    total: 3 + lost,
    unchanged: 3,
    changed: 0,
    notConvertible: lost,
    trashed: 0,
    trashedNotConvertible: 0,
  },
  changes: [],
  losses: lost ? [{ id: "e", name: "Bohrer", text: "sehr lang" }] : [],
  newOptions: { total: 1, names: ["Möbel"], trashedOnly: 0 },
  reactivatedOptions: { total: 0, names: [] },
  deactivatedOptions: 0,
  defaultValue: null,
  formulas: { fields: [], hidden: 2 },
  views: {
    items: [
      { id: "v", name: "Offen", table: "Geräte", omits: ["die Sortierung"] },
    ],
    hidden: 0,
  },
});
const button = (name: string) => screen.getByRole("button", { name });
const show = (extra?: Partial<ShownField>) =>
  render(<ConvertSection place={place} field={field(extra)} />);

async function look(answer: ShownConversion) {
  actions.previewConversionAction.mockResolvedValue({
    status: "ok",
    preview: answer,
  });
  fireEvent.change(
    selectOf(screen.getByRole("combobox", { name: "Neuer Typ" })),
    {
      target: { value: "single_select" },
    },
  );
  fireEvent.click(button("Vorschau ansehen"));
  const heading = await screen.findByRole("heading", {
    name: "Vorschau: Umwandlung in Einfachauswahl",
  });
  await waitFor(() => expect(document.activeElement).toBe(heading));
}

describe("changing the type of a field", () => {
  it("shows only what happens and converts without a confirmation", async () => {
    actions.convertFieldAction.mockResolvedValue({ status: "started" });
    show();
    await look(preview());
    const shown = screen.getByRole("region", { name: "Vorschau" }).textContent;
    expect(shown).toContain("3 Werte bleiben gleich");
    expect(shown).toContain("Möbel");
    expect(shown).toContain("die Sortierung");
    expect(shown).not.toContain("verloren");
    expect(shown).not.toContain("Papierkorb");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(button("Umwandeln"));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "In Einfachauswahl umgewandelt.",
      ),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("status")),
    );
    expect(actions.convertFieldAction).toHaveBeenCalledWith({
      place,
      fieldId: "f",
      type: "single_select",
      state: "s1",
      emptied: 0,
    });
  });

  it("asks for the loss again when the preview was outdated", async () => {
    actions.convertFieldAction.mockResolvedValue({
      status: "refused",
      message: "Das Feld wurde inzwischen geändert.",
      preview: preview(2, "s2"),
    });
    show();
    await look(preview(1));
    expect(screen.getByRole("region").textContent).toContain("Bohrer");
    fireEvent.click(button("Umwandeln"));
    expect(actions.convertFieldAction).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Ja, 1 Wert geht verloren" }),
    );
    fireEvent.click(button("Umwandeln"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "inzwischen geändert",
    );
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Ja, 2 Werte gehen verloren",
      }).checked,
    ).toBe(false);
  });

  it.each([
    ["running", "Wird umgewandelt, 4.500 von 100.000"],
    ["blocked", "Umwandlung angehalten, 4.500 von 100.000"],
  ] as const)("offers no second one while %s", (status, text) => {
    show({
      type: "number",
      conversion: { from: "text", status, done: 4500, total: 100_000 },
    });
    expect(screen.getByRole("status").textContent).toBe(text);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText(/den Wert neu ein/) !== null).toBe(
      status === "blocked",
    );
  });

  it("says why a type stays", () => {
    show({ type: "person" });
    expect(screen.getByText(/Personenfeld lässt sich nicht/)).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
