// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ListTask } from "./list-data";
import { TaskFacts } from "./task-facts";
import { shortDate } from "./values";
import type { ViewSource } from "./view-options";

vi.mock("./actions", () => ({}));

afterEach(cleanup);

const source = {
  labels: [{ id: "l", name: "Shop" }],
  people: [{ id: "u", name: "Mara Vogt" }],
} as unknown as ViewSource;
const task = {
  statusCategory: "open",
  deadline: { date: "2020-01-01" },
  priority: "urgent",
  labels: ["l"],
  assignee: "u",
  blocked: true,
  claim: {
    claimant: {
      type: "agent",
      tokenName: "Nachtlauf",
      account: { id: "u", name: "Mara Vogt" },
    },
  },
  parent: null,
  hiddenParent: true,
  subtasks: [{}, {}],
  hiddenSubtasks: 1,
  openSubtasks: 2,
} as unknown as ListTask;

const titles = (card: boolean) =>
  [
    ...render(
      <TaskFacts task={task} source={source} card={card} />,
    ).container.querySelectorAll("[data-tip]"),
  ].map((node) => node.getAttribute("data-tip"));

describe("the short form of a task", () => {
  it("gives every sign of a card its full meaning", () => {
    expect(titles(true)).toEqual([
      "Agent ‚Nachtlauf‘ für Mara Vogt arbeitet daran",
      "Deadline: 01.01.2020, überfällig",
      "Priorität: Dringend",
      "Etikett: Shop",
      "Unteraufgaben: 1 von 3 abgeschlossen",
      "Blockiert: wartet auf eine andere Aufgabe",
      "Zuständig: Mara Vogt",
    ]);
  });

  it("names no hidden parent in a row and leaves subtasks to the tree", () => {
    expect(titles(false)).toEqual([
      "Agent ‚Nachtlauf‘ für Mara Vogt arbeitet daran",
      "Blockiert: wartet auf eine andere Aufgabe",
      "Hauptaufgabe ohne Zugriff",
      "Priorität: Dringend",
      "Deadline: 01.01.2020, überfällig",
      "Etikett: Shop",
      "Zuständig: Mara Vogt",
    ]);
  });

  it("writes the year only when it is another one", () => {
    const now = new Date("2026-05-01T00:00:00Z");
    expect(shortDate({ date: "2026-01-15" }, now)).toBe("15. Jan.");
    expect(shortDate({ date: "2027-01-15" }, now)).toBe("15. Jan. 2027");
  });
});
