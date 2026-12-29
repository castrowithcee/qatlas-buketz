// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { HandoverPreviewNote } from "@/app/_ui/handover";
import type { BasesPreview } from "@/app/_ui/handover-actions";
import { finderOf, pickPerson, WithPeople } from "@/app/_ui/people-test";
import { BulkHandover } from "./bulk-handover";

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/persoenlich/a/uebergeben",
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
const actions = vi.hoisted(() => ({
  previewPagesHandoverAction: vi.fn(),
  handOverPagesAction: vi.fn(),
  handoverSetupAction: vi.fn(),
  findManagerAction: vi.fn(),
  previewPlacesHandoverAction: vi.fn(),
  handOverPlacesAction: vi.fn(),
}));
vi.mock("@/app/_ui/handover-actions", () => actions);
vi.mock("@/app/_ui/page-actions", () => ({ pageAction: vi.fn() }));
vi.mock("@/app/_ui/share-actions", () => ({}));

const anna = { id: "u", name: "Anna", email: "anna@example.com" };
const leonie = {
  id: "l",
  name: "Leonie",
  roleName: "Leser",
  external: true,
};

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  actions.handoverSetupAction.mockResolvedValue({
    groups: [],
    roles: [],
    me: { ...anna, mayCreate: false },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
async function show() {
  render(
    <WithPeople find={finderOf([{ id: "b", name: "Ben" }])}>
      <BulkHandover
        workspaceId="w"
        personalId="a"
        pages={[
          { id: "1", title: "Notiz", version: 2 },
          { id: "2", title: "Idee", version: 1 },
        ]}
        places={[{ id: "t", kind: "teamspace", name: "Team" }]}
        projects={[{ id: "p", name: "Garten", version: 3 }]}
        bases={[{ id: "b", name: "Lesestoff", version: 4 }]}
      />
    </WithPeople>,
  );
  await settle();
}
const section = (name: string) => within(screen.getByRole("region", { name }));
async function press(area: string, name: string) {
  const button = section(area).getByRole("button", { name });
  fireEvent.submit(button.closest("form")!);
  await settle();
}

it("previews the chosen pages and names what stands in the way", async () => {
  await show();
  const pages = section("Seiten");
  fireEvent.click(pages.getByRole("checkbox", { name: "Alle auswählen" }));
  fireEvent.click(
    pages.getByRole("button", { name: /^Teamspace oder Projekt:/ }),
  );
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Team" }));
  actions.previewPagesHandoverAction.mockResolvedValue({
    status: "preview",
    seen: "s",
    pages: 3,
    newReaders: [leonie],
    losingReaders: [],
    newHistoryReaders: [leonie],
    files: {
      moving: 1,
      left: [],
      leftHidden: 0,
      copyable: 0,
      isTooMuchToCopy: false,
    },
    endingShares: { total: 0, shares: [] },
    publicChange: { ending: 0, hidden: false, opened: false },
    unselectableFields: [],
  });
  await press("Seiten", "Vorschau für Seiten");
  const preview = pages.getByRole("region", { name: "Vorschau" });
  expect(preview.textContent).toContain("3 Seiten kommen nach „Team“");
  expect(preview.textContent).toContain("Leonie (Leser) Extern");
  expect(preview.textContent).toContain(
    "Frühere Versionen und Verlauf ziehen mit.",
  );

  actions.handOverPagesAction.mockResolvedValue({
    status: "refused",
    message: "Nichts wurde übergeben.",
    items: [{ id: "2", message: "Dafür fehlt dir die Berechtigung." }],
  });
  await press("Seiten", "Seiten übergeben");
  expect(actions.handOverPagesAction).toHaveBeenCalledWith(
    [
      { id: "1", version: 2 },
      { id: "2", version: 1 },
    ],
    "t",
    "s",
  );
  expect(pages.getByRole("alert").textContent).toContain(
    "„Idee“: Dafür fehlt dir die Berechtigung.",
  );
  // The choice stays.
  expect(
    pages.getByRole<HTMLInputElement>("checkbox", { name: "Notiz" }).checked,
  ).toBe(true);
});

it("asks for a manager and previews the projects", async () => {
  await show();
  const projects = section("Projekte");
  expect(
    projects.getByText(/Verwalten muss jemand, der Projekte anlegen/),
  ).toBeTruthy();
  fireEvent.click(projects.getByRole("checkbox", { name: "Garten" }));
  actions.findManagerAction.mockResolvedValue({
    candidate: {
      accountId: "b",
      name: "Ben",
      email: "ben@example.com",
      external: false,
      mayCreate: true,
    },
  });
  await pickPerson(
    projects.getByRole("button", { name: "Verwalter hinzufügen" }),
    "Ben",
  );
  expect(actions.findManagerAction).toHaveBeenLastCalledWith(
    "w",
    "project",
    "b",
  );
  actions.previewPlacesHandoverAction.mockResolvedValue({
    status: "preview",
    seen: "s",
    projects: [
      { id: "p", name: "Garten", tasks: 2, pages: 1, files: 0, boards: 1 },
    ],
    newReaders: [],
    losingReaders: [],
    newHistoryReaders: [],
    endingShares: { total: 0, shares: [] },
    publicChange: { ending: 0, hidden: false, opened: false },
    tasks: {
      newReaders: [],
      losingReaders: [],
      leaving: [{ id: "x", title: "Zaun" }],
      leavingHidden: 2,
      releasesAssignee: true,
    },
    losesOwnAccess: true,
  });
  await press("Projekte", "Vorschau für Projekte");
  expect(actions.previewPlacesHandoverAction).toHaveBeenCalledWith(
    "w",
    "project",
    ["p"],
    { managerIds: ["b"], groupId: "", roleId: "" },
  );
  const text = projects.getByRole("region", { name: "Vorschau" }).textContent;
  expect(text).toContain("2 Aufgaben, 1 Seite, 0 Dateien und 1 Board");
  expect(text).toContain("Zaun");
  expect(text).toContain("2 weitere, die du nicht siehst");
  expect(text).toContain("Die Übergabe ist endgültig.");
  expect(text).toContain("Du selbst verlierst dadurch den Zugriff.");

  // Another choice needs another preview.
  fireEvent.click(projects.getByRole("checkbox", { name: "Garten" }));
  expect(projects.queryByRole("region", { name: "Vorschau" })).toBeNull();
});

it("previews bases with what stays personal, and hands them over", async () => {
  actions.handoverSetupAction.mockResolvedValue({
    groups: [],
    roles: [],
    me: { ...anna, mayCreate: true },
  });
  await show();
  expect(actions.handoverSetupAction).toHaveBeenCalledWith("w", "base");
  const bases = section("Bases");
  fireEvent.click(bases.getByRole("checkbox", { name: "Lesestoff" }));
  actions.previewPlacesHandoverAction.mockResolvedValue({
    status: "preview",
    seen: "s",
    bases: [{ id: "b", name: "Lesestoff", tables: 1, entries: 5, files: 0 }],
    newReaders: [leonie],
    losingReaders: [],
    newHistoryReaders: [leonie],
    staysPrivate: {
      fields: [
        {
          id: "f",
          name: "Zettel",
          baseId: "b",
          tableId: "t",
          tableName: "Bücher",
        },
      ],
      links: 1,
      files: 0,
    },
    endingAppAccess: 2,
    losesOwnAccess: false,
  });
  await press("Bases", "Vorschau für Bases");
  const choice = { managerIds: ["u"], groupId: "", roleId: "" };
  expect(actions.previewPlacesHandoverAction).toHaveBeenCalledWith(
    "w",
    "base",
    ["b"],
    choice,
  );
  const text = bases.getByRole("region", { name: "Vorschau" }).textContent;
  expect(text).toContain("1 Tabelle, 5 Einträge und 0 Dateien");
  expect(text).toContain("Zettel (Tabelle Bücher)");
  expect(text).toContain("führt 1 Verknüpfung dorthin");
  expect(text).toContain("2 Zugänge zu Apps enden dadurch.");
  expect(text).toContain("Eine Base kommt nicht in deinen Bereich zurück.");
  expect(text).toContain("Frühere Versionen der Dateien ziehen mit.");

  actions.handOverPlacesAction.mockResolvedValue({
    status: "done",
    places: [{ name: "Lesestoff", visible: true }],
  });
  await press("Bases", "Bases übergeben");
  expect(actions.handOverPlacesAction).toHaveBeenCalledWith(
    "w",
    "base",
    [{ id: "b", version: 4 }],
    choice,
    "s",
  );
  expect(bases.queryByRole("region", { name: "Vorschau" })).toBeNull();
});

it.each([
  [0, null],
  [1, "1 Zugang zu einer App endet dadurch."],
])("tells of %i ending accesses to apps", (endingAppAccess, said) => {
  const preview: BasesPreview = {
    status: "preview",
    seen: "s",
    bases: [{ id: "b", name: "Lesestoff", tables: 1, entries: 5, files: 0 }],
    newReaders: [],
    losingReaders: [],
    newHistoryReaders: [],
    staysPrivate: { fields: [], links: 0, files: 0 },
    endingAppAccess,
    losesOwnAccess: false,
  };
  render(<HandoverPreviewNote preview={preview} />);
  if (said) screen.getByText(said);
  else expect(screen.queryByText(/App/)).toBeNull();
});
