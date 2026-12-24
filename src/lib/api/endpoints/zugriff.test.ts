import { describe, expect, it } from "vitest";
import {
  projectCountQuerySchema,
  projectCursorSchema,
  projectGrouping,
  projectListQuerySchema,
  projectOrder,
} from "./zugriff";

const id = "0b0e7c4e-6c55-4c6a-9d0d-3a1b2c3d4e5f";

describe("the query of the project list", () => {
  it("is sorted by name and filters nothing without parameters", () => {
    expect(projectListQuerySchema.parse({})).toEqual({
      limit: 25,
      sort: "name",
      order: "asc",
    });
  });

  it("takes lists, me, none and dates", () => {
    expect(
      projectListQuerySchema.parse({
        status: `${id},none`,
        lead: "me,none",
        member: "me",
        responsibleGroupId: id,
        targetDate: "2027-03-15",
        archive: "active",
        customFields: JSON.stringify({ [id]: id }),
        sort: `customFields.${id}`,
        order: "desc",
      }),
    ).toMatchObject({
      status: [id, null],
      lead: ["me", null],
      member: ["me"],
      responsibleGroupId: [id],
      targetDate: { until: "2027-03-15" },
      customFields: { [id]: [id] },
    });
    expect(projectOrder(`customFields.${id}`)).toEqual({ fieldId: id });
    expect(projectOrder("progress")).toBe("progress");
  });

  it.each([
    { status: "Neu" },
    { member: "none" },
    { targetDate: "2027-02-30" },
    { archive: "true" },
    { sort: "createdAt" },
    { assignee: "me" },
  ])("refuses %o", (query) => {
    expect(projectListQuerySchema.safeParse(query).success).toBe(false);
  });

  it("counts by the groups of projects alone", () => {
    expect(projectCountQuerySchema.parse({ groupBy: "lead" })).toEqual({
      groupBy: "lead",
    });
    expect(projectGrouping(`customFields.${id}`)).toEqual({ fieldId: id });
    expect(projectCountQuerySchema.safeParse({ groupBy: "name" }).success).toBe(
      false,
    );
  });

  it("keeps a cursor to its order", () => {
    const cursor = { sort: "name", order: "asc", key: "a", id };
    expect(projectCursorSchema("name", "asc").safeParse(cursor).success).toBe(
      true,
    );
    expect(projectCursorSchema("name", "desc").safeParse(cursor).success).toBe(
      false,
    );
  });
});
