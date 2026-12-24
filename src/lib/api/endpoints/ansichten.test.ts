import { describe, expect, it } from "vitest";
import {
  myTaskViewCreationSchema,
  projectViewChangeSchema,
  projectViewCreationSchema,
  projectViewListQuerySchema,
  viewCreationSchema,
} from "./ansichten";

describe.each([
  ["a calendar", { presentation: "calendar", options: {} }],
  [
    "a Gantt chart",
    { presentation: "gantt", options: { rule: "overlap", skipWeekends: true } },
  ],
])("%s", (_, shown) => {
  it("is a view of tasks, but not of the project overview", () => {
    const view = { name: "A", ...shown };
    expect(viewCreationSchema.safeParse(view).success).toBe(true);
    expect(myTaskViewCreationSchema.safeParse(view).success).toBe(true);
    expect(projectViewCreationSchema.safeParse(view).success).toBe(false);
  });
});

describe("the views of the project overview", () => {
  it("take table and board with the options of the overview", () => {
    const view = { name: "A", presentation: "board", options: {} };
    expect(projectViewCreationSchema.parse(view).options).toMatchObject({
      group: "keine",
      sort: "name",
    });
    for (const wrong of [
      { ...view, presentation: "list" },
      { ...view, options: { columns: "abschnitt" } },
      { ...view, shared: true },
    ]) {
      expect(projectViewCreationSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it("need a change besides the version", () => {
    expect(projectViewChangeSchema.safeParse({ version: 1 }).success).toBe(
      false,
    );
    expect(
      projectViewChangeSchema.safeParse({ version: 1, after: null }).success,
    ).toBe(true);
    expect(
      projectViewChangeSchema.safeParse({ version: 1, presentation: "list" })
        .success,
    ).toBe(false);
  });

  it("list the named fields only", () => {
    expect(
      projectViewListQuerySchema.safeParse({ fields: "workspaceId,options" })
        .success,
    ).toBe(true);
    expect(
      projectViewListQuerySchema.safeParse({ fields: "projectId" }).success,
    ).toBe(false);
  });
});
