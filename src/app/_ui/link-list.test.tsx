// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askToLink } from "./link-ask";
import { LinkList, type LinkItem } from "./link-list";

vi.mock("./link-actions", () => ({
  changeLinkAction: vi.fn(),
  searchTargetsAction: vi.fn(),
}));

afterEach(cleanup);

const item = (id: string, manual: boolean): LinkItem => ({
  kind: "page",
  id,
  title: `Seite ${id}`,
  href: `/s/${id}`,
  manual,
  named: manual ? null : { href: `/s/${id}#h` },
  status: null,
});
const list = (addKinds: "page"[]) =>
  render(
    <LinkList
      from={{ kind: "task", id: "t" }}
      title="Verknüpfte Inhalte"
      items={[item("hand", true), item("text", false)]}
      hidden={2}
      more={false}
      addKinds={addKinds}
    />,
  );

describe("LinkList", () => {
  it("removes only links by hand and leads to the place in a text", () => {
    list(["page"]);
    expect(screen.getByText("von Hand verknüpft")).toBeTruthy();
    expect(
      screen.getByText("im Text genannt").closest("a")?.getAttribute("href"),
    ).toBe("/s/text#h");
    expect(screen.getAllByRole("button", { name: /lösen/ })).toHaveLength(1);
    expect(screen.getByText("2 Verweise ohne Zugriff")).toBeTruthy();
  });

  it("offers a reader no way to change anything", () => {
    const { container } = list([]);
    expect(container.querySelector("form")).toBeNull();
  });

  it("shows the boards of a task themselves", () => {
    const board: LinkItem = {
      ...item("b", true),
      kind: "board",
      title: "Ablauf",
      board: { picture: "/api/v1/boards/b/svg?v=1-1", place: "Relaunch" },
    };
    const shown = (from: "task" | "page") => (
      <LinkList
        from={{ kind: from, id: "t" }}
        title="Verknüpfte Inhalte"
        items={[board, item("hand", true)]}
        hidden={0}
        more={false}
        addKinds={["page", "board"]}
      />
    );
    const { rerender } = render(shown("task"));
    const image = screen.getByRole("img", { name: "Vorschau von Ablauf" });
    expect(image.getAttribute("src")).toBe(board.board!.picture);
    expect(image.getAttribute("loading")).toBe("lazy");
    expect(
      screen.getByRole("link", { name: "Öffnen: Ablauf" }).getAttribute("href"),
    ).toBe("/s/b");
    expect(screen.getByText("Relaunch")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Verknüpfung mit „Ablauf“ lösen",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("Seite oder Board über den Titel suchen"),
    ).toBeTruthy();
    // A page has many links and names them only.
    rerender(shown("page"));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("link", { name: "Ablauf" })).toBeTruthy();
  });
});

describe("LinkList at the end of a page", () => {
  it("is absent without links until the menu asks for one", async () => {
    const { container } = render(
      <LinkList
        from={{ kind: "page", id: "p" }}
        title="Verknüpfungen"
        items={[]}
        hidden={0}
        more={false}
        addKinds={["page"]}
        quiet
      />,
    );
    expect(container.textContent).toBe("");
    await act(async () => askToLink());
    screen.getByRole("heading", { name: "Verknüpfungen" });
    screen.getByRole("searchbox", { hidden: true });
  });
});
