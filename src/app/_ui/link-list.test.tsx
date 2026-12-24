// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
      title="Verknüpfte Seiten"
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
});
