import { describe, expect, it } from "vitest";
import {
  LINK_PROBLEM,
  linksOf,
  nextPart,
  nextStep,
  problem,
  refusalProblems,
  taskOf,
} from "./plan";

const refer = (originId: string, taskId: string | null = null) => ({
  originId,
  taskId,
  hidden: false,
});
const changes = [
  ["title", "T"],
  ["status", "open"],
  ["labels", ["l1"]],
  ["planned", { date: "2026-01-02" }],
  ["customFields.f1", 0],
  ["customFields.f2", ["a"]],
  ["parent", refer("p")],
  ["blockedBy", [refer("x"), refer("y", "t1")]],
].map(([field, newValue]) => ({
  field: field as string,
  oldValue: null,
  newValue,
}));

describe("the plan of an execution", () => {
  it("takes the values of a new task from its preview, links aside", () => {
    expect(taskOf(changes)).toEqual({
      title: "T",
      status: "open",
      labels: ["l1"],
      planned: { date: "2026-01-02" },
      customFields: { f1: 0, f2: ["a"] },
    });
  });

  it("names links by the source and does them before the comments", () => {
    const links = linksOf(changes);
    expect(links).toEqual({ parent: "p", added: ["x", "y"], removed: [] });
    expect(nextStep(links, true)).toBe("links");
    const none = linksOf([]);
    expect(none).toEqual({ added: [], removed: [] });
    expect(nextStep(none, true)).toBe("comments");
    expect(nextStep(none, false)).toBe("done");
  });

  it("tells what an overwritten task gets and what it loses", () => {
    const foreign = { originId: null, taskId: "t9", hidden: false };
    const links = linksOf([
      {
        field: "parent",
        oldValue: { originId: null, taskId: null, hidden: true },
        newValue: null,
      },
      {
        field: "blockedBy",
        oldValue: [refer("a", "t1"), foreign],
        newValue: [refer("a", "t1"), refer("b", "t2"), refer("c")],
      },
    ]);
    expect(links).toEqual({
      parent: null,
      added: ["b", "c"],
      removed: [foreign],
    });
    expect(nextStep(links, false)).toBe("links");
    // What only goes away is gone in the first step.
    expect(nextStep({ added: [] }, false)).toBe("done");
  });

  it("gives an overwritten task a transaction of its own", () => {
    const open = (...items: string[]) =>
      nextPart(
        items.map((item, number) => ({
          number,
          step: item.replace("!", ""),
          overwrite: item.endsWith("!"),
        })),
      );
    expect(open()).toBeNull();
    expect(open("task", "task", "task!", "task")).toEqual({
      step: "task",
      numbers: [0, 1],
    });
    expect(open("links!", "links", "links!")).toEqual({
      step: "links",
      numbers: [0],
    });
    expect(open("links", "comments")?.numbers).toEqual([0]);
    expect(open("comments!", "comments", "comments!")?.numbers).toEqual([
      0, 1, 2,
    ]);
  });

  it("tells why a task or a link was refused", () => {
    expect(
      refusalProblems({ status: "invalid", field: "status", message: "No." }),
    ).toEqual([problem("invalid_value", "status", [], "No.")]);
    const field = {
      name: "Vertraulich",
      type: "text" as const,
      options: null,
      projects: [],
      hiddenProject: false,
    };
    const incomplete = refusalProblems({
      status: "incomplete",
      missing: [
        { ...field, id: "f1" },
        { ...field, id: "f2" },
      ],
    });
    expect(incomplete.map((p) => [p.code, p.field])).toEqual([
      ["incomplete", "customFields.f1"],
      ["incomplete", "customFields.f2"],
    ]);
    expect(JSON.stringify(incomplete)).not.toContain("Vertraulich");
    expect(
      refusalProblems({ status: "version_conflict", currentVersion: 3 }),
    ).toEqual([problem("conflict")]);
    expect([
      LINK_PROBLEM.ok,
      LINK_PROBLEM.cycle,
      LINK_PROBLEM.blocker_not_found,
    ]).toEqual([null, "cycle", "trashed"]);
  });
});
