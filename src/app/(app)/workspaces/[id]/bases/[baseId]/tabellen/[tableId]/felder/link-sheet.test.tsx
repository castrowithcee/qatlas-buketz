// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateLinkSheet, EditLinkSheet, linkSentence } from "./link-sheet";

const actions = vi.hoisted(() => ({
  createBaseFieldAction: vi.fn(),
  loadLinkFieldAction: vi.fn(),
  loadLinkTargetsAction: vi.fn(),
  saveLinkFieldAction: vi.fn(),
}));
vi.mock("../../../../field-actions", () => actions);
vi.mock("@/app/_ui/delete-base", () => ({ DeleteBaseSheet: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const place = { workspaceId: "w", baseId: "b", tableId: "a" };
const tables = [
  { id: "a", name: "Weine", baseId: "b", baseName: null, otherSide: "ok" },
  {
    id: "c",
    name: "Rebsorten",
    baseId: "d",
    baseName: "Keller",
    otherSide: "forbidden",
  },
];
const input = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

describe("the windows of a link", () => {
  it("says what the choice means without inflecting the tables", () => {
    const names = { from: "Weine", to: { table: "Rebsorten" } };
    expect(linkSentence({ ...names, multiple: true, shared: true })).toBe(
      "Jeder Eintrag in „Weine“ kann mit mehreren Einträgen in „Rebsorten“ verknüpft sein, und jeder Eintrag in „Rebsorten“ mit mehreren in „Weine“.",
    );
    expect(
      linkSentence({
        from: "Weine",
        to: { kind: "task" },
        multiple: false,
        shared: true,
      }),
    ).toBe("Jeder Eintrag in „Weine“ kann mit einer Aufgabe verknüpft sein.");
  });

  it("locks the other side that the account may not add and keeps the input", async () => {
    actions.loadLinkTargetsAction.mockResolvedValue(tables);
    actions.createBaseFieldAction.mockResolvedValue({
      message: "Der Name ist leer.",
      at: "name",
    });
    render(
      <CreateLinkSheet
        place={place}
        title="Verknüpfung anlegen"
        text={{ name: "Sorten", description: "" }}
        onText={() => {}}
        head={() => null}
        onClose={() => {}}
        onCreated={() => {}}
      />,
    );
    const mirror = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "Am anderen Ende zeigen",
    });
    expect(mirror.disabled).toBe(true);
    expect(
      screen.getByText("In der Base „Keller“ darfst du keine Felder anlegen."),
    ).toBeTruthy();
    fireEvent.submit(input("Name des Felds").form!);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Der Name ist leer.",
    );
    expect(input("Name des Felds").getAttribute("aria-invalid")).toBe("true");
    expect(input("Name des Felds").value).toBe("Sorten");
    const sent = actions.createBaseFieldAction.mock.calls[0]![1] as FormData;
    expect([sent.get("target"), sent.get("mirror")]).toEqual(["c", "false"]);
  });

  it("sends only what was changed", async () => {
    actions.loadLinkFieldAction.mockResolvedValue({
      name: "Sorten",
      description: "",
      version: 3,
      multiple: true,
      kind: "entry",
      tableName: "Weine",
      target: null,
      other: null,
    });
    actions.saveLinkFieldAction.mockResolvedValue({
      status: "refused",
      at: "multiple",
      message: "Ein Eintrag ist mit mehreren verbunden.",
    });
    render(
      <EditLinkSheet
        place={place}
        fieldId="f"
        title="Verknüpfung bearbeiten"
        onClose={() => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("radio", { name: "einen Eintrag" }),
    );
    expect(screen.getByText("Keine Berechtigung")).toBeTruthy();
    fireEvent.submit(input("Name des Felds").form!);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "mit mehreren verbunden",
    );
    expect(actions.saveLinkFieldAction).toHaveBeenCalledWith(place, "f", {
      own: { version: 3, multiple: false },
    });
  });
});
