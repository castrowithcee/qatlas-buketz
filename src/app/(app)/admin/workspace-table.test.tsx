// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WorkspaceTable } from "./workspace-table";

const router = { push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

describe("the workspaces of the instance", () => {
  it("leads to the accounts of a workspace, but not of a deleted one", () => {
    const row = { owners: "Mira", members: 1, size: "1 KB" };
    render(
      <WorkspaceTable
        workspaces={[
          { ...row, id: "a", name: "Werk & Co", deletedUntil: null },
          { ...row, id: "b", name: "Weg", deletedUntil: "01.01.2027" },
        ]}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Aktionen für Weg" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Aktionen für Werk & Co" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Konten zeigen" }));
    expect(router.push).toHaveBeenCalledWith("/admin/konten?suche=Werk+%26+Co");
    fireEvent.click(
      screen.getByRole("button", { name: "Aktionen für Werk & Co" }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Speichergrenze ändern" }),
    );
    expect(router.push).toHaveBeenLastCalledWith("/admin/speicher#workspace-a");
  });
});
