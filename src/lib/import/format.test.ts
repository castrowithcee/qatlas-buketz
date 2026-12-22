import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "@/lib/api/openapi";
import {
  IMPORT_MAX_COMMENTS,
  IMPORT_MAX_TASKS,
  importFormatSchema,
} from "./format";

const file = (...tasks: unknown[]) => ({
  formatVersion: 1,
  source: "github:acme/website",
  tasks,
});
const comment = (id: string) => ({
  id,
  author: "Mia",
  createdAt: "2026-01-02T10:00:00+02:00",
  body: "Fertig",
});
const complete = {
  id: "12",
  title: "Startseite",
  description: "Neu",
  status: "In Progress",
  type: "Bug",
  priority: "high",
  labels: ["design"],
  assignee: "mia",
  planned: { date: "2026-02-01" },
  deadline: { at: "2026-02-03T12:00:00.000Z", timeZone: "Europe/Berlin" },
  milestone: false,
  parent: "11",
  blockedBy: ["10"],
  customFields: [
    { name: "Aufwand", value: 0 },
    { name: "Kanäle", value: ["Web", "Print"] },
    { name: "Notiz", value: null },
  ],
  comments: [{ ...comment("c1"), createdAt: "2026-01-02T08:00:00.000Z" }],
};
/** Path and message of the first failure. */
function failure(input: unknown): string {
  const { success, error } = importFormatSchema.safeParse(input);
  expect(success).toBe(false);
  const { path, message } = error!.issues[0]!;
  return `${path.join(".")}: ${message}`;
}

describe("the import format", () => {
  it("carries everything a task can have and leaves out what is missing", () => {
    const input = file(complete, { id: "13", title: "Nur das Nötigste" });
    expect(importFormatSchema.parse(input)).toEqual(input);
    const empty = {
      id: "1",
      title: "Leer",
      type: null,
      assignee: null,
      planned: null,
      deadline: null,
      parent: null,
      labels: [],
      blockedBy: [],
      customFields: [],
      comments: [],
    };
    expect(importFormatSchema.parse(file(empty))).toEqual(file(empty));
  });

  it("stores names, titles and times in one form", () => {
    const parsed = importFormatSchema.parse({
      ...file({
        id: " 1 ",
        title: "  Zwei \n Zeilen ",
        status: " Offen ",
        deadline: { at: "2026-02-03T12:00:00+01:00", timeZone: "UTC" },
        comments: [comment("c1")],
      }),
      source: " csv ",
    });
    expect(parsed).toMatchObject({
      source: "csv",
      tasks: [
        {
          id: "1",
          title: "Zwei Zeilen",
          status: "Offen",
          deadline: { at: "2026-02-03T11:00:00.000Z", timeZone: "UTC" },
          comments: [{ createdAt: "2026-01-02T08:00:00.000Z" }],
        },
      ],
    });
  });

  it("names the place of what is wrong", () => {
    const place = (change: object) =>
      failure(
        file({ id: "0", title: "A" }, { id: "1", title: "B", ...change }),
      ).split(":")[0];
    for (const [change, field] of [
      [{ id: " " }, "id"],
      [{ id: "x".repeat(201) }, "id"],
      [{ title: "" }, "title"],
      [{ title: "x".repeat(501) }, "title"],
      [{ description: "a\0b" }, "description"],
      [{ status: "" }, "status"],
      [{ status: null }, "status"],
      [{ assignee: "\ud800" }, "assignee"],
      [{ priority: "P1" }, "priority"],
      [{ labels: ["a", 1] }, "labels.1"],
      [{ labels: Array(101).fill("a") }, "labels"],
      [{ planned: { date: "2026-02-30" } }, "planned"],
      [
        { deadline: { at: "2026-02-03T12:00:00", timeZone: "UTC" } },
        "deadline",
      ],
      [{ customFields: [{ name: "F", value: {} }] }, "customFields.0.value"],
      [{ customFields: [{ name: "F" }] }, "customFields.0.value"],
      [
        { comments: [{ ...comment("c"), createdAt: "gestern" }] },
        "comments.0.createdAt",
      ],
      [{ comments: [{ ...comment("c"), body: " " }] }, "comments.0.body"],
    ] as const) {
      expect(place(change), field).toBe(`tasks.1.${field}`);
    }
    expect(failure(file({ id: "1", title: "A", deadlin: null }))).toContain(
      "deadlin",
    );
    expect(failure({ ...file(), source: "" })).toMatch(/^source: /);
  });

  it("refuses ids and fields that are there twice, without repeating them", () => {
    const task = (id: string, more: object = {}) => ({
      id,
      title: id,
      ...more,
    });
    expect(failure(file(task("geheim"), task(" geheim")))).toBe(
      "tasks.1.id: It is there twice.",
    );
    // One id for a task and for a comment is fine.
    expect(
      importFormatSchema.safeParse(
        file(task("1", { comments: [comment("1")] })),
      ).success,
    ).toBe(true);
    expect(
      failure(
        file(
          task("1", { comments: [comment("c")] }),
          task("2", { comments: [comment("c")] }),
        ),
      ),
    ).toBe("tasks.1.comments.0.id: It is there twice.");
    const field = { name: "F", value: 1 };
    expect(failure(file(task("1", { customFields: [field, field] })))).toBe(
      "tasks.0.customFields.1.name: It is there twice.",
    );
  });

  it("limits the numbers of tasks and comments and says what to do", () => {
    const tasks = (count: number, more: (i: number) => object = () => ({})) =>
      Array.from({ length: count }, (_, i) => ({
        id: String(i),
        title: "T",
        ...more(i),
      }));
    expect(
      importFormatSchema.safeParse(file(...tasks(IMPORT_MAX_TASKS))).success,
    ).toBe(true);
    expect(failure(file(...tasks(IMPORT_MAX_TASKS + 1)))).toBe(
      `tasks: At most ${IMPORT_MAX_TASKS} tasks. Split them into several imports.`,
    );
    const half = IMPORT_MAX_COMMENTS / 2;
    const comments = (count: number, prefix: number) =>
      Array.from({ length: count }, (_, i) => comment(`${prefix}-${i}`));
    expect(
      failure(file(...tasks(2, (i) => ({ comments: comments(half + i, i) })))),
    ).toBe(
      `tasks: At most ${IMPORT_MAX_COMMENTS} comments. Split the tasks into several imports.`,
    );
  });

  it("is described in OpenAPI with all of its properties", () => {
    const { paths } = buildOpenApiDocument() as unknown as {
      paths: Record<
        string,
        {
          post: {
            requestBody: {
              content: { "application/json": { schema: object } };
            };
          };
        }
      >;
    };
    const { schema } =
      paths["/api/v1/projects/{projectId}/imports"]!.post.requestBody.content[
        "application/json"
      ];
    expect(schema).toMatchObject({
      required: ["formatVersion", "source", "tasks"],
      properties: {
        formatVersion: { const: 1 },
        tasks: {
          maxItems: IMPORT_MAX_TASKS,
          items: {
            required: ["id", "title"],
            properties: Object.fromEntries(
              Object.keys(complete).map((name) => [name, {}]),
            ),
          },
        },
      },
    });
  });
});
