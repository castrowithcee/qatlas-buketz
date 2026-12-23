import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FieldType } from "@/lib/fields";
import { countWorkspaceTaskGroups, listWorkspaceTasksPage } from "./index";
import { TASK_SORTS, WORKSPACE_TASK_GROUPS } from "./rules";

const { client, statements, answer } = vi.hoisted(() => {
  const statements: { text: string; values: unknown[] }[] = [];
  const answer = { fieldType: "number" };
  const client = {
    query: async (text: string, values: unknown[] = []) => {
      statements.push({ text, values });
      if (text.includes("is_workspace_member"))
        return { rows: [{ allowed: true }] };
      if (text.includes("AS exact")) return { rows: [{ exact: true }] };
      if (text.includes("FROM field_definition"))
        return { rows: [{ id: values[1] && FIELD, type: answer.fieldType }] };
      if (text.includes("FROM field_option WHERE definition_id = $1"))
        return { rows: [{ id: ID }] };
      return { rows: [] };
    },
  };
  return { client, statements, answer };
});
vi.mock("@/lib/db", () => ({
  withActingAccount: (_: unknown, fn: (c: typeof client) => unknown) =>
    fn(client),
}));

const ID = "00000000-0000-4000-8000-000000000001";
const FIELD = "00000000-0000-4000-8000-000000000002";
const actor = { accountId: ID };
const FULL = {
  project: [ID],
  status: [ID],
  statusCategory: ["open" as const],
  type: [ID, null],
  label: [ID, null],
  assignee: ["me", null],
  priority: ["high" as const],
  deadline: "thisWeek" as const,
  blocked: true,
  claimed: false,
  milestone: false,
  incomplete: true,
  section: [ID, null],
  parent: [ID, null],
  due: ["soon" as const],
};

/** PostgreSQL refuses a statement with a parameter that it does not use. */
function expectAllUsed() {
  for (const { text, values } of statements) {
    const used = new Set(
      [...text.matchAll(/\$(\d+)/g)].map(([, n]) => Number(n)),
    );
    expect(
      [...used].sort((a, b) => a - b),
      text,
    ).toEqual(values.map((_, i) => i + 1));
  }
  expect(statements.length).toBeGreaterThan(0);
}

beforeEach(() => {
  statements.length = 0;
});

describe("the statements for the tasks of a workspace", () => {
  it.each([{}, FULL, { customFields: { [FIELD]: [1, null] } }])(
    "use every parameter for each order with %j",
    async (filter) => {
      answer.fieldType = "number";
      for (const sort of [...TASK_SORTS, { fieldId: FIELD }]) {
        for (const descending of [false, true]) {
          for (const after of [null, { key: null, id: ID }]) {
            const page = await listWorkspaceTasksPage(actor, ID, {
              filter,
              sort,
              descending,
              limit: 2,
              after,
              fields: ["title"],
            });
            expect(["ok", "invalid_cursor"]).toContain(page.status);
          }
        }
      }
      expectAllUsed();
    },
  );

  it("use every parameter for each group and type of field", async () => {
    for (const filter of [{}, FULL]) {
      for (const groupBy of [...WORKSPACE_TASK_GROUPS, "due" as const]) {
        const { status } = await countWorkspaceTaskGroups(actor, ID, {
          filter,
          groupBy,
        });
        expect(status).toBe("ok");
      }
    }
    for (const type of [
      "text",
      "date",
      "single_select",
      "multi_select",
      "person",
      "checkbox",
    ] satisfies FieldType[]) {
      answer.fieldType = type;
      const groupBy = { fieldId: FIELD };
      const counted = await countWorkspaceTaskGroups(actor, ID, {
        filter: {},
        groupBy,
      });
      expect(counted.status).toBe(
        ["single_select", "person", "checkbox"].includes(type)
          ? "ok"
          : "invalid",
      );
      const page = await listWorkspaceTasksPage(actor, ID, {
        filter: {},
        sort: groupBy,
        descending: false,
        limit: 2,
        after: null,
        fields: ["id"],
      });
      expect(page.status).toBe("ok");
    }
    expectAllUsed();
  });

  it("refuse a cursor whose key the database could not read", async () => {
    for (const [sort, key] of [
      ["deadline", "2030-01-01"],
      ["deadline", "9".repeat(18) + "0"],
      ["deadline", "-" + "9".repeat(18)],
      ["priority", "highest"],
      ["priority", null],
      ["updatedAt", "x"],
    ] as const) {
      const page = await listWorkspaceTasksPage(actor, ID, {
        filter: {},
        sort,
        descending: false,
        limit: 2,
        after: { key, id: ID },
        fields: ["id"],
      });
      expect(page.status, `${sort} ${key}`).toBe("invalid_cursor");
    }
  });
});
