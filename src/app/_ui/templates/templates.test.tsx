// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NavWorkspace } from "../nav-entries";
import { OwnPlacesProvider } from "../own-places";
import { BuiltInSwitches } from "./built-in-switches";
import { newPlaces } from "./new-places";
import { TemplatePicker } from "./picker";
import { SaveTemplateSheet } from "./save-sheet";
import {
  PlaceTemplateButton,
  PlaceTemplates,
  type BaseAreas,
} from "./use-place-button";

const actions = vi.hoisted(() => ({
  saveTemplateAction: vi.fn(),
  listTemplatesAction: vi.fn(),
  previewTemplateAction: vi.fn(),
  templateTasksAction: vi.fn(),
  createPlaceAction: vi.fn(),
  templateUseAction: vi.fn(),
  switchBuiltInAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const card = (name: string) => ({
  id: name,
  name,
  description: `Zu ${name}`,
  version: 1,
  builtIn: false,
});

describe("SaveTemplateSheet", () => {
  it("says who will see it and sends what was asked", async () => {
    actions.saveTemplateAction.mockResolvedValue({
      status: "done",
      name: "Besprechung",
      hidden: { subtasks: 0, parents: 0, dependencies: 0 },
      omitted: [],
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
      leavesOut: [],
      withEntries: false,
    });
  });
});

describe("SaveTemplateSheet of a project", () => {
  it("leaves out what is unticked and says what did not come along", async () => {
    actions.saveTemplateAction.mockResolvedValue({
      status: "done",
      name: "Umbau",
      hidden: { subtasks: 2, parents: 0, dependencies: 1 },
      omitted: [{ kind: "rule", name: "task.created, notify" }],
    });
    const onSaved = vi.fn();
    render(
      <SaveTemplateSheet
        workspaceId="w"
        kind="project"
        id="p"
        title="Umbau"
        isPersonal={false}
        onClose={() => {}}
        onSaved={onSaved}
      />,
    );
    expect(screen.getByText(/Rechte, Termine/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Dateien" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        "„Umbau“ steht jetzt bei den Vorlagen. Nicht mitgekommen, weil du sie nicht siehst: 2 Unteraufgaben, 1 Abhängigkeit. Ausgelassen: Regel „Aufgabe angelegt, Person benachrichtigen“.",
      ),
    );
    expect(actions.saveTemplateAction).toHaveBeenCalledWith(
      expect.objectContaining({ leavesOut: ["files"] }),
    );
  });
});

describe("SaveTemplateSheet of a base", () => {
  it("takes the entries along only when asked, and says first what that means", async () => {
    actions.saveTemplateAction.mockResolvedValue({
      status: "refused",
      message: "Nein.",
    });
    render(
      <SaveTemplateSheet
        workspaceId="w"
        kind="base"
        id="b"
        title="Inventar"
        isPersonal={false}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    const entries = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Einträge als Beispiele mitnehmen",
    });
    expect(entries.checked).toBe(false);
    const hint = document.getElementById(
      entries.getAttribute("aria-describedby")!,
    )!;
    expect(hint.textContent).toContain("Kundendaten");
    expect(hint.textContent).toContain("5.000");
    fireEvent.click(entries);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    expect(await screen.findByText("Nein.")).toBeTruthy();
    expect(actions.saveTemplateAction).toHaveBeenCalledWith(
      expect.objectContaining({ withEntries: true }),
    );
  });
});

describe("PlaceTemplates of bases", () => {
  const shown = (seesTemplates: boolean, areas: BaseAreas) =>
    render(
      <OwnPlacesProvider
        workspaces={[{ id: "w", seesTemplates } as NavWorkspace]}
      >
        <PlaceTemplates workspaceId="w" kind="base" areas={areas}>
          <PlaceTemplateButton kind="base" />
        </PlaceTemplates>
      </OwnPlacesProvider>,
    );

  it("offers nothing to a guest and to who may create no base", () => {
    shown(false, { team: true, personal: true });
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    shown(true, { team: false, personal: false });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows what is in it, makes it personal and names the fields that became text", async () => {
    actions.listTemplatesAction.mockResolvedValue({
      status: "ok",
      items: [card("Inventar")],
      next: null,
    });
    actions.previewTemplateAction.mockResolvedValue({
      status: "ok",
      outline: [],
      base: {
        tables: [
          {
            id: "t",
            name: "Geräte",
            description: "",
            fields: [{ id: "f", name: "Seit", type: "date" }],
          },
        ],
        apps: [{ id: "a", name: "Ausleihe", description: "" }],
        entries: 2,
      },
    });
    actions.createPlaceAction.mockResolvedValue({
      status: "created",
      id: "base",
      omitted: [{ kind: "field_as_text", name: "Geräte: Halter" }],
    });
    shown(true, { team: true, personal: true });
    fireEvent.click(screen.getByRole("button", { name: "Vorlage" }));
    fireEvent.click(await screen.findByRole("button", { name: "Inventar" }));
    expect(
      await screen.findByText("Mit 2 Einträgen als Beispiel"),
    ).toBeTruthy();
    expect(screen.getByText("(Datum)")).toBeTruthy();
    expect(screen.getByText("Ausleihe")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Persönlich" }));
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(actions.createPlaceAction).toHaveBeenCalledWith(
      "Inventar",
      "Inventar",
      true,
    );
    expect(newPlaces.get("base")).toBe(
      "Nur als Text übernommen: Feld „Geräte: Halter“.",
    );
  });
});

describe("PlaceTemplates", () => {
  it("waits for the worker and opens the new project", async () => {
    actions.listTemplatesAction.mockResolvedValue({
      status: "ok",
      items: [card("Umbau")],
      next: null,
    });
    actions.previewTemplateAction.mockResolvedValue({
      status: "ok",
      outline: [{ id: "b", kind: "board", parentId: null, title: "Skizze" }],
      tasks: {
        count: 2,
        items: [{ id: "t", parentId: null, title: "Dach" }],
        next: 1,
      },
    });
    actions.templateTasksAction.mockResolvedValue({
      status: "ok",
      items: [{ id: "u", parentId: "t", title: "Ziegel" }],
      next: null,
    });
    actions.createPlaceAction.mockResolvedValue({
      status: "ordered",
      useId: "u1",
    });
    actions.templateUseAction.mockResolvedValue({
      status: "created",
      id: "new",
      omitted: [{ kind: "field", name: "Phase" }],
    });
    render(
      <OwnPlacesProvider
        workspaces={[{ id: "w", seesTemplates: true } as NavWorkspace]}
      >
        <PlaceTemplates workspaceId="w" kind="project">
          <PlaceTemplateButton kind="project" />
        </PlaceTemplates>
      </OwnPlacesProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Vorlage" }));
    fireEvent.click(await screen.findByRole("button", { name: "Umbau" }));
    expect(await screen.findByText("2 Aufgaben")).toBeTruthy();
    expect(screen.getByText("Skizze")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Weitere Aufgaben laden" }),
    );
    expect(await screen.findByText("Ziegel")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    expect(await screen.findByText(/Du darfst das Fenster/)).toBeTruthy();
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });
    expect(actions.createPlaceAction).toHaveBeenCalledWith(
      "Umbau",
      "Umbau",
      false,
    );
    expect(newPlaces.get("new")).toBe("Ausgelassen: Feld „Phase“.");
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
    expect(onUse).toHaveBeenCalledWith("Anleitung", "", expect.anything());
    // Back at the card, which has the focus again.
    fireEvent.click(screen.getByRole("button", { name: "Zurück" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Anleitung" }),
      ),
    );
  });

  it("marks the ones that somebody has saved", async () => {
    actions.listTemplatesAction.mockResolvedValue({
      status: "ok",
      items: [card("Wochenrunde"), { ...card("Besprechung"), builtIn: true }],
      next: null,
    });
    render(
      <TemplatePicker
        workspaceId="w"
        kind="page"
        onUse={vi.fn()}
        onClose={() => {}}
      />,
    );
    const own = await screen.findByRole("button", {
      name: "Wochenrunde",
      description: "Zu Wochenrunde Eigene",
    });
    expect(own).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Besprechung",
        description: "Zu Besprechung",
      }),
    ).toBeTruthy();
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

describe("BuiltInSwitches", () => {
  it("switches one off and says why that did not work", async () => {
    actions.switchBuiltInAction.mockResolvedValue({
      status: "refused",
      message: "Das ging nicht.",
    });
    render(
      <BuiltInSwitches
        workspaceId="w"
        templates={[
          {
            ...{ id: "a", kind: "page", name: "Besprechung" },
            ...{ description: "Themen", isOn: true },
          },
          {
            ...{ id: "b", kind: "project", name: "Umbau" },
            ...{ description: "Gewerke", isOn: false },
          },
        ]}
      />,
    );
    expect(
      screen
        .getByRole("switch", { name: "Umbau" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("switch", { name: "Besprechung" }));
    expect(await screen.findByText("Das ging nicht.")).toBeTruthy();
    expect(actions.switchBuiltInAction).toHaveBeenCalledWith("w", "a", false);
  });
});
