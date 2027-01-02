// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeleteSetting, type DeletablePlace } from "./delete-place";
import { leavePlace } from "./follow-changes";
import {
  deletePlaceAction,
  previewPlaceDeletionAction,
  restorePlaceAction,
} from "./place-trash-actions";
import { offerUndo, UndoHost } from "./undo";

const next = vi.hoisted(() => ({
  pathname: "",
  router: { replace: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => next.pathname,
  useRouter: () => next.router,
}));
vi.mock("./place-trash-actions", () => ({
  deletePlaceAction: vi.fn(),
  previewPlaceDeletionAction: vi.fn(),
  restorePlaceAction: vi.fn(),
}));
const settle = vi.hoisted(() => vi.fn());
vi.mock("./follow-changes", () => ({ leavePlace: vi.fn(() => settle) }));

const EMPTY = {
  tasks: 0,
  tasksElsewhere: 0,
  pages: 0,
  files: 0,
  boards: 0,
  tables: 0,
  entries: 0,
};
beforeEach(() => {
  next.pathname = "/workspaces/w/projekte/p/einstellungen";
  vi.mocked(previewPlaceDeletionAction).mockResolvedValue({
    status: "ok",
    contents: { ...EMPTY, tasks: 1200, tasksElsewhere: 1, pages: 1 },
    shownOn: null,
    guestLinks: 0,
    until: "23.01.27, 10:00",
    seen: "as shown",
  });
  vi.mocked(deletePlaceAction).mockResolvedValue({
    status: "deleted",
    message: "Projekt „Dach“ gelöscht.",
    version: 3,
    href: "/workspaces/w/projekte",
  });
});
afterEach(() => {
  cleanup();
  act(() => offerUndo(null));
  vi.clearAllMocks();
});

const settled = () => act(async () => {});
async function ask(kind: DeletablePlace["kind"] = "project", archived = false) {
  render(
    <>
      <DeleteSetting
        place={{ kind, id: "p" }}
        name="Dach"
        version={3}
        archived={archived}
      />
      <UndoHost />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Löschen" }));
  await settled();
}
const dialog = () => screen.getByRole("dialog");
/** With the button of the sheet, which sends its form. */
async function confirm() {
  const buttons = screen.getAllByRole("button", { name: "Löschen" });
  fireEvent.click(buttons.find((button) => dialog().contains(button))!);
  await settled();
}

it("says what goes, what stays and until when it can come back", async () => {
  await ask();
  expect(
    screen.getByRole("dialog", { name: "Projekt „Dach“ löschen?" }),
  ).toBeTruthy();
  for (const text of [
    "Das Projekt enthält 1.200 Aufgaben und 1 Seite. 1 Aufgabe davon liegt auch in einem anderen Projekt und bleibt dort.",
    "Bis 23.01.27, 10:00 liegt alles im Papierkorb",
    "Archivieren",
  ]) {
    expect(dialog().textContent).toContain(text);
  }
  cleanup();

  vi.mocked(previewPlaceDeletionAction).mockResolvedValue({
    status: "ok",
    contents: { ...EMPTY, tables: 2, entries: 1 },
    shownOn: {
      pageCount: 1,
      pages: [{ id: "s", title: "Lagerplan" }],
      hiddenPageCount: 0,
      publicCount: 2,
    },
    guestLinks: 1,
    until: null,
    seen: "",
  });
  await ask("base", true);
  expect(dialog().textContent).toContain(
    "Die Base enthält 2 Tabellen und 1 Eintrag.",
  );
  expect(dialog().textContent).toContain(
    "1 Seite zeigt die Base dann nicht mehr: „Lagerplan“.",
  );
  expect(dialog().textContent).toContain("2 öffentliche Freigaben");
  expect(dialog().textContent).toContain("ohne Frist");
  expect(dialog().textContent).toContain("1 Link für Gäste endet");
  expect(dialog().textContent).not.toContain("Archivieren");
});

it("asks for no name and keeps the first focus off the button that deletes", async () => {
  vi.mocked(previewPlaceDeletionAction).mockResolvedValue({
    status: "ok",
    contents: EMPTY,
    shownOn: null,
    guestLinks: 0,
    until: null,
    seen: "",
  });
  await ask("base");
  expect(dialog().textContent).toContain("Die Base ist leer.");
  expect(dialog().querySelector("input")).toBeNull();
  expect(document.activeElement).toBe(dialog());
});

it("leaves the deleted place, with a way back", async () => {
  await ask();
  await confirm();
  expect(deletePlaceAction).toHaveBeenCalledExactlyOnceWith({
    kind: "project",
    id: "p",
    version: 3,
    seen: "as shown",
    leaves: true,
  });
  expect(leavePlace).toHaveBeenCalledExactlyOnceWith("p");
  expect(settle).toHaveBeenCalledExactlyOnceWith(true);
  expect(next.router.replace).toHaveBeenCalledWith("/workspaces/w/projekte");
  expect(next.router.refresh).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();

  vi.mocked(restorePlaceAction).mockResolvedValue({
    ok: true,
    message: "Projekt „Dach“ ist wiederhergestellt.",
  });
  expect(screen.getByRole("status").textContent).toContain("„Dach“ gelöscht.");
  fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
  await settled();
  expect(restorePlaceAction).toHaveBeenCalledWith({
    kind: "project",
    id: "p",
    version: 3,
  });
  expect(screen.getByRole("status").textContent).toContain("wiederhergestellt");
});

it("stays where it is after deleting another place", async () => {
  next.pathname = "/workspaces/w/projekte";
  await ask();
  await confirm();
  expect(vi.mocked(deletePlaceAction).mock.calls[0]![0].leaves).toBe(false);
  expect(leavePlace).not.toHaveBeenCalled();
  expect(next.router.replace).not.toHaveBeenCalled();
});

it("stays open after a refusal and bases the next try on what is stored now", async () => {
  vi.mocked(deletePlaceAction).mockResolvedValueOnce({
    status: "refused",
    message: "Hier wurde inzwischen etwas geändert.",
    now: {
      name: "Dach 2",
      version: 5,
      preview: {
        status: "ok",
        contents: { ...EMPTY, pages: 7 },
        shownOn: null,
        guestLinks: 0,
        until: null,
        seen: "as it is now",
      },
    },
  });
  await ask();
  await confirm();
  expect(settle).toHaveBeenCalledExactlyOnceWith(false);
  expect(next.router.replace).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("geändert");
  expect(
    screen.getByRole("dialog", { name: "Projekt „Dach 2“ löschen?" })
      .textContent,
  ).toContain("Das Projekt enthält 7 Seiten.");
  await confirm();
  expect(vi.mocked(deletePlaceAction).mock.calls[1]![0]).toMatchObject({
    version: 5,
    seen: "as it is now",
  });
});

it("offers nothing to send while it cannot say what goes", async () => {
  vi.mocked(previewPlaceDeletionAction).mockRejectedValue(new Error());
  await ask();
  expect(screen.getByRole("alert").textContent).toContain("nicht geantwortet");
  expect(dialog().textContent).not.toContain("Löschen");
  fireEvent.submit(dialog().querySelector("form")!);
  await settled();
  expect(deletePlaceAction).not.toHaveBeenCalled();
});
