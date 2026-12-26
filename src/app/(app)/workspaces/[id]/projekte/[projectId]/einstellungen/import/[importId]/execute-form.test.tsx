// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExecuteForm } from "./execute-form";

vi.mock("../actions", () => ({ executeAction: vi.fn() }));
afterEach(cleanup);

const form = (ids: string[], { version = 1, canManage = true } = {}) => (
  <ExecuteForm
    workspaceId="w"
    projectId="p"
    importId="i"
    path="/x"
    version={version}
    canManage={canManage}
    different={3}
    rows={ids.map((id) => ({
      id,
      title: id,
      different: true,
      children: <span>{id}</span>,
    }))}
  />
);
const sent = () =>
  new FormData(document.querySelector("form")!).getAll("chosen");

describe("ExecuteForm", () => {
  it("keeps the choice while paging and drops it for a new preview", () => {
    const { rerender } = render(form(["a", "b"]));
    fireEvent.click(screen.getByRole("checkbox", { name: "a: Überschreiben" }));
    rerender(form(["c"]));
    fireEvent.click(screen.getByRole("checkbox", { name: "c: Überschreiben" }));
    expect(sent()).toEqual(["a", "c"]);
    expect(screen.getByRole("status").textContent).toContain("2 von 3.");
    rerender(form(["c"], { version: 2 }));
    expect(sent()).toEqual([]);
    expect(screen.getByText(/Auswahl ist aufgehoben/)).toBeTruthy();
  });

  it("chooses all without naming them", () => {
    render(form(["a"]));
    fireEvent.click(
      screen.getByRole("checkbox", { name: /^Alle abweichenden .*\(3\)$/ }),
    );
    expect(sent()).toEqual([]);
    expect(new FormData(document.querySelector("form")!).get("all")).toBe("on");
  });

  it("offers no overwriting without the permission", () => {
    render(form(["a"], { canManage: false }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/entscheidet ein/)).toBeTruthy();
  });
});
