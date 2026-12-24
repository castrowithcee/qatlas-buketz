// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { shareTaskAction, type SharePreview } from "../share-actions";
import { ProjectList } from "./project-list";

const router = { back: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../share-actions", () => ({ shareTaskAction: vi.fn() }));

// happy-dom knows no popovers.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const preview: SharePreview = {
  status: "preview",
  change: "add",
  targetId: "b",
  targetName: "Bad",
  scope: "subtree",
  subtasks: 2,
  version: 4,
  seen: "[]",
  newReaders: [
    { id: "1", name: "Ada", roleName: "Leser", external: true },
    { id: "2", name: "Ben", roleName: "Leser", external: false },
  ],
  releasesAssignee: false,
  personalAndTeam: false,
  message: null,
};
const show = () =>
  render(
    <ProjectList
      target={{ workspaceId: "w", projectId: "a", taskId: "t" }}
      projects={[{ id: "a", name: "Keller", removable: false }]}
      hidden={2}
      targets={[{ id: "b", name: "Bad" }]}
    />,
  );
const click = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const choose = async () => {
  await click(/^Weiteres Projekt:/);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Bad" }));
  await click("Vorschau");
};

describe("ProjectList", () => {
  it("is closed until there is something to see", async () => {
    const { container } = show();
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe(
      "Weitere Projekte",
    );
  });

  it("offers no removal that is not allowed and counts hidden projects", () => {
    show();
    expect(screen.getByText("2 Projekte ohne Zugriff")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /entfernen/ })).toBe(null);
  });

  it("says who decides where the team and a personal area have the task", async () => {
    const rule = /^Solange die Aufgabe in einem Teamprojekt liegt/;
    vi.mocked(shareTaskAction).mockResolvedValueOnce(preview);
    show();
    await choose();
    expect(screen.queryByText(rule)).toBe(null);
    vi.mocked(shareTaskAction).mockResolvedValueOnce({
      ...preview,
      personalAndTeam: true,
      releasesAssignee: true,
    });
    await choose();
    expect(screen.getByText(rule)).toBeTruthy();
    expect(screen.getByText(/wird ausgetragen/)).toBeTruthy();
  });

  it("shows who is new, marking externals, before it can be confirmed", async () => {
    vi.mocked(shareTaskAction).mockResolvedValueOnce(preview);
    show();
    expect(screen.queryByRole("button", { name: "Bestätigen" })).toBe(null);
    await choose();
    const readers = screen.getByRole("list", { name: "Neu lesen können" });
    expect(readers.textContent).toBe("Ada (Leser) ExternBen (Leser)");
    expect(screen.getByText("2 Unteraufgaben sind betroffen.")).toBeTruthy();

    vi.mocked(shareTaskAction).mockResolvedValueOnce({ status: "done" });
    await click("Bestätigen");
    const sent = vi.mocked(shareTaskAction).mock.lastCall![1];
    expect(Object.fromEntries(sent)).toMatchObject({
      intent: "confirm",
      version: "4",
      seen: "[]",
      scope: "subtree",
    });
  });

  it("says that nobody is new, and keeps the choice without an answer", async () => {
    vi.mocked(shareTaskAction).mockResolvedValueOnce({
      ...preview,
      subtasks: 0,
      newReaders: [],
    });
    show();
    await choose();
    expect(screen.getByText("Niemand kommt neu dazu.")).toBeTruthy();

    vi.mocked(shareTaskAction).mockRejectedValueOnce(new Error("off"));
    await click("Bestätigen");
    expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
    expect(
      screen.getByRole("button", { name: "Weiteres Projekt: Bad" }),
    ).toBeTruthy();
  });

  it("goes back to the view behind a sheet once the task left this project", async () => {
    vi.mocked(shareTaskAction).mockResolvedValueOnce({ status: "left" });
    render(
      <dialog open>
        <ProjectList
          target={{ workspaceId: "w", projectId: "a", taskId: "t" }}
          projects={[{ id: "a", name: "Keller", removable: true }]}
          hidden={0}
          targets={[]}
        />
      </dialog>,
    );
    await click("Aus „Keller“ entfernen");
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("popstate"));
    await vi.waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  });
});
