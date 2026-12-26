// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PlaceExport } from "./place-export";

afterEach(cleanup);

it("offers a base as a single archive and tells what is not in it", () => {
  render(<PlaceExport place={{ kind: "base", id: "b" }} />);
  const [link, ...others] = screen.getAllByRole("link");
  expect(others).toEqual([]);
  expect(link!.getAttribute("href")).toBe("/api/v1/bases/b/export/archive");
  expect(
    screen.getByText(/Papierkorb, Verlauf und Zugriffe der Base/),
  ).toBeTruthy();
});

it("tells before the download that a large base cannot be imported again", () => {
  render(<PlaceExport place={{ kind: "base", id: "b" }} isTooLarge />);
  expect(screen.getByRole("status").textContent).toContain(
    "nicht wieder importieren",
  );
});

it("offers the pages of a teamspace as Markdown and as an archive", () => {
  render(<PlaceExport place={{ kind: "teamspace", id: "t" }} />);
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual([
    "/api/v1/teamspaces/t/export/pages",
    "/api/v1/teamspaces/t/export/archive",
  ]);
});
