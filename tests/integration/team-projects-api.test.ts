import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiToken } from "@/lib/tokens";
import {
  as,
  call,
  ids,
  ok,
  openSessions,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
} from "./persoenlicher-bereich-daten";

// Projects of the team made over the API with a token. Those with a responsible group need a session
// and are in zugriff-gruppen-api.test.ts, those in a personal area in eigene-projekte.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return {
    checkInstanceAdmin: passes,
    checkWorkspacePermission: passes,
    getSessionFor: (headers: Headers) => ({
      user: { id: headers.get("x-account") },
      session: { id: headers.get("x-account") },
    }),
  };
});

const PROJECTS = `/workspaces/${ws.own}/projects`;
const named = (name: string) =>
  sql(`SELECT count(*) FROM app.project WHERE name = '${name}'
    AND workspace_id IN ('${ws.own}', '${ws.other}')`);

async function token(
  choice: Partial<Parameters<typeof createApiToken>[1]> = {},
) {
  const result = await createApiToken(as("member"), {
    name: "Agent",
    readOnly: false,
    workspaceIds: [],
    projectIds: [],
    teamspaceIds: [],
    baseIds: [],
    allWorkspaces: !Object.keys(choice).some((key) => key.endsWith("Ids")),
    ...choice,
  });
  if (result.status !== "created") throw new Error(result.status);
  return { token: result.token };
}

beforeAll(() => {
  setUp();
  openSessions();
});
afterAll(tearDown);

describe("a project of the team over the API", () => {
  it("is made with a token for the workspace, takes tasks and is managed by the account", async () => {
    const agent = await token({ workspaceIds: [ws.own] });
    const made = await ok(
      call(agent, "POST", PROJECTS, { name: "  Relaunch " }),
      201,
    );
    expect(made).toMatchObject({
      name: "Relaunch",
      personalAreaId: null,
      responsibleGroup: null,
      role: "Verwalter",
      version: 1,
      progress: { done: 0, total: 0 },
    });
    expect(await ok(call(agent, "GET", `/projects/${made.id}`))).toEqual(made);
    expect(
      sql(`SELECT user_id FROM app.place_member WHERE place_id = '${made.id}'`),
    ).toBe(ids.member);
    const task = await ok(
      call(agent, "POST", `/projects/${made.id}/tasks`, { title: "Start" }),
      201,
    );
    expect(
      (
        await ok<{ data: Doc[] }>(
          call(agent, "GET", `/projects/${made.id}/tasks?fields=id`),
        ).then(({ data }) => data)
      ).map(({ id }) => id),
    ).toEqual([task.id]);
  });

  it("is made with a token without a restriction, and once with one key", async () => {
    const agent = await token();
    const key = { "Idempotency-Key": randomUUID() };
    const make = () =>
      ok(call(agent, "POST", PROJECTS, { name: "Einmal" }, key), 201);
    const first = await make();
    expect((await make()).id).toBe(first.id);
    expect(named("Einmal")).toBe("1");
  });

  it("is refused to single places, a reading token, a guest and another workspace", async () => {
    const body = { name: "Nicht" };
    for (const [who, path, expected] of [
      [await token({ projectIds: [team.project] }), PROJECTS, 403],
      [await token({ teamspaceIds: [team.teamspace] }), PROJECTS, 403],
      [await token({ readOnly: true }), PROJECTS, 403],
      ["guest", PROJECTS, 403],
      ["outsider", PROJECTS, 404],
      ["instance", PROJECTS, 404],
      ["member", `/workspaces/${ws.other}/projects`, 404],
      ["member", `/workspaces/${randomUUID()}/projects`, 404],
    ] as const) {
      expect(
        await status(call(who, "POST", path, body)),
        `${typeof who === "string" ? who : "token"} ${path}`,
      ).toBe(expected);
    }
    expect(await status(call("member", "POST", PROJECTS, { name: " " }))).toBe(
      400,
    );
    expect(named("Nicht")).toBe("0");
  });
});
