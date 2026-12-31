import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Groups over the API: who may call which route, idempotency, versions and hidden resources. What
// the groups do is covered in zugriff-gruppen.test.ts. Everything is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "admin", // of the workspace, member of no place
  "lead", // manages the project and the teamspace
  "reader", // viewer of the project
  "anna",
  "plain", // member of the workspace alone
  "outsider", // owner of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const space = randomUUID();
const projectName = `Geheim ${run}`;
const roles = { viewer: "", editor: "" };

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

type Credential = { token: string } | { cookie: string };
const bearer = (n: Name): Credential => ({ token: tokens[n].token });
const as = (n: Name): Credential => ({ cookie: cookies[n] });

async function call(
  method: string,
  path: string,
  who: Credential,
  body?: object,
  key: string = randomUUID(),
) {
  const response = await fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...("token" in who
        ? { Authorization: `Bearer ${who.token}` }
        : { Cookie: who.cookie, Origin: new URL(baseUrl).origin }),
      ...(method === "GET" ? {} : { "Idempotency-Key": key }),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    body: text ? JSON.parse(text) : null,
  };
}
async function expectStatus(
  answer: ReturnType<typeof call>,
  status: number,
  code?: string,
) {
  const result = await answer;
  expect(result.status, result.text).toBe(status);
  if (code) expect(result.body.error.code).toBe(code);
  return result;
}

const groups = (workspace = ws.own) => `/workspaces/${workspace}/groups`;
const group = (id: string, workspace = ws.own) => `${groups(workspace)}/${id}`;

async function createGroup(name: string) {
  const { body } = await expectStatus(
    call("POST", groups(), as("admin"), { name: `${name} ${run}` }),
    201,
  );
  return body.id as string;
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const placeMember = (
    place: string,
    kind: string,
    n: Name,
    key: string,
  ) => `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', '${kind}', '${ids[n]}', ${role(key)});`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-gruppenapi-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'GruppenApi 1 ${run}'), ('${ws.other}', 'GruppenApi 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "admin", "admin"),
    ...(["lead", "reader", "anna", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', '${projectName}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${space}', '${ws.own}', 'Wissen ${run}');
${placeMember(project, "project", "lead", "project_manager")}
${placeMember(project, "project", "reader", "project_viewer")}
${placeMember(space, "teamspace", "lead", "project_manager")}
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'gruppenapi ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
  roles.viewer = psql("postgres", `SELECT ${role("project_viewer")}`);
  roles.editor = psql("postgres", `SELECT ${role("project_editor")}`);
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.account_event WHERE target_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("groups over the API", () => {
  it("repeats by key and changes against the version", async () => {
    const key = randomUUID();
    const body = { name: `Einmal ${run}` };
    const create = () => call("POST", groups(), as("admin"), body, key);
    const first = await expectStatus(create(), 201);
    expect((await expectStatus(create(), 201)).body).toEqual(first.body);
    const id = first.body.id as string;

    const members = `${group(id)}/members`;
    const add = (by = randomUUID()) =>
      call("POST", members, as("admin"), { accountId: ids.anna }, by);
    const addKey = randomUUID();
    await expectStatus(add(addKey), 204);
    await expectStatus(add(addKey), 204);
    await expectStatus(add(), 409, "conflict");
    const page = await expectStatus(
      call("GET", `${members}?fields=id,email&limit=1`, as("admin")),
      200,
    );
    expect(page.body).toEqual({
      data: [{ id: ids.anna, email: `anna-gruppenapi-${run}@qatlas-one.test` }],
      nextCursor: null,
    });
    await expectStatus(
      call("DELETE", `${members}/${ids.anna}`, as("admin")),
      204,
    );
    await expectStatus(
      call("DELETE", `${members}/${ids.anna}`, as("admin")),
      404,
      "not_found",
    );

    const change = (version: number) =>
      call("PATCH", group(id), as("admin"), { version, description: "x" });
    await expectStatus(change(1), 200);
    const conflict = await expectStatus(change(1), 409, "version_conflict");
    expect(conflict.body.error.currentVersion).toBe(2);
    // DELETE carries the version in If-Match alone.
    await expectStatus(
      call("DELETE", group(id), as("admin")),
      400,
      "invalid_request",
    );
  });

  it("gives, changes and takes roles in both kinds of place", async () => {
    const id = await createGroup("Rollen");
    await expectStatus(
      call("POST", `${group(id)}/members`, as("admin"), {
        accountId: ids.anna,
      }),
      204,
    );
    for (const [kind, place] of [
      ["projects", project],
      ["teamspaces", space],
    ]) {
      const path = `/${kind}/${place}/groups`;
      const given = await expectStatus(
        call("POST", path, as("lead"), { groupId: id, roleId: roles.viewer }),
        201,
      );
      expect(given.body).toMatchObject({ id, version: 1, memberCount: 1 });
      await expectStatus(
        call("POST", path, as("lead"), { groupId: id, roleId: roles.viewer }),
        409,
        "conflict",
      );
      const change = () =>
        call("PATCH", `${path}/${id}`, as("lead"), {
          version: 1,
          roleId: roles.editor,
        });
      await expectStatus(change(), 200);
      await expectStatus(change(), 409, "version_conflict");
      const listed = await expectStatus(call("GET", path, bearer("lead")), 200);
      expect(listed.body.data).toEqual([
        { id, name: `Rollen ${run}`, role: expect.any(String) },
      ]);
    }

    const members = `/teamspaces/${space}/members`;
    const page = await expectStatus(
      call("GET", `${members}?fields=id,ownRoleId,roleId,groups`, as("lead")),
      200,
    );
    expect(page.body.data).toContainEqual({
      id: ids.anna,
      ownRoleId: null,
      roleId: roles.editor,
      groups: [
        {
          id,
          name: `Rollen ${run}`,
          roleId: roles.editor,
          role: expect.any(String),
          leads: false,
        },
      ],
    });
    // Only the membership of its own can be changed or removed.
    await expectStatus(
      call("DELETE", `${members}/${ids.anna}`, as("lead")),
      404,
      "not_found",
    );

    // Filling it now takes the rights in its places, and the refusal names none.
    const refused = await expectStatus(
      call("POST", `${group(id)}/members`, as("admin"), {
        accountId: ids.plain,
      }),
      403,
      "group_not_assignable",
    );
    for (const secret of [project, space, projectName, `Wissen ${run}`]) {
      expect(refused.text).not.toContain(secret);
    }

    const removed = await fetch(
      new URL(`/api/v1/projects/${project}/groups/${id}`, baseUrl),
      {
        method: "DELETE",
        headers: {
          Cookie: cookies.lead,
          Origin: new URL(baseUrl).origin,
          "Idempotency-Key": randomUUID(),
          "If-Match": '"2"',
        },
      },
    );
    expect(removed.status).toBe(204);
  });

  it("writes for a person with the right only, never for a token", async () => {
    const id = await createGroup("Zu");
    const writes = [
      ["POST", groups(), { name: "x" }],
      ["PATCH", group(id), { version: 1, name: "x" }],
      ["DELETE", group(id)],
      ["POST", `${group(id)}/members`, { accountId: ids.anna }],
      ["DELETE", `${group(id)}/members/${ids.anna}`],
      ["PATCH", `${group(id)}/members/${ids.anna}`, { lead: true }],
    ] as const;
    const placeWrites = [`projects/${project}`, `teamspaces/${space}`].flatMap(
      (place) =>
        [
          ["POST", `/${place}/groups`, { groupId: id, roleId: roles.viewer }],
          [
            "PATCH",
            `/${place}/groups/${id}`,
            { version: 1, roleId: roles.viewer },
          ],
          ["DELETE", `/${place}/groups/${id}`],
        ] as const,
    );
    for (const [method, path, body] of [...writes, ...placeWrites]) {
      await expectStatus(
        call(method, path, bearer("admin"), body),
        403,
        "token_not_allowed",
      );
    }
    // Deleting the group needs If-Match, which call() does not send.
    for (const [method, path, body] of writes.filter(
      ([m, path]) => m !== "DELETE" || path !== group(id),
    )) {
      await expectStatus(
        call(method, path, as("plain"), body),
        403,
        "forbidden",
      );
    }
    await expectStatus(
      call("POST", `/projects/${project}/groups`, as("reader"), {
        groupId: id,
        roleId: roles.viewer,
      }),
      403,
      "forbidden",
    );
  });

  it("hides what is foreign like what does not exist", async () => {
    const id = await createGroup("Verborgen");
    for (const who of [as("outsider"), bearer("outsider")]) {
      for (const path of [
        groups(),
        group(id),
        `${group(id)}/members`,
        `/projects/${project}/groups`,
        `/teamspaces/${space}/groups`,
      ]) {
        await expectStatus(call("GET", path, who), 404, "not_found");
      }
    }
    for (const target of [id, randomUUID()]) {
      // Through its own workspace neither the foreign nor the unknown group is found.
      await expectStatus(
        call("GET", group(target, ws.other), as("outsider")),
        404,
        "not_found",
      );
      await expectStatus(
        call("PATCH", group(target), as("outsider"), {
          version: 1,
          name: "x",
        }),
        404,
        "not_found",
      );
      await expectStatus(
        call("PATCH", group(target, ws.other), as("outsider"), {
          version: 1,
          name: "x",
        }),
        404,
        "not_found",
      );
      await expectStatus(
        call("POST", `${group(target)}/members`, as("outsider"), {
          accountId: ids.outsider,
        }),
        404,
        "not_found",
      );
      await expectStatus(
        call("POST", `/projects/${project}/groups`, as("outsider"), {
          groupId: target,
          roleId: roles.viewer,
        }),
        404,
        "not_found",
      );
    }
  });

  it("names leads and the responsible group, and lists by it", async () => {
    const [id, foreign] = [await createGroup("Team"), await createGroup("Zu")];
    admin(`INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES
  ('${id}', '${ws.own}', '${ids.anna}'), ('${id}', '${ws.own}', '${ids.lead}');
DELETE FROM app.place_group WHERE place_id = '${project}';`);
    const leadership = (n: Name, lead: boolean) =>
      call("PATCH", `${group(id)}/members/${ids[n]}`, as("admin"), { lead });
    await expectStatus(leadership("anna", true), 204);
    await expectStatus(leadership("plain", true), 404, "not_found");
    const members = await expectStatus(
      call("GET", `${group(id)}/members?fields=id,lead`, as("admin")),
      200,
    );
    expect(members.body.data).toEqual([
      { id: ids.anna, lead: true },
      { id: ids.lead, lead: false },
    ]);

    const projects = `/workspaces/${ws.own}/projects`;
    const { body: before } = await expectStatus(
      call("GET", `${projects}?fields=id,version`, bearer("lead")),
      200,
    );
    const version = before.data[0].version as number;
    const name = (who: Credential, responsibleGroupId: string | null) =>
      call("PATCH", `/projects/${project}`, who, {
        version,
        responsibleGroupId,
      });
    // Without a role there a group is refused like one that does not exist.
    const refusals = [];
    for (const target of [id, randomUUID()]) {
      const { body } = await expectStatus(name(as("lead"), target), 400);
      refusals.push(body.error);
    }
    expect(refusals[0]).toMatchObject({ field: "responsibleGroupId" });
    expect(refusals[0].message).toBe(refusals[1].message);
    const given = await expectStatus(
      call("POST", `/projects/${project}/groups`, as("lead"), {
        groupId: id,
        roleId: roles.viewer,
      }),
      201,
    );
    expect(given.body.responsible).toBe(false);
    await expectStatus(name(bearer("lead"), id), 403, "token_not_allowed");
    await expectStatus(name(as("anna"), id), 403, "forbidden");
    const named = await expectStatus(name(as("lead"), id), 200);
    const team = { id, name: `Team ${run}` };
    expect(named.body).toMatchObject({
      responsibleGroup: team,
      version: version + 1,
    });
    const renamed = await expectStatus(
      call("PATCH", `/projects/${project}`, bearer("anna"), {
        version: version + 1,
        name: `Umbenannt ${run}`,
      }),
      200,
    );
    expect(renamed.body).toMatchObject({
      responsibleGroup: team,
      role: "Verwalter",
    });
    // Whoever manages members alone gives nobody these rights any more.
    await expectStatus(leadership("lead", true), 403, "group_not_assignable");

    const teamspaces = `/workspaces/${ws.own}/teamspaces`;
    const create = (who: Credential, group: string, path = teamspaces) =>
      call("POST", path, who, {
        name: `Team ${run}`,
        responsibleGroup: { id: group, roleId: roles.editor },
      });
    await expectStatus(create(bearer("lead"), id), 403, "token_not_allowed");
    const unknown = [];
    for (const target of [foreign, randomUUID()]) {
      const { body } = await expectStatus(create(as("lead"), target), 400);
      unknown.push(body.error.message);
    }
    expect(unknown[0]).toBe(unknown[1]);
    const created = await expectStatus(create(as("lead"), id), 201);
    expect(created.body.responsibleGroup).toEqual(team);

    const listed = async (path: string, n: Name, target = id) => {
      const { body } = await expectStatus(
        call("GET", `${path}?responsibleGroupId=${target}`, bearer(n)),
        200,
      );
      return body.data.map((entry: { id: string }) => entry.id);
    };
    await expectStatus(
      create(bearer("lead"), id, projects),
      403,
      "token_not_allowed",
    );
    for (const target of [foreign, randomUUID()]) {
      const { body } = await expectStatus(
        create(as("lead"), target, projects),
        400,
      );
      expect(body.error.message).toBe(unknown[0]);
    }
    const second = await expectStatus(create(as("lead"), id, projects), 201);
    expect(second.body).toMatchObject({
      personalAreaId: null,
      responsibleGroup: team,
      role: "Verwalter",
    });
    expect((await listed(projects, "anna")).sort()).toEqual(
      [project, second.body.id].sort(),
    );
    expect(await listed(teamspaces, "anna")).toEqual([created.body.id]);
    expect(await listed(projects, "plain")).toEqual([]);
    expect(await listed(projects, "lead", randomUUID())).toEqual([]);

    const ended = await expectStatus(
      call("PATCH", `/teamspaces/${created.body.id}`, as("anna"), {
        version: 1,
        responsibleGroupId: null,
      }),
      200,
    );
    expect(ended.body).toMatchObject({ responsibleGroup: null, version: 2 });
    await expectStatus(
      call("PATCH", `/teamspaces/${created.body.id}`, as("anna"), {
        version: 2,
        name: "x",
      }),
      403,
      "forbidden",
    );
  });
});
