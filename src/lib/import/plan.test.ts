import { describe, expect, it } from "vitest";
import {
  LINK_PROBLEM,
  linksOf,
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
    expect(links).toEqual({ parent: "p", blockedBy: ["x", "y"] });
    expect(nextStep(links, true)).toBe("links");
    const none = linksOf([{ field: "parent", oldValue: null, newValue: null }]);
    expect(none).toEqual({ parent: null, blockedBy: [] });
    expect(nextStep(none, true)).toBe("comments");
    expect(nextStep(none, false)).toBe("done");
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
    expect([
      LINK_PROBLEM.ok,
      LINK_PROBLEM.cycle,
      LINK_PROBLEM.blocker_not_found,
    ]).toEqual([null, "cycle", "trashed"]);
  });
});
