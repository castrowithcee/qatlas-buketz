import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openPersonal } from "@/lib/personal";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setRole,
  setUp,
  status,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";

// The API of workflows: every kind of place, drafts and versions, who may do what, and the trash.
vi.mock("@/lib/db", async () => import("./psql-db"));

const hidden = randomUUID();
const elsewhere = randomUUID();
const table = randomUUID();
const automating = createApiTokenValue();
const reading = createApiTokenValue();
const other = createApiTokenValue();
const auto = { token: automating.token };
const readOnly = { token: reading.token };
let area = "";

const paths = () => [
  { kind: "project", path: `/projects/${team.project}` },
  { kind: "base", path: `/bases/${team.base}` },
  { kind: "teamspace", path: `/teamspaces/${team.teamspace}` },
  { kind: "personal", path: `/personal-areas/${area}` },
];
const project = `/projects/${team.project}`;

type Finding = { code: string; stepId: string | null; message: string };
type Workflow = {
  id: string;
  name: string;
  version: number;
  place: { kind: string; id: string };
  active: boolean;
  hasDraft: boolean;
  trigger: string | null;
  published: { number: number } | null;
  findings: Finding[];
  document: {
    steps: {
      id: string;
      type: string;
      settings: Record<string, unknown>;
      position?: { x: number; y: number };
    }[];
    connections: unknown[];
  };
};
type Page<T = Workflow> = { data: T[]; nextCursor: string | null };
type Failure = {
  error: {
    code: string;
    message: string;
    field?: string;
    workflowFindings?: Finding[];
    currentVersion?: number;
  };
};

/** A trigger, a condition and three steps, without a single position. */
const three = (projectId: string = team.project) => ({
  version: 1,
  steps: [
    { id: "start", type: "task.created" },
    {
      id: "high",
      type: "flow.if",
      settings: {
        match: "all",
        conditions: [
          { data: "start.task.priority", comparison: "eq", values: ["high"] },
        ],
      },
    },
    {
      id: "follow",
      type: "task.create",
      settings: { projectId, title: "{{start.task.title}} prüfen" },
    },
    {
      id: "tell",
      type: "notification.send",
      settings: { to: { data: "start.task.assignee" }, about: "follow.task" },
    },
  ],
  connections: [
    { from: "start", to: "high" },
    { from: "high", outlet: "met", to: "follow" },
    { from: "follow", to: "tell" },
  ],
});
/** What can be published: a rule. */
const rule = (title = "Folge", projectId: string = team.project) => ({
  version: 1,
  steps: [
    { id: "start", type: "task.created" },
    { id: "follow", type: "task.create", settings: { projectId, title } },
  ],
  connections: [{ from: "start", to: "follow" }],
});

const create = (body: object, path = project, who: Name | typeof auto = auto) =>
  ok<Workflow>(call(who, "POST", `${path}/workflows`, body), 201);
const read = (id: string, query = "", who: Name | typeof auto = auto) =>
  ok<Workflow>(call(who, "GET", `/workflows/${id}${query}`));
const remove = (id: string, version: number) =>
  call(auto, "DELETE", `/workflows/${id}`, undefined, {
    "If-Match": String(version),
  });
const failure = async (response: Promise<Response>, expected: number) => {
  const answer = await response;
  const body = (await answer.json()) as Failure;
  expect(answer.status, JSON.stringify(body)).toBe(expected);
  return body.error;
};

beforeAll(async () => {
  setUp();
  for (const place of [team.project, team.base, team.teamspace]) {
    setRole("member", "project_manager", place);
  }
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${hidden}', '${ws.own}', 'Verborgen'), ('${elsewhere}', '${ws.other}', 'Anderswo');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${hidden}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_manager")}),
  ('${hidden}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws.own}', '${team.base}', 'Weine', 1);
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate, read_only) VALUES
  ('${ids.member}', 'Automat', '${automating.hash}', '${automating.displayPrefix}', true, false),
  ('${ids.colleague}', 'Andere', '${other.hash}', '${other.displayPrefix}', true, false),
  ('${ids.member}', 'Leser', '${reading.hash}', '${reading.displayPrefix}', false, true);`);
  const opened = await openPersonal(actor("member"), ws.own);
  if (opened.status !== "open") throw new Error(opened.status);
  area = opened.personal.id;
});
afterAll(() => {
  admin(
    `DELETE FROM app.automation WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  tearDown();
});

describe("a workflow over the API", () => {
  it("is added in every kind of place in one call, and listed there without steps", async () => {
    for (const { kind, path } of paths()) {
      const made = await create(
        { name: `In ${kind}`, document: three() },
        path,
      );
      expect(made).toMatchObject({
        ...{ name: `In ${kind}`, active: false, published: null },
        ...{ hasDraft: true, trigger: "task.created" },
        place: { kind },
      });
      expect(made).not.toHaveProperty("document");
      // Only a project has tasks that could set it off.
      expect(made.findings.length === 0).toBe(false);
      const listed = await ok<Page>(call(auto, "GET", `${path}/workflows`));
      expect(listed.data.map(({ id }) => id)).toContain(made.id);
      expect(listed.data[0]).not.toHaveProperty("document");
    }
  });

  it("is read without positions unless they are asked for, and keeps them when changed without", async () => {
    const made = await create({ document: three() });
    const sparse = await read(made.id);
    expect(sparse.document.steps.map((step) => step.position)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const placed = await read(made.id, "?positions=true");
    expect(placed.document.steps.every((step) => step.position)).toBe(true);
    const moved = {
      ...three(),
      steps: placed.document.steps.map((step, at) => ({
        ...step,
        position: { x: at * 500, y: 7 },
      })),
    };
    const changed = await ok<Workflow>(
      call(auto, "PATCH", `/workflows/${made.id}`, {
        version: made.version,
        document: moved,
      }),
    );
    await ok(
      call(auto, "PATCH", `/workflows/${made.id}`, {
        version: changed.version,
        document: three(),
      }),
    );
    const after = await read(made.id, "?positions=true");
    expect(after.document.steps.map((step) => step.position)).toEqual(
      moved.steps.map((step) => step.position),
    );
  });

  it("refuses what is no workflow and names step and path", async () => {
    const [start, follow] = rule().steps;
    for (const [document, path] of [
      [{ ...rule(), version: 2 }, "document.version"],
      [
        { ...rule(), steps: [start, { ...follow, id: "a.b" }] },
        "document.steps.1.id",
      ],
      [
        { ...rule(), steps: [start, { ...follow, type: "none" }] },
        "document.steps.1.type",
      ],
      [
        {
          ...rule(),
          steps: [start, { ...follow, position: { x: 0.5, y: 0 } }],
        },
        "document.steps.1.position.x",
      ],
      [
        { ...rule(), steps: [start, { ...follow, id: "start" }] },
        "document.steps.1.id",
      ],
      [
        { ...rule(), connections: [{ from: "start", to: "nobody" }] },
        "document.connections.0.to",
      ],
      [{ ...rule(), extra: true }, "document"],
    ] as const) {
      const error = await failure(
        call(auto, "POST", `${project}/workflows`, { document }),
        400,
      );
      expect(error.field, error.message).toContain(path);
      expect(error.message).toContain(path);
    }
    expect(
      (
        await failure(
          call(auto, "POST", `${project}/workflows`, {
            document: {
              ...rule(),
              steps: [start, { ...follow, type: "none" }],
            },
          }),
          400,
        )
      ).message,
    ).toContain("Step 'follow'");
  });

  it("tells what is missing and publishes none of it, creating nothing", async () => {
    const lacking = rule();
    lacking.steps[1]!.settings = { projectId: team.project } as never;
    const draft = await create({ document: lacking });
    expect(draft.findings).toMatchObject([
      { code: "missing_setting", stepId: "follow" },
    ]);
    const error = await failure(
      call(auto, "POST", `/workflows/${draft.id}/publish`, {
        version: draft.version,
      }),
      422,
    );
    expect(error.code).toBe("workflow_incomplete");
    expect(error.workflowFindings).toMatchObject([
      { code: "missing_setting", stepId: "follow" },
    ]);
    expect(error.message).toContain("Step 'follow'");

    const count = async () =>
      (await ok<Page>(call(auto, "GET", `${project}/workflows?limit=100`))).data
        .length;
    const before = await count();
    await failure(
      call(auto, "POST", `${project}/workflows`, {
        document: three(),
        publish: true,
      }),
      422,
    );
    expect(await count()).toBe(before);
  });

  it("keeps both versions of what was published", async () => {
    const first = await create({ document: rule("Eins"), publish: true });
    expect(first).toMatchObject({
      ...{ active: true, hasDraft: false },
      published: { number: 1 },
    });
    const changed = await ok<Workflow>(
      call(auto, "PATCH", `/workflows/${first.id}`, {
        version: first.version,
        name: "Zwei",
        document: rule("Zwei"),
      }),
    );
    expect(changed.hasDraft).toBe(true);
    const second = await ok<Workflow>(
      call(auto, "POST", `/workflows/${first.id}/publish`, {
        version: changed.version,
      }),
    );
    expect(second.published!.number).toBe(2);
    const versions = await ok<Page<{ number: number }>>(
      call(auto, "GET", `/workflows/${first.id}/versions?limit=1`),
    );
    expect(versions.data).toMatchObject([{ number: 2 }]);
    const older = await ok<Page<{ number: number }>>(
      call(
        auto,
        "GET",
        `/workflows/${first.id}/versions?cursor=${versions.nextCursor}`,
      ),
    );
    expect(older.data).toMatchObject([{ number: 1 }]);
    const one = await ok<Workflow>(
      call(auto, "GET", `/workflows/${first.id}/versions/1`),
    );
    expect(one.document.steps[1]!.settings.title).toBe("Eins");
    expect(
      await status(call(auto, "GET", `/workflows/${first.id}/versions/3`)),
    ).toBe(404);

    const off = await ok<Workflow>(
      call(auto, "POST", `/workflows/${first.id}/switch`, {
        version: second.version,
        active: false,
      }),
    );
    expect(off.active).toBe(false);
    const conflict = await failure(
      call(auto, "POST", `/workflows/${first.id}/switch`, {
        version: second.version,
        active: true,
      }),
      409,
    );
    expect(conflict).toMatchObject({
      code: "version_conflict",
      currentVersion: off.version,
    });
  });

  it("is nothing to another workspace and to those without the right", async () => {
    const made = await create({ document: rule() });
    for (const who of ["outsider", "guest"] as const) {
      expect(await status(call(who, "GET", `/workflows/${made.id}`))).toBe(404);
      expect(await status(call(who, "GET", `${project}/workflows`))).toBe(404);
    }
    expect(
      await status(call(auto, "GET", `/projects/${elsewhere}/workflows`)),
    ).toBe(404);
    expect(
      await status(call("outsider", "GET", `/workspaces/${ws.own}/workflows`)),
    ).toBe(404);
    // An editor of the place does not manage it.
    expect(await status(call("colleague", "GET", `${project}/workflows`))).toBe(
      403,
    );
  });

  it("asks a token for its right to change, not to read", async () => {
    const made = await create({ document: rule() });
    // The token of the account lacks the right.
    expect(
      (
        await failure(
          call("member", "POST", `${project}/workflows`, { document: rule() }),
          403,
        )
      ).code,
    ).toBe("token_right_missing");
    await read(made.id, "", "member");
    await read(made.id, "", readOnly);
    await ok(call(readOnly, "GET", `${project}/workflows`));
    expect(
      await status(
        call(readOnly, "POST", `/workflows/${made.id}/publish`, {
          version: made.version,
        }),
      ),
    ).toBe(403);
  });

  it("goes to the trash and comes back switched off", async () => {
    const made = await create({ document: rule("Weg"), publish: true });
    expect(await status(remove(made.id, made.version))).toBe(204);
    expect(await status(call(auto, "GET", `/workflows/${made.id}`))).toBe(404);
    const trash = await ok<Page>(
      call(auto, "GET", `${project}/trash/workflows`),
    );
    expect(trash.data.map(({ id }) => id)).toContain(made.id);
    for (const { path } of paths().slice(1)) {
      const other = await create({ document: rule() }, path);
      expect(await status(remove(other.id, other.version))).toBe(204);
      const there = await ok<Page>(
        call(auto, "GET", `${path}/trash/workflows`),
      );
      expect(there.data.map(({ id }) => id)).toContain(other.id);
    }
    const back = await ok<Workflow>(
      call(auto, "POST", `/workflows/${made.id}/restore`),
    );
    expect(back).toMatchObject({ active: false, published: { number: 1 } });
    expect(
      await status(call(auto, "POST", `/workflows/${made.id}/restore`)),
    ).toBe(404);
  });

  it("lists a workspace without what the account does not manage, and hides names", async () => {
    const secret = await create(
      { document: rule("Geheim") },
      `/projects/${hidden}`,
    );
    const pointing = await create({ document: rule("Dorthin", hidden) });
    setRole("colleague", "project_manager", team.project);
    const seen = async (who: Name | typeof auto) =>
      (
        await ok<Page>(
          call(who, "GET", `/workspaces/${ws.own}/workflows?limit=100`),
        )
      ).data;
    expect((await seen(auto)).map(({ id }) => id)).toContain(secret.id);
    // The owner of the workspace manages the team places, not the personal area of another.
    const ofOwner = await seen("owner");
    expect(ofOwner.filter(({ place }) => place.kind === "personal")).toEqual(
      [],
    );
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${hidden}' AND user_id = '${ids.colleague}';`,
    );
    expect((await seen("colleague")).map(({ id }) => id)).not.toContain(
      secret.id,
    );
    const theirs = await read(pointing.id, "", { token: other.token });
    expect(theirs.document.steps[1]!.settings.projectId).toBeNull();
    await ok(
      call({ token: other.token }, "PATCH", `/workflows/${pointing.id}`, {
        version: pointing.version,
        document: theirs.document,
      }),
    );
    expect(
      (await read(pointing.id)).document.steps[1]!.settings.projectId,
    ).toBe(hidden);
  });

  it("is only read by the endpoints of rules when it is none", async () => {
    const made = await create({ document: three() });
    const rules = await ok<{ data: Record<string, unknown>[] }>(
      call(
        auto,
        "GET",
        `${project}/automations?limit=100&fields=id,readOnly,trigger,action`,
      ),
    );
    expect(rules.data).toContainEqual({
      ...{ id: made.id, readOnly: true, trigger: null, action: null },
    });
    await failure(
      call(auto, "PATCH", `${project}/automations/${made.id}`, {
        version: made.version,
        trigger: { type: "task.created" },
      }),
      409,
    );
  });

  it("has a directory of what it can be made of", async () => {
    const directory = await ok<{ steps: { type: string; label: string }[] }>(
      call(readOnly, "GET", "/workflow-directory"),
    );
    expect(directory.steps.map(({ type }) => type)).toContain("flow.if");
    expect(directory.steps.every(({ label }) => label)).toBe(true);
  });
});
