// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TemplatePicker } from "./picker";
import { SaveTemplateSheet } from "./save-sheet";

const actions = vi.hoisted(() => ({
  saveTemplateAction: vi.fn(),
  listTemplatesAction: vi.fn(),
  previewTemplateAction: vi.fn(),
}));
vi.mock("./actions", () => actions);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const card = (name: string) => ({
  id: name,
  name,
  description: `Zu ${name}`,
  version: 1,
});

describe("SaveTemplateSheet", () => {
  it("says who will see it and sends what was asked", async () => {
    actions.saveTemplateAction.mockResolvedValue({
      status: "done",
      name: "Besprechung",
    });
    const onSaved = vi.fn();
    render(
      <SaveTemplateSheet
        workspaceId="w"
        kind="page"
        id="p"
        title="Besprechung"
        hasSubpages
        isPersonal
        onClose={() => {}}
        onSaved={onSaved}
      />,
    );
    expect(
      screen.getByText(/in deinem persönlichen Bereich/).textContent,
    ).toContain("außer Gästen");
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        "„Besprechung“ steht jetzt bei den Vorlagen.",
      ),
    );
    expect(actions.saveTemplateAction).toHaveBeenCalledWith({
      workspaceId: "w",
      kind: "page",
      id: "p",
      name: "Besprechung",
      description: "",
      withSubpages: true,
    });
  });
});

describe("TemplatePicker", () => {
  it("shows what is in a template before it is used", async () => {
    actions.listTemplatesAction.mockResolvedValue({
      status: "ok",
      items: [card("Anleitung")],
      next: null,
    });
    actions.previewTemplateAction.mockResolvedValue({
      status: "ok",
      outline: [
        { id: "a", kind: "page", parentId: null, title: "Anleitung" },
        { id: "b", kind: "page", parentId: "a", title: "Schritte" },
      ],
      page: { html: "<p>Wofür?</p>", headings: [] },
    });
    const onUse = vi.fn().mockResolvedValue("Das ging nicht.");
    render(
      <TemplatePicker
        workspaceId="w"
        kind="page"
        onUse={onUse}
        onClose={() => {}}
      />,
    );
    const chosen = await screen.findByRole("button", { name: "Anleitung" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(chosen);
    expect(await screen.findByText("Wofür?")).toBeTruthy();
    expect(screen.getByText("Schritte")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    expect(await screen.findByText("Das ging nicht.")).toBeTruthy();
    expect(onUse).toHaveBeenCalledWith("Anleitung", "");
    // Back at the card, which has the focus again.
    fireEvent.click(screen.getByRole("button", { name: "Zurück" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Anleitung" }),
      ),
    );
  });

  it("searches once the list has more than one part", async () => {
    actions.listTemplatesAction.mockResolvedValue({
      status: "ok",
      items: [card("Eins")],
      next: { name: "eins", id: "Eins" },
    });
    render(
      <TemplatePicker
        workspaceId="w"
        kind="board"
        onUse={vi.fn()}
        onClose={() => {}}
      />,
    );
    const search = await screen.findByRole("searchbox");
    fireEvent.change(search, { target: { value: "zwei" } });
    await waitFor(() =>
      expect(actions.listTemplatesAction).toHaveBeenLastCalledWith(
        "w",
        "board",
        "zwei",
        null,
      ),
    );
  });
});
