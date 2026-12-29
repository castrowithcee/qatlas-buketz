// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeDependencyAction } from "../dependency-actions";
import { DependencyList } from "./dependency-list";

vi.mock("../dependency-actions", () => ({
  searchTasksAction: vi.fn(async () => ({
    status: "found",
    query: "Dach",
    more: true,
    hits: [
      { id: "h1", title: "Dach", statusCategory: "open", editable: false },
    ],
  })),
  changeDependencyAction: vi.fn(async () => ({
    status: "refused",
    query: "Dach",
    message: "Kreis.",
  })),
}));

afterEach(cleanup);

const show = (canEdit: boolean) =>
  render(
    <DependencyList
      target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
      blocked
      blockedBy={[
        {
          id: "b",
          shortId: "HAU-2",
          title: "Keller",
          statusCategory: "open",
          href: "/keller",
          removable: canEdit,
        },
      ]}
      blocks={[]}
      hidden={{ blockedBy: 0, blocks: 2 }}
      canEdit={canEdit}
    />,
  );
const field = () =>
  screen.getByLabelText<HTMLInputElement>(/über den Titel suchen/);
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("DependencyList", () => {
  it("shows a reader links and the number of hidden tasks, but no input", () => {
    const { container } = show(false);
    expect(screen.getByRole("link", { name: "Keller" })).toBeTruthy();
    expect(screen.getByText("2 Aufgaben ohne Zugriff")).toBeTruthy();
    expect(
      container.querySelector(
        "form, input, button:not([data-tip='Nummer kopieren'])",
      ),
    ).toBeNull();
  });

  it("keeps the search and its hits when adding is refused or unanswered", async () => {
    show(true);
    fireEvent.change(field(), { target: { value: "Dach" } });
    await click("Suchen");
    expect(screen.queryByRole("button", { name: "Blockiert „Dach“" })).toBe(
      null,
    );
    await click("Wartet auf „Dach“");
    expect(screen.getByRole("alert").textContent).toContain("Kreis.");
    expect(field().value).toBe("Dach");

    vi.mocked(changeDependencyAction).mockRejectedValueOnce(new Error("off"));
    await click("Wartet auf „Dach“");
    expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
    expect(field().value).toBe("Dach");
    expect(screen.getByRole("list", { name: "Treffer" })).toBeTruthy();
  });
});
