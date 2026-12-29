import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ShortIdMatch, ShortIdScope } from "@/lib/tasks";
import type { Endpoint } from "./contract";
import type { ApiContext } from "./route";
import { taskId, taskList, withLinkedTasks } from "./task-ids";

const UUID = /^[0-9a-f-]{36}$/;
const [WEB_1, WEB_2, SHOP_1, PROJECT, LINK, TEXT] = [1, 2, 3, 4, 5, 6].map(
  (n) => `${n}b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10`,
) as [string, string, string, string, string, string];

/** What each query asked for. */
let asked: { texts: string[]; scope: ShortIdScope }[] = [];
const query = vi.fn(async (sql: string, [ids]: [string[]]) =>
  sql.includes("base_link")
    ? { rows: ids.includes(LINK) ? [{ id: LINK }] : [] }
    : { rows: [{ workspaceId: "w" }] },
);
vi.mock("@/lib/db", () => ({
  withActingAccount: (_: unknown, fn: (client: object) => unknown) =>
    fn({ query }),
}));
const match = (id: string, shortId: string): ShortIdMatch => ({
  taskId: id,
  title: `Titel ${shortId}`,
  shortId,
  project: { id: PROJECT, name: "Projekt" },
  workspace: { id: "w", name: "Werk" },
});
vi.mock("@/lib/tasks", async () => ({
  ...(await vi.importActual<object>("@/lib/tasks/short-id")),
  withTrash: (_: unknown, fn: () => unknown) => fn(),
  selectByShortId: async (_: unknown, texts: string[], scope: ShortIdScope) => {
    asked.push({ texts, scope });
    const all = new Map([
      ["WEB-1", [match(WEB_1, "WEB-1")]],
      ["web-2", [match(WEB_2, "WEB-2")]],
      ["X-1", [match(WEB_1, "WEB-1"), match(SHOP_1, "SHOP-1")]],
    ]);
    return new Map([...all].filter(([text]) => texts.includes(text)));
  },
}));
const { withTaskIds } = await import("./resolve-task-ids");

const endpoint = (path: string, more: Partial<Endpoint> = {}): Endpoint => ({
  method: "PUT",
  path,
  summary: "",
  description: "",
  params: z.object({ taskId: taskId() }),
  responses: {},
  ...more,
});
const context = (
  params: ApiContext["params"],
  url = "http://app.test/x",
  init: RequestInit = {},
) =>
  ({
    request: new Request(url, init),
    auth: { actor: { accountId: "a" } },
    params,
  }) as ApiContext;

beforeEach(() => {
  asked = [];
  query.mockClear();
});

describe("withTaskIds", () => {
  it("leaves a call with ids as it is and asks nothing", async () => {
    const body = { parent: WEB_2 };
    const called = context({ taskId: WEB_1 }, `http://app.test/x?parent=none`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    const next = await withTaskIds(
      called,
      endpoint("/api/v1/tasks/{taskId}/parent", {
        query: z.object({ parent: taskList("") }),
        body: z.object({ parent: taskId().nullable() }),
      }),
    );
    expect(next).toEqual(called);
    expect(next.request).toBe(called.request);
    expect(await next.request.json()).toEqual(body);
    expect(asked).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it("puts in the ids, the second one in the workspace of the first", async () => {
    const next = await withTaskIds(
      context({ taskId: "WEB-1", blockerId: "web-2" }),
      endpoint("/api/v1/tasks/{taskId}/blocked-by/{blockerId}", {
        params: z.object({ taskId: taskId(), blockerId: taskId() }),
      }),
    );
    expect(next.params).toEqual({ taskId: WEB_1, blockerId: WEB_2 });
    expect(asked).toEqual([
      { texts: ["WEB-1"], scope: { deleted: false } },
      { texts: ["web-2"], scope: { deleted: false, workspaceId: "w" } },
    ]);
  });

  it("changes nothing but the ids in the query and the body", async () => {
    const list = await withTaskIds(
      context(
        { projectId: PROJECT },
        "http://app.test/x?parent=WEB-1,none&sort=title",
      ),
      endpoint("/api/v1/projects/{projectId}/tasks", {
        params: z.object({ projectId: z.uuid() }),
        query: z.object({ parent: taskList(""), sort: z.string() }),
      }),
    );
    const { searchParams } = new URL(list.request.url);
    expect(Object.fromEntries(searchParams)).toEqual({
      parent: `${WEB_1},none`,
      sort: "title",
    });
    expect(asked[0]!.scope).toMatchObject({
      workspaceId: "w",
      projectId: PROJECT,
    });

    const change = await withTaskIds(
      context({ taskId: WEB_1 }, "http://app.test/x", {
        method: "PUT",
        headers: { "If-Match": "3" },
        body: JSON.stringify({ parent: "web-2", more: "WEB-1" }),
      }),
      endpoint("/api/v1/tasks/{taskId}/parent", {
        body: z.object({ parent: taskId().nullable() }),
      }),
    );
    expect(await change.request.json()).toEqual({
      parent: WEB_2,
      more: "WEB-1",
    });
    expect(change.request.headers.get("if-match")).toBe("3");
    // Below /tasks/{taskId} a number alone means nothing.
    expect(asked[1]!.scope).not.toHaveProperty("projectId");
  });

  it("makes an unknown id of what leads to no task", async () => {
    for (const text of ["WEB-99", "WEB-1x", "Quatsch"]) {
      const { params } = await withTaskIds(
        context({ taskId: text }),
        endpoint("/api/v1/tasks/{taskId}"),
      );
      expect(params.taskId).toMatch(UUID);
      expect(params.taskId).not.toBe(WEB_1);
    }
  });

  it("names the tasks that a short id fits", async () => {
    await expect(
      withTaskIds(
        context({ taskId: "X-1" }),
        endpoint("/api/v1/tasks/{taskId}"),
      ),
    ).rejects.toMatchObject({
      init: {
        status: 400,
        code: "ambiguous_short_id",
        field: "taskId",
        matches: [
          { id: WEB_1, shortId: "WEB-1", title: "Titel WEB-1" },
          { id: SHOP_1, shortId: "SHOP-1", workspace: { name: "Werk" } },
        ],
      },
    });
  });

  it("only looks at the links to tasks in an entry of a base", async () => {
    const send = async (values: object) =>
      (
        await withTaskIds(
          context({ baseId: PROJECT }, "http://app.test/x", {
            method: "PUT",
            body: JSON.stringify({ values }),
          }),
          endpoint("/api/v1/bases/{baseId}/entries", {
            params: z.object({ baseId: z.uuid() }),
            body: z.object({
              values: withLinkedTasks(z.record(z.uuid(), z.unknown())),
            }),
          }),
        )
      ).request.json();
    expect(await send({ [LINK]: ["WEB-1"], [TEXT]: ["WEB-1"] })).toEqual({
      values: { [LINK]: [WEB_1], [TEXT]: ["WEB-1"] },
    });
    query.mockClear();
    await send({ [TEXT]: ["some text"], [LINK]: [WEB_1] });
    expect(query).not.toHaveBeenCalled();
  });
});
