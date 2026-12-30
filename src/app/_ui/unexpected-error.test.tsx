// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AppError from "@/app/(app)/error";
import PageError from "@/app/error";
import GlobalError from "@/app/global-error";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font" }) }));

afterEach(cleanup);

describe.each([
  ["inside the app frame", AppError],
  ["outside of it", PageError],
])("the error page %s", (_, ErrorPage) => {
  it("offers another try and the start page, and shows only the number of the error", () => {
    const retry = vi.fn();
    const error = Object.assign(new Error("Geheimer Titel"), {
      digest: "4711",
    });
    const { container } = render(<ErrorPage error={error} retry={retry} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Etwas ist schiefgelaufen",
    );
    expect(screen.getByRole("alert").textContent).toContain("Kennung: 4711");
    expect(container.innerHTML).not.toContain("Geheimer Titel");
    expect(container.innerHTML).not.toContain("unexpected-error.test");
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", { name: "Zur Startseite" }).getAttribute("href"),
    ).toBe("/");
  });

  it("copes with whatever was thrown", () => {
    render(<ErrorPage error="Geheim" retry={() => {}} />);
    expect(screen.getByRole("alert").textContent).not.toMatch(/Geheim|Kennung/);
  });
});

it("stands in for the root layout with the chosen theme", () => {
  document.cookie = "qatlas-one-theme=dark; Path=/";
  render(<GlobalError error={new Error("Geheim")} />, { container: document });
  expect(document.documentElement.lang).toBe("de");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(screen.getByRole("button", { name: "Erneut versuchen" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("Geheim");
});
