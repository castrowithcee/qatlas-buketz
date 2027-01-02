import { describe, expect, it } from "vitest";
import { z } from "zod";
import { endpoints } from "./endpoints";
import { buildOpenApiDocument } from "./openapi";
import {
  innerSchemas,
  isMarked,
  linkedId,
  namesTasks,
  replaceIn,
  taskId,
  taskList,
  withLinkConditions,
  withLinkedTasks,
} from "./task-ids";

const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const FIELD = "1b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";

type Found = { name: string; marked: boolean };

/** Every id that a schema takes and every marked place in it, by the name of its field. */
function idsIn(schema: z.ZodType, name: string, above: z.ZodType[] = []) {
  if (isMarked(schema)) return [{ name, marked: true }];
  if (schema instanceof z.ZodUUID) return [{ name, marked: false }];
  if (above.includes(schema)) return [];
  return [...innerSchemas(schema)].flatMap(([key, inner]): Found[] =>
    idsIn(inner, key ?? name, [...above, schema]),
  );
}

const taken = endpoints.flatMap(({ method, path, params, query, body }) =>
  [params, query, body === "binary" ? undefined : body].flatMap((schema) =>
    schema
      ? idsIn(schema, "").map((found) => ({
          ...found,
          endpoint: `${method} ${path}`,
        }))
      : [],
  ),
);

/** Names of fields that never hold the id of a task. */
const OTHERS =
  "accountId accounts addToProject agent agentId appId assignee attachmentId automationId baseId bases blockId boardId channel channelId commentId defaultType deviceId editable entryId fieldId file fileId files folder folderId folders formId from grantId group groupId groups imageField importId label labels lead leadId lineId linkFieldId managerIds member messageId node notificationId operation operationId optionId own page pageId pageType partId personalAreaId personalId person place placeId previewId project projectFieldId projectId projects replaceWith responsibleGroupId responsibleId roleId ruleId runId section sectionId status statusId summaries synonymId table tableId tableIds target teamspaceId templateId to token type undoId upTo useId viewId visibleTo webhookId widths workflowId workspace workspaceId account customFields field fields ids pages value parentId subtitleFieldId listId statusListId typeListId statusMapping typeMapping copyOf".split(
    " ",
  );
/** Those of other names that mean something else than a task, by the endpoint. */
const NO_TASK = [
  /^calendarId .*\/me\/calendars\//,
  /^after (?!.*\/tasks\/)/,
  // A task is never named by it: entries of bases, files, groups, pages, places.
  /^id .*\/(entries|files|pages|bases|teamspaces|base-handovers|project-handovers|handovers)\b/,
  // That of the new project, message or reply itself.
  /^id .*\/(projects|messages|replies)$/,
  // The pages above.
  /^parent .*\/pages$/,
  // Tasks are not linked with tasks by hand.
  /^linkedId .*\/tasks\//,
  // Forms and apps only ask for links to entries.
  /^values .*\/(base-forms|apps)\//,
];

describe("every endpoint", () => {
  // A field that is new here holds the id of a task, then it is made with the functions of task-ids.ts, or it does
  // not, then its name goes into the list above.
  it("that takes the id of a task takes a short id", () => {
    const unknown = taken
      .filter(({ marked }) => !marked)
      .filter(({ name }) => !OTHERS.includes(name))
      .map(({ name, endpoint }) => `${name} ${endpoint}`)
      .filter((one) => !NO_TASK.some((pattern) => pattern.test(one)));
    expect([...new Set(unknown)]).toEqual([]);
  });

  it("with a task in its path does", () => {
    const inPath = endpoints.filter(({ path }) =>
      /\{(taskId|blockerId)\}/.test(path),
    );
    expect(inPath.length).toBeGreaterThan(30);
    for (const { path, params } of inPath) {
      for (const [name, schema] of Object.entries(params!.shape)) {
        if (name !== "taskId" && name !== "blockerId") continue;
        expect(isMarked(schema as z.ZodType), `${path} ${name}`).toBe(true);
      }
    }
  });
});

describe("the description of the API", () => {
  it("does not demand a UUID where a short id is taken", () => {
    const { paths } = buildOpenApiDocument() as {
      paths: Record<
        string,
        Record<string, { parameters: { name: string; schema: object }[] }>
      >;
    };
    const { parameters } = paths["/api/v1/tasks/{taskId}"]!.get!;
    expect(parameters.find(({ name }) => name === "taskId")).toMatchObject({
      description: expect.stringContaining("WEB-12"),
      schema: { type: "string" },
    });
    expect(
      parameters.find(({ name }) => name === "taskId")!.schema,
    ).not.toHaveProperty("format");
  });
});

/** The value with every text at a marked place in angle brackets, with its path. */
const marked = (schema: z.ZodType, value: unknown) =>
  replaceIn(
    schema,
    value,
    (path) => (text, means) =>
      `<${[...path, ...(means?.fieldId ? [means.fieldId] : [])].join(".")} ${text}>`,
  );

describe("replaceIn", () => {
  it("finds ids inside of lists, unions and optional parts", () => {
    const schema = z
      .strictObject({
        parent: taskId().nullable().optional(),
        items: z.array(
          z.union([
            z.strictObject({ id: taskId() }),
            z.strictObject({ other: z.uuid() }),
          ]),
        ),
        section: z.uuid().optional(),
      })
      .refine(() => true);
    expect(namesTasks(schema)).toBe(true);
    expect(
      marked(schema, {
        parent: "WEB-1",
        items: [{ id: "2" }, { other: "x" }],
        section: "WEB-3",
        unknown: "WEB-4",
      }),
    ).toEqual({
      parent: "<parent WEB-1>",
      items: [{ id: "<items.0.id 2>" }, { other: "x" }],
      section: "WEB-3",
      unknown: "WEB-4",
    });
    expect(marked(schema, { parent: null })).toEqual({ parent: null });
    // What does not fit is for the handler to refuse.
    for (const other of ["WEB-1", 5, ["WEB-1"], undefined]) {
      expect(marked(schema, other)).toEqual(other);
    }
    expect(marked(schema, { parent: 7, items: "WEB-1" })).toEqual({
      parent: 7,
      items: "WEB-1",
    });
  });

  it("knows a linked task by the kind beside it", () => {
    const schema = z.object({ kind: z.string(), linkedId: linkedId() });
    expect(marked(schema, { kind: "task", linkedId: "WEB-1" })).toEqual({
      kind: "task",
      linkedId: "<linkedId WEB-1>",
    });
    const page = { kind: "page", linkedId: "WEB-1" };
    expect(marked(schema, page)).toEqual(page);
  });

  it("leaves none in a list of the query as it is", () => {
    const schema = z.object({ parent: taskList("Below.") });
    expect(marked(schema, { parent: `WEB-1,none,${ID}` })).toEqual({
      parent: `<parent WEB-1>,none,<parent ${ID}>`,
    });
    expect(schema.parse({ parent: `none,${ID}` })).toEqual({
      parent: [null, ID],
    });
  });

  it("names the field of a base with the values that can be links", () => {
    const values = withLinkedTasks(z.record(z.uuid(), z.unknown()));
    expect(
      marked(values, { [FIELD]: ["WEB-1", 5], text: "WEB-2", empty: null }),
    ).toEqual({
      [FIELD]: [`<${FIELD} WEB-1>`, 5],
      text: "WEB-2",
      empty: null,
    });

    const filter = withLinkConditions(z.string());
    const read = (value: object) =>
      JSON.parse(marked(filter, JSON.stringify(value)) as string);
    expect(read({ a: "WEB-1", b: { ne: ["WEB-2", null] } })).toEqual({
      a: "<a WEB-1>",
      b: { ne: ["<b WEB-2>", null] },
    });
    const condition = { fieldId: "a", comparison: "eq", values: ["WEB-1"] };
    const wanted = { ...condition, values: ["<a WEB-1>"] };
    expect(
      read({
        match: "any",
        conditions: [condition, { match: "all", conditions: [condition] }],
      }),
    ).toEqual({
      match: "any",
      conditions: [wanted, { match: "all", conditions: [wanted] }],
    });
    expect(marked(filter, "{no json")).toBe("{no json");
  });
});
