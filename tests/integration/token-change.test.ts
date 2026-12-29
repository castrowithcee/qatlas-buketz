import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  listAuditContents,
  listAuditLines,
  type AuditContent,
} from "@/lib/audit";
import { readHeldPermissions, stillHolds } from "@/lib/permissions";
import {
  changeApiToken,
  createApiToken,
  listApiTokens,
  revokeApiToken,
  type ChangeApiTokenInput,
  type CreateApiTokenInput,
  type TokenGain,
} from "@/lib/tokens";
import { gainKey } from "@/lib/tokens/gains";
import {
  acting,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  role,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { position } from "./protokoll-daten";
import { waitFor } from "./stack";

// A person changes what a token of their own may do, while its value stays with the agent.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));

const place = {
  /** Of the team, taken from the member meanwhile. */
  closed: randomUUID(),
  /** In the other workspace. */
  elsewhere: randomUUID(),
};
const NAMES = { closed: "Geheimes Vorhaben", elsewhere: "Vorhaben nebenan" };
/** The personal area of the member. */
let area = "";

type Choice = Partial<CreateApiTokenInput>;
/** Everything, unless the choice names places. */
const input = (name: string, choice: Choice) => ({
  ...{ name, readOnly: false },
  // The tests of the audit log compare all that it tells.
  expiry: "never" as const,
  ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
  allWorkspaces: !Object.keys(choice).some((key) => key.endsWith("Ids")),
  ...choice,
});
type Token = { id: string; token: string };
async function create(choice: Choice = {}): Promise<Token> {
  const made = await createApiToken(as("member"), input("Laptop", choice));
  if (made.status !== "created") throw new Error(made.status);
  return { id: made.summary.id, token: made.token };
}
const stored = (token: Token, column: string) =>
  sql(`SELECT ${column} FROM app.api_token WHERE id = '${token.id}'`);
const change = (
  token: Token,
  choice: Choice,
  more: Partial<ChangeApiTokenInput> = {},
  who: Name = "member",
) =>
  changeApiToken(as(who), token.id, {
    ...input("Laptop", choice),
    version: Number(stored(token, "version")),
    ...more,
  });
const changed = async (token: Token, choice: Choice) =>
  expect(await change(token, choice)).toMatchObject({ status: "changed" });
/** Gives the token more, which nothing but the confirmation of all of it does. */
async function widened(token: Token, choice: Choice): Promise<TokenGain[]> {
  const version = stored(token, "version");
  const asked = await change(token, choice);
  if (asked.status !== "needs_confirmation") throw new Error(asked.status);
  expect(
    await change(token, choice, {
      confirmed: asked.gains.slice(1).map(gainKey),
    }),
  ).toEqual(asked);
  expect(stored(token, "version")).toBe(version);
  expect(
    await change(token, choice, { confirmed: asked.gains.map(gainKey) }),
  ).toMatchObject({ status: "changed" });
  return asked.gains;
}
const reaches = (token: Token) =>
  Promise.all(
    [`/projects/${team.project}`, `/teamspaces/${team.teamspace}`].map((path) =>
      status(call(token, "GET", path)),
    ),
  );

beforeAll(async () => {
  setUp();
  const secured: Name[] = ["owner", "outsider"];
  const enters = (id: string, workspace: string) =>
    `('${id}', '${workspace}', 'project', '${ids.member}', ${role("project_editor")})`;
  admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${place.closed}', '${ws.own}', '${NAMES.closed}'), ('${place.elsewhere}', '${ws.other}', '${NAMES.elsewhere}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${enters(place.closed, ws.own)}, ${enters(place.elsewhere, ws.other)};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${secured.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${secured.map((n) => `'${ids[n]}'`).join(",")});`);
  openSessions();
  area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
});
afterAll(tearDown);

describe("a changed token", () => {
  it("reaches less or more from its next call on, with the same value", async () => {
    const token = await create({ workspaceIds: [ws.own] });
    const hash = stored(token, "token_hash");
    expect(await reaches(token)).toEqual([200, 200]);
    await changed(token, { projectIds: [team.project] });
    expect(await reaches(token)).toEqual([200, 404]);

    expect(await widened(token, { workspaceIds: [ws.own] })).toMatchObject([
      { kind: "workspace", id: ws.own, personal: true },
    ]);
    expect(await reaches(token)).toEqual([200, 200]);
    expect(await widened(token, {})).toEqual([{ kind: "all", personal: true }]);
    expect(
      await status(call(token, "GET", `/projects/${place.elsewhere}`)),
    ).toBe(200);
    expect(stored(token, "token_hash")).toBe(hash);
  });

  it("writes and sees personal areas only after a confirmation", async () => {
    const strict = { readOnly: true, excludesPersonal: true };
    const token = await create();
    const write = () =>
      status(
        call(token, "POST", `/projects/${team.project}/tasks`, { title: "A" }),
      );
    const look = () => status(call(token, "GET", `/personal-areas/${area}`));
    expect([await write(), await look()]).toEqual([201, 200]);
    await changed(token, strict);
    expect([await write(), await look()]).toEqual([403, 404]);
    expect(await widened(token, {})).toEqual([
      { kind: "write" },
      { kind: "right", right: "delete" },
      { kind: "right", right: "import" },
      { kind: "personal" },
    ]);
    expect([await write(), await look()]).toEqual([201, 200]);
  });

  it("follows its new name and limits", async () => {
    const token = await create();
    const limit = async () =>
      (await call(token, "GET", "/me")).headers.get("ratelimit-policy");
    const limits = { requests: 50, changes: null, concurrent: null };
    expect(await change(token, { limits }, { name: "Server" })).toMatchObject({
      status: "changed",
      summary: { name: "Server", limits },
    });
    expect(await limit()).toContain('"requests";q=50');
    expect(
      await widened(token, { limits: { ...limits, requests: 70 } }),
    ).toEqual([{ kind: "limit", limit: "requests", from: 50, to: 70 }]);
    expect(await limit()).toContain('"requests";q=70');
  });

  it("keeps what the account no longer reaches until the person takes it off", async () => {
    const both = { projectIds: [team.project, place.closed] };
    const token = await create(both);
    const other = await create({ projectIds: [team.project] });
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${place.closed}' AND user_id = '${ids.member}';`,
    );
    const listed = await listApiTokens(as("member"));
    if (listed.status !== "ok") throw new Error(listed.status);
    expect(
      listed.tokens.find(({ id }) => id === token.id)!.scope!.projects,
    ).toContainEqual({
      ...{ id: place.closed, name: null },
      ...{ workspaceId: null, workspaceName: null },
    });

    await changed(token, { ...both, readOnly: true });
    expect(stored(token, "project_ids")).toContain(place.closed);
    // Nobody finds out whether it exists.
    for (const projectId of [place.closed, randomUUID()]) {
      expect(
        await change(other, { projectIds: [team.project, projectId] }),
      ).toEqual({ status: "invalid_scope" });
    }
    await changed(token, { projectIds: [place.closed], readOnly: true });
    expect(stored(token, "project_ids")).toBe(`{${place.closed}}`);
    // The one that it gave up comes back like any other.
    await widened(token, { projectIds: [team.project], readOnly: true });
    expect(stored(token, "project_ids")).toBe(`{${team.project}}`);
    expect(await change(token, { ...both, readOnly: true })).toEqual({
      status: "invalid_scope",
    });
    admin(
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place.closed}', '${ws.own}', 'project', '${ids.member}', ${role("project_editor")});`,
    );
  });
});

describe("a change", () => {
  it("is refused with a token, for a foreign or revoked one, and from an old form", async () => {
    const token = await create({ projectIds: [team.project] });
    const wide = { ...input("Laptop", {}), version: 1, confirmed: ["all"] };
    for (const by of [token, await create()]) {
      const headers = new Headers({
        "x-account": ids.member,
        authorization: `Bearer ${by.token}`,
      });
      expect(await changeApiToken(headers, token.id, wide)).toEqual({
        status: "token_not_allowed",
      });
    }
    expect(await changeApiToken(as("colleague"), token.id, wide)).toEqual({
      status: "not_found",
    });

    await changed(token, { projectIds: [team.project], readOnly: true });
    // A call only notes when the token was used.
    await reaches(token);
    expect(stored(token, "version")).toBe("2");
    expect(await changeApiToken(as("member"), token.id, wide)).toEqual({
      status: "version_conflict",
    });
    await revokeApiToken(as("member"), token.id);
    expect(
      await changeApiToken(as("member"), token.id, { ...wide, version: 2 }),
    ).toEqual({ status: "already_revoked" });
    expect(stored(token, "workspace_ids")).toBe("{}");
  });

  it("cannot be made past the app either", async () => {
    const token = await create({ projectIds: [team.project], readOnly: true });
    const revoked = await create({ projectIds: [team.project] });
    await revokeApiToken(as("member"), revoked.id);
    const rows = (who: Name, by: Token | null, set: string, id: string) =>
      acting(
        who,
        `SELECT set_config('buketz.acting_token', '${by?.id ?? ""}', true) \\g /dev/null
WITH u AS (UPDATE app.api_token SET ${set} WHERE id = '${id}' RETURNING 1) SELECT 'rows ' || count(*) FROM u;`,
      );
    const all = "workspace_ids = NULL, project_ids = NULL";
    const sibling = await create();
    for (const set of [all, "read_only = false", "label = 'x'"]) {
      expect(rows("member", token, set, token.id), set).toBe("rows 0");
      expect(rows("member", sibling, set, token.id), set).toBe("rows 0");
      expect(rows("colleague", null, set, token.id), set).toBe("rows 0");
      expect(rows("member", null, set, revoked.id), set).toBe("rows 0");
      expect(rows("member", null, set, token.id), set).toBe("rows 1");
    }
    expect(rows("member", null, "revoked_at = NULL", revoked.id)).toBe(
      "rows 0",
    );
    for (const set of [
      "token_hash = 'x'",
      "prefix = 'x'",
      `user_id = '${ids.colleague}'`,
      `agent_id = '${randomUUID()}'`,
      "version = 1",
    ]) {
      expect(rows("member", null, set, token.id), set).toContain(
        "permission denied",
      );
    }
  });
});

describe("what runs with a token", () => {
  type Task = { claim: object | null };

  it("claims a task only as long as the token may edit it", async () => {
    for (const less of [
      { readOnly: true },
      { teamspaceIds: [team.teamspace] },
    ]) {
      const token = await create();
      const path = `/tasks/${team.task}`;
      await ok(call(token, "POST", `${path}/claim`, {}), 201);
      await changed(token, { ...less });
      expect((await ok<Task>(call("colleague", "GET", path))).claim).toBeNull();
      const rows = await waitFor(
        async () =>
          sql(
            `SELECT count(*) FROM app.task_claim WHERE task_id = '${team.task}'`,
          ),
        (count) => count === "0",
        30_000,
        300,
      );
      expect(rows).toBe("0");
    }
  });

  type Changes = {
    data: { type: string; id: string; kind: string }[];
    nextCursor: string;
  };

  it("is told what it lost or got, and nobody else is", async () => {
    const token = await create({ workspaceIds: [ws.own] });
    const read = (who: Token | "member", after = "") =>
      ok<Changes>(
        call(who, "GET", `/workspaces/${ws.own}/changes?limit=100${after}`),
      );
    const start = `&after=${(await read(token)).nextCursor}`;
    await changed(token, { projectIds: [team.project] });
    const lost = await read(token, start);
    const told = lost.data.map(({ kind, type, id }) => `${kind} ${type} ${id}`);
    expect(told).toEqual(
      expect.arrayContaining([
        `access_lost teamspace ${team.teamspace}`,
        `access_lost base ${team.base}`,
        `access_lost personal ${area}`,
      ]),
    );
    expect(told.join()).not.toContain(team.project);
    await widened(token, {
      projectIds: [team.project],
      teamspaceIds: [team.teamspace],
    });
    expect((await read(token, `&after=${lost.nextCursor}`)).data).toMatchObject(
      [{ kind: "access_gained", type: "teamspace", id: team.teamspace }],
    );
    expect((await read("member", start)).data).toEqual([]);
  });

  it("ends when the workspace is lost", async () => {
    const token = await create();
    const actor = { accountId: ids.member, tokenId: token.id };
    const held = await readHeldPermissions(actor, ws.own);
    // As a download asks while it runs.
    expect(await stillHolds(actor, ws.own, held)).toBe(true);
    const stream = await call(
      token,
      "GET",
      `/workspaces/${ws.own}/changes/stream`,
    );
    expect(stream.status).toBe(200);
    await changed(token, { workspaceIds: [ws.other] });
    const events = await stream.text();
    expect(events).toContain('"kind":"access_lost"');
    expect(events).toContain('{"reason":"access_lost"}');
    expect(await stillHolds(actor, ws.own, held)).toBe(false);
  });
});

describe("the audit log", () => {
  type Told = {
    id: string;
    before: object | null;
    after: object | null;
    places: string[] | null;
  };
  /** What the call added to the logs of both workspaces. */
  async function toldBy(fn: () => Promise<unknown>) {
    const start = position();
    await fn();
    const since = (workspace: string): Told[] =>
      JSON.parse(
        sql(
          `SELECT COALESCE(json_agg(json_build_object('id', i.object_id, 'before', i.before, 'after', i.after,
             'places', i.other_place_ids) ORDER BY i.id), '[]')
             FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
            WHERE e.workspace_id = '${workspace}' AND e.id > ${start} AND e.action = 'tokens'
              AND e.actor = 'person' AND e.account_id = '${ids.member}'`,
        ),
      );
    return { own: since(ws.own), other: since(ws.other) };
  }
  const scope = (places: string[] | null, readOnly = false) => ({
    readOnly,
    places: places && [...places].sort(),
  });

  it("tells every workspace what changed there, and not that there is more", async () => {
    const token = await create({ workspaceIds: [ws.own] });
    const { id } = token;
    // In the other workspace it looks like one that was made there.
    expect(
      await toldBy(() =>
        widened(token, {
          projectIds: [team.project, place.elsewhere],
          personalIds: [area],
        }),
      ),
    ).toEqual({
      own: [
        {
          ...{ id, before: scope(null), after: scope([team.project]) },
          places: [team.project],
        },
      ],
      other: [
        {
          ...{ id, before: null, after: scope([place.elsewhere]) },
          places: [place.elsewhere],
        },
      ],
    });
    // Only personal, a limit and the name.
    expect(
      await toldBy(() =>
        change(
          token,
          {
            projectIds: [team.project, place.elsewhere],
            excludesPersonal: true,
            limits: { requests: 9, changes: null, concurrent: null },
          },
          { name: "Umbenannt" },
        ),
      ),
    ).toEqual({ own: [], other: [] });
    // And like one that was revoked. The first workspace hears nothing of it.
    expect(
      await toldBy(() =>
        changed(token, {
          projectIds: [team.project],
          excludesPersonal: true,
          limits: { requests: 9, changes: null, concurrent: null },
        }),
      ),
    ).toMatchObject({
      own: [],
      other: [{ id, before: scope([place.elsewhere]), after: null }],
    });
    expect(
      await toldBy(() =>
        changed(token, {
          ...{ projectIds: [team.project], readOnly: true },
          excludesPersonal: true,
          limits: { requests: 9, changes: null, concurrent: null },
        }),
      ),
    ).toMatchObject({
      own: [
        {
          before: scope([team.project]),
          after: scope([team.project], true),
        },
      ],
      other: [],
    });
  });

  it("names both scopes to its reader, without anything of elsewhere", async () => {
    const read = async (who: Name, workspace: string) => {
      const reader = { accountId: ids[who] };
      const page = { limit: 100, after: null };
      const lines = await listAuditLines(reader, workspace, {
        ...{ actions: ["tokens"], ...page },
      });
      if (lines.status !== "ok") throw new Error(lines.status);
      const all: AuditContent[] = [];
      for (const { id } of lines.items) {
        const contents = await listAuditContents(reader, workspace, id, page);
        if (contents.status !== "ok") throw new Error(contents.status);
        all.push(...contents.items);
      }
      return all;
    };
    const own = await read("owner", ws.own);
    const project = { id: team.project, kind: "project", name: "Projekt" };
    expect(own).toContainEqual(
      expect.objectContaining({
        before: { readOnly: false, places: null },
        after: {
          readOnly: false,
          places: [{ state: "available", ...project }],
        },
      }),
    );
    const isSilent = (contents: AuditContent[], ...words: string[]) => {
      for (const word of [...words, area]) {
        expect(JSON.stringify(contents), word).not.toContain(word);
      }
    };
    isSilent(own, ws.other, place.elsewhere, NAMES.elsewhere);
    isSilent(
      await read("outsider", ws.other),
      ...[ws.own, team.project, place.closed, NAMES.closed],
    );
  });
});
