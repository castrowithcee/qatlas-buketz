import { expect, it, vi } from "vitest";
import { globSync } from "node:fs";
import { choose, opensOver } from "./choose";
import { shapeOf } from "./shapes";
import type { Spot, Views } from "./spot";

vi.mock("next/navigation", () => ({}));

const W = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const Q = "33333333-3333-4333-8333-333333333333";
const T = "44444444-4444-4444-8444-444444444444";
const workspace = `/workspaces/${W}`;
const project = `${workspace}/projekte/${P}`;

const spot = (level: Spot["level"], rest: Partial<Spot> = {}): Spot => ({
  element: {} as HTMLElement,
  level,
  ...rest,
});
const views: Views = {
  shown: { presentation: "list" },
  first: { presentation: "list" },
  known: [undefined, T],
};
const page = spot("page");
const place = spot("place");
const bar = spot("part", { path: project, views });

function chosen(
  target: string,
  here: string,
  spots: Spot[],
  hasOwnHead = false,
) {
  const choice = choose(
    new URL(target, "https://app.test"),
    here,
    spots,
    hasOwnHead,
  );
  return choice && [choice.spot.level, choice.presentation];
}

it("replaces the whole content for another place and only what lies below the tabs in the same one", () => {
  const spots = [page, place, bar];
  expect(chosen(`${workspace}/projekte/${Q}`, project, spots)).toEqual([
    "page",
    undefined,
  ]);
  expect(chosen(`${workspace}/aufgaben`, project, spots)?.[0]).toBe("page");
  expect(chosen(`${project}/dateien`, project, spots)?.[0]).toBe("place");
  // There the head of the place is not shown, so it has to appear.
  expect(
    chosen(`${project}/dateien`, `${project}/dokumentation/${T}`, spots, true),
  ).toEqual(["page", undefined]);
});

it("keeps the page for other parameters, and the bar for another presentation", () => {
  const spots = [page, place, bar];
  expect(chosen(project, project, spots)).toBeNull();
  expect(chosen(`${project}?sortierung=titel`, project, spots)).toBeNull();
  expect(
    chosen(`${project}/dateien?mehr=2`, `${project}/dateien`, [page, place]),
  ).toBeNull();
  expect(chosen(`${project}?darstellung=kanban`, project, spots)).toEqual([
    "part",
    "board",
  ]);
  expect(
    chosen(`${project}?darstellung=liste&ansicht=${T}`, project, spots),
  ).toEqual(["part", "list"]);
  // Just saved, and the page does not know it yet.
  expect(
    chosen(`${project}?darstellung=liste&ansicht=${Q}`, project, spots),
  ).toBeNull();
});

it("knows the presentation from the address of a page that is not open", () => {
  expect(chosen(`${project}?darstellung=gantt`, workspace, [page])).toEqual([
    "page",
    "gantt",
  ]);
});

it("keeps the tabs of the settings", () => {
  const settings = `${project}/einstellungen`;
  const spots = [page, place, spot("part", { path: settings, isBelow: true })];
  expect(chosen(`${settings}/felder`, settings, spots)?.[0]).toBe("part");
  expect(chosen(settings, settings, spots)).toBeNull();
  expect(chosen(project, settings, spots)?.[0]).toBe("place");
});

it("keeps what stands beside or above pages of the same kind, and only for these", () => {
  const settings = [page, spot("part", { path: workspace, isBelow: true })];
  const members = `${workspace}/mitglieder`;
  expect(chosen(`${workspace}/gruppen/${T}`, members, settings)?.[0]).toBe(
    "part",
  );
  expect(chosen(project, members, settings)?.[0]).toBe("page");

  const wiki = `${project}/dokumentation`;
  const pages = [page, place, spot("part", { path: project, isBelow: true })];
  expect(chosen(`${wiki}/${Q}`, `${wiki}/${T}`, pages, true)?.[0]).toBe("part");
  expect(chosen(wiki, `${wiki}/${T}`, pages, true)?.[0]).toBe("page");
  // It has a line of its own in place of head and tabs.
  expect(chosen(`${wiki}/${T}`, wiki, [page, place])?.[0]).toBe("page");
});

it("has a form for every page but these", () => {
  const ids: Record<string, string> = { "[id]": W, "[bereich]": "status" };
  const without = globSync("**/page.tsx", { cwd: "src/app/(app)" })
    // What opens over a page, and what is inspected.
    .filter((file) => !/@task|einsicht/.test(file))
    .map((file) => file.replace(/\/?page\.tsx$/, ""))
    .filter(
      (route) =>
        !shapeOf(`/${route.replace(/\[\w+\]/g, (name) => ids[name] ?? T)}`),
    )
    .map((route) => route.replace("workspaces/[id]/", ""));
  expect(without.sort()).toEqual(
    [
      // These lead on, and where to only the server knows.
      "",
      "persoenlich/[personalId]/seiten/neu",
      "projekte/[projectId]/aufgaben/neu",
      "projekte/[projectId]/dokumentation/neu",
      "wissen/[teamspaceId]/seiten/neu",
      // Items that open over a view.
      "projekte/[projectId]/aufgaben/[taskId]",
      // Histories, reached from the menu of what they belong to.
      "bases/[baseId]/tabellen/[tableId]/eintraege/[entryId]/verlauf",
      "bases/[baseId]/verlauf",
      "boards/[boardId]/verlauf",
      "persoenlich/[personalId]/boards/[boardId]/verlauf",
      "persoenlich/[personalId]/seiten/[pageId]/verlauf",
      "projekte/[projectId]/aufgaben/[taskId]/verlauf",
      "projekte/[projectId]/boards/[boardId]/verlauf",
      "projekte/[projectId]/dokumentation/[pageId]/verlauf",
      "wissen/[teamspaceId]/boards/[boardId]/verlauf",
      "wissen/[teamspaceId]/seiten/[pageId]/verlauf",
      // Steps of a single task, seldom taken.
      "bases/[baseId]/apps/[appId]",
      "bases/[baseId]/dateien/aufraeumen",
      "bases/importieren",
      "bases/neu",
      "dateien/aufraeumen",
      "persoenlich/[personalId]/dateien/aufraeumen",
      "persoenlich/[personalId]/export",
      "persoenlich/[personalId]/uebergeben",
      "persoenlich/zugriffe",
      "projekte/[projectId]/dateien/aufraeumen",
      "wissen/[teamspaceId]/dateien/aufraeumen",
      "wissen/neu",
    ].sort(),
  );
});

it("shows nothing for a task, an inspected object and a page without a form", () => {
  const spots = [page, place, bar];
  for (const path of [
    `${project}/aufgaben/${T}`,
    `${workspace}/einsicht/${T}/projekte/${P}`,
    `${workspace}/projekte/no-id`,
    "/",
    "/unknown",
  ]) {
    expect(chosen(path, project, spots), path).toBeNull();
  }
  // Back from a task that lay over the view.
  expect(chosen(project, project, spots)).toBeNull();
});

it("knows over which views a task opens", () => {
  const task = `${project}/aufgaben/${T}`;
  for (const [here, isOver] of [
    [project, true],
    [`${project}/dokumentation`, true],
    [`${project}/aufgaben/${Q}`, true],
    [`${workspace}/aufgaben`, true],
    ["/suche", true],
    [`${project}/aufgaben/neu`, false],
    [`${project}/aufgaben/${Q}/verlauf`, false],
    [`${workspace}/projekte/${Q}`, false],
    [`${workspace}/projekte`, false],
  ] as const) {
    expect(opensOver(task, here), here).toBe(isOver);
  }
  expect(opensOver(`${project}/aufgaben/neu`, project)).toBe(false);
});
