// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CleanupAnswer } from "./cleanup-actions";
import { CleanupView, type CleanupRow } from "./cleanup-view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/aufraeumen",
  useRouter: () => ({ push: vi.fn() }),
}));
const actions = vi.hoisted(() => ({
  trashCleanupAction: vi.fn(),
  deleteVersionsAction: vi.fn(),
}));
vi.mock("./cleanup-actions", () => actions);

const row = (id: string, more: Partial<CleanupRow> = {}): CleanupRow => ({
  id,
  name: `${id}.png`,
  contentType: "image/png",
  version: 3,
  updatedOn: "2026-12-01",
  placeKind: "project",
  placeId: "p",
  placeName: "Relaunch",
  folderId: null,
  size: 2048,
  oldVersions: 2,
  oldSize: 1024,
  opens: 0,
  lastOpenedOn: null,
  href: `/dateien/${id}`,
  uses: {
    state: null,
    reasons: [],
    items: [],
    more: 0,
    hidden: 0,
    elsewhere: false,
  },
  ...more,
});

const used = row("logo", {
  uses: {
    state: "seen",
    reasons: ["content", "earlier_version"],
    items: [
      {
        kind: "page",
        id: "s",
        title: "Start",
        shortId: null,
        symbol: null,
        placeKind: "project",
        placeId: "p",
        placeName: "Relaunch",
        tableId: null,
        reason: "content",
        href: "/seiten/s",
      },
    ],
    more: 2,
    hidden: 1,
    elsewhere: true,
  },
});

const PERSONAL =
  "Verwendungen in persönlichen Bereichen anderer werden aus Datenschutzgründen nicht berücksichtigt und nicht angezeigt.";

function show(props: Partial<ComponentProps<typeof CleanupView>> = {}) {
  const rows = props.rows ?? [row("plan")];
  return render(
    <CleanupView
      list="unused"
      rows={rows}
      summary={{ files: rows.length, size: 2048 * rows.length }}
      opensSince="2026-12-01"
      listsSomething={false}
      keepsDays={14}
      withPlace
      lists={{
        unused: "/aufraeumen",
        archived: "/aufraeumen?liste=archiviert",
        not_opened: "/aufraeumen?liste=nicht-geoeffnet",
        old_versions: "/aufraeumen?liste=alte-versionen",
      }}
      filesHref="/dateien"
      trashHref="/papierkorb"
      more={null}
      next={null}
      start={null}
      {...props}
    />,
  );
}

const click = (name: string | RegExp, role = "button") =>
  fireEvent.click(screen.getByRole(role, { name }));
const dialog = () => within(screen.getByRole("dialog"));
const done = (more: Partial<Extract<CleanupAnswer, { status: "done" }>>) => ({
  status: "done",
  deleted: [],
  kept: [],
  ...more,
});

beforeEach(() => {
  actions.trashCleanupAction.mockResolvedValue(
    done({ deleted: [{ id: "plan" }] }),
  );
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("cleanup", () => {
  it("offers nothing without a selection and always names what is left out", () => {
    show();
    expect(screen.queryByRole("button", { name: /löschen/ })).toBeNull();
    expect(screen.getByText(PERSONAL)).toBeTruthy();
    expect(
      screen.getByText("keine Aufrufe seit dem 01.12.2026 bekannt"),
    ).toBeTruthy();
  });

  it.each([
    ["unused", "nirgends verwendet"],
    ["archived", "nur an Archiviertem"],
    ["not_opened", "lange niemand geöffnet"],
    ["old_versions", "früheren Versionen"],
  ] as const)("says that the list %s is empty", (list, text) => {
    show({ list, rows: [] });
    expect(screen.getByText(new RegExp(text))).toBeTruthy();
    expect(screen.getByText(PERSONAL)).toBeTruthy();
  });

  it("confirms unused files and says where they go", async () => {
    show({ rows: [row("plan")] });
    click("plan.png auswählen", "checkbox");
    click("1 löschen, 2 KB");
    expect(dialog().getByText(/14 Tage/)).toBeTruthy();
    expect(dialog().getByText(PERSONAL)).toBeTruthy();
    expect(dialog().queryByRole("checkbox")).toBeNull();
    fireEvent.click(dialog().getByRole("button", { name: "1 löschen" }));
    await waitFor(() =>
      expect(screen.getByText(/in den Papierkorb gelegt/)).toBeTruthy(),
    );
    expect(actions.trashCleanupAction).toHaveBeenCalledWith({
      files: [{ id: "plan", usesState: null }],
    });
    expect(screen.getByRole("link", { name: "Zum Papierkorb" })).toBeTruthy();
    expect(document.activeElement?.textContent).toContain("Papierkorb");
  });

  it("takes used files along only when that is ticked, with the state shown", async () => {
    show({ rows: [row("plan"), used] });
    click("Alle auswählen", "checkbox");
    click("2 löschen, 4 KB");
    const list = within(
      dialog().getByRole("list", { name: "Verwendete Dateien" }),
    );
    expect(list.getByRole("link", { name: "Start" })).toBeTruthy();
    expect(list.getByText("und 2 weitere")).toBeTruthy();
    expect(list.getByText(/1 weitere Stelle/)).toBeTruthy();
    expect(list.getByText(/frühere Fassung/)).toBeTruthy();
    expect(list.getByText(/die hier nicht genannt wird/)).toBeTruthy();
    expect(dialog().getByRole("button", { name: "1 löschen" })).toBeTruthy();
    fireEvent.click(dialog().getByRole("checkbox"));
    fireEvent.click(dialog().getByRole("button", { name: "2 löschen" }));
    await waitFor(() =>
      expect(actions.trashCleanupAction).toHaveBeenCalledWith({
        files: [
          { id: "plan", usesState: null },
          { id: "logo", usesState: "seen" },
        ],
      }),
    );
  });

  it("names what stayed and why", async () => {
    actions.trashCleanupAction.mockResolvedValue(
      done({
        kept: [
          {
            id: "plan",
            reason: "used",
            uses: { ...used.uses, more: 0, hidden: 0, elsewhere: false },
          },
        ],
      }),
    );
    show();
    click("plan.png auswählen", "checkbox");
    click("1 löschen, 2 KB");
    fireEvent.click(dialog().getByRole("button", { name: "1 löschen" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "„plan.png“ bleibt: wird inzwischen verwendet in Seite „Start“.",
      ),
    );
  });

  it("keeps the dialog with a message when no answer comes, and sends once", async () => {
    actions.trashCleanupAction.mockRejectedValue(new Error("offline"));
    show();
    click("plan.png auswählen", "checkbox");
    click("1 löschen, 2 KB");
    const confirm = dialog().getByRole("button", { name: "1 löschen" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(dialog().getByRole("alert").textContent).toContain(
        "Keine Antwort",
      ),
    );
    expect(actions.trashCleanupAction).toHaveBeenCalledTimes(1);
  });

  it("deletes old versions for good, with the version shown", async () => {
    actions.deleteVersionsAction.mockResolvedValue(
      done({ deleted: [{ id: "plan", versions: 2, size: 1024 }] }),
    );
    show({ list: "old_versions" });
    click("plan.png auswählen", "checkbox");
    click("Alte Versionen löschen, 1 KB");
    expect(dialog().getByText(/endgültig weg/)).toBeTruthy();
    fireEvent.click(
      dialog().getByRole("button", { name: "Endgültig löschen" }),
    );
    await waitFor(() =>
      expect(screen.getByText(/2 alte Versionen gelöscht/)).toBeTruthy(),
    );
    expect(actions.deleteVersionsAction).toHaveBeenCalledWith({
      files: [{ id: "plan", version: 3 }],
    });
  });

  it("selects no more than one request takes", () => {
    show({ rows: Array.from({ length: 101 }, (_, n) => row(`f${n}`)) });
    click("Alle auswählen", "checkbox");
    expect(screen.getByRole("button", { name: /^100 löschen/ })).toBeTruthy();
    expect(
      (
        screen.getByRole("checkbox", {
          name: "f100.png auswählen",
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
  });
});
