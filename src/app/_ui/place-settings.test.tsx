// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { hasPlacePermission, type TeamPlaceKind } from "@/lib/permissions";
import { PlaceSettings } from "./place-settings";

vi.mock("@/lib/permissions", () => ({ hasPlacePermission: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/projekte/p/einstellungen/import/i",
}));
afterEach(cleanup);

async function tabs(kind: TeamPlaceKind, ...held: string[]) {
  vi.mocked(hasPlacePermission).mockImplementation(async (_, __, ___, right) =>
    held.includes(right),
  );
  render(
    await PlaceSettings({
      actor: { accountId: "a" },
      workspaceId: "w",
      place: { kind, id: "p" },
      children: null,
    }),
  );
  return screen.getAllByRole("link").map((link) => link.textContent);
}

it("offers a reader what can be read, and an editor what needs the right to edit", async () => {
  expect(await tabs("project")).toEqual([
    "Allgemein",
    "Personen und Gruppen",
    "Felder",
    "Anweisungen",
    "Export",
  ]);
  cleanup();
  expect(await tabs("project", "project.edit")).toEqual([
    "Allgemein",
    "Personen und Gruppen",
    "Felder",
    "Anweisungen",
    "Export",
    "Aufgaben importieren",
    "Seiten importieren",
    "Papierkorb",
  ]);
});

it("offers a manager everything the kind of place has, and marks the open one", async () => {
  const all = await tabs("project", "project.edit", "project.manage");
  expect(all).toContain("Webhooks");
  expect(all).toContain("Agents");
  expect(document.querySelector("[aria-current]")!.textContent).toBe(
    "Aufgaben importieren",
  );
  cleanup();
  expect(await tabs("teamspace", "project.edit", "project.manage")).toEqual([
    "Allgemein",
    "Personen und Gruppen",
    "Export",
    "Seiten importieren",
  ]);
});

it("offers the export of a base to whoever sees it", async () => {
  expect(await tabs("base")).toEqual([
    "Allgemein",
    "Personen und Gruppen",
    "Export",
  ]);
});
