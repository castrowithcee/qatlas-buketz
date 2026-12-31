import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Saved views of the tasks of a whole workspace, through the API. Everything is created and removed
// with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // member with a project
  "second", // member of the same workspace and project
  "leaving", // member, removed from the workspace
  "deleted", // member, the account is deleted
  "outsider", // no account of the workspace at all
  "stranger", // member of another workspace
] as const;
type Name = (typeof names)[number];
// The token "single" belongs to the owner and reaches the project only.
type Who = Name | "single";
const byName = <T>(make: () => T) =>
  Object.fromEntries([...names, "single"].map((n) => [n, make()])) as Record<
    Who,
    T
  >;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const viewsOf = (workspace = ws.own) =>
  `/api/v1/workspaces/${workspace}/task-views`;
const VIEWS = viewsOf();

type View = {
  id: string;
  name: string;
  options: Record<string, string>;
  version: number;
};
type Entry = { type: string; id: string; kind: string };

const request = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Who,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body.error as { code: string; field?: string };
}
const create = async (who: Who, options: object = {}, name = "Ansicht") =>
  ok<View>(await request("POST", VIEWS, who, { name, options }), 201);
const change = (who: Who, view: View, body: object) =>
  request("PATCH", `${VIEWS}/${view.id}`, who, {
    version: view.version,
    ...body,
  });
const remove = (who: Who, view: View) =>
  request("DELETE", `${VIEWS}/${view.id}`, who, undefined, {
    "If-Match": String(view.version),
  });
const listed = async (who: Who) =>
  (
    await ok<{ data: View[] }>(await request("GET", `${VIEWS}?limit=100`, who))
  ).data.map(({ id }) => id);

const changesUrl = `/api/v1/workspaces/${ws.own}/changes`;
const cursor = async (who: Who) =>
  (await ok<{ nextCursor: string }>(await request("GET", changesUrl, who)))
    .nextCursor;
/** The kinds of the entries about the view the account may see since the cursor. */
async function about(who: Who, after: string, view: View) {
  const page = await ok<{ data: Entry[] }>(
    await request("GET", `${changesUrl}?limit=100&after=${after}`, who),
  );
  return page.data
    .filter(({ type, id }) => type === "workspace_view" && id === view.id)
    .map(({ kind }) => kind);
}
const rows = (id: string) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.workspace_view WHERE id = '${id}'`,
  );

beforeEach(() => {
  psql(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
});

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const members: Name[] = ["owner", "second", "leaving", "deleted"];
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-wsansichten-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'WA 1 ${run}'), ('${ws.other}', 'WA 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${members.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.stranger}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.owner}', ${role("project_editor")}),
  ('${project}', '${ws.own}', '${ids.second}', ${role("project_editor")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'wa ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.owner}', 'wa single ${run}', '${tokens.single.hash}', '${tokens.single.displayPrefix}', '{}', ARRAY['${project}']::uuid[]);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
DELETE FROM app.account_event WHERE target_id IN (${userList});
SELECT 'left ' || count(*) FROM app.workspace_view WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("saved views over all projects", () => {
  it("keep the query of the list, are changed, ordered and deleted", async () => {
    const options = {
      project,
      assignee: "me",
      deadline: "thisWeek",
      sort: "deadline",
      order: "desc",
      groupBy: "project",
    };
    const first = await create("owner", options);
    expect(first).toMatchObject({ options, version: 1 });
    const second = await create("owner");
    expect((await listed("owner")).slice(-2)).toEqual([first.id, second.id]);
    const moved = await ok<View>(
      await change("owner", second, { after: null, name: "Neu" }),
    );
    expect((await listed("owner"))[0]).toBe(second.id);
    expect(moved).toMatchObject({ name: "Neu", version: 2 });
    expect((await refusal(await remove("owner", second), 409)).code).toBe(
      "version_conflict",
    );
    expect((await remove("owner", moved)).status).toBe(204);
    expect(await listed("owner")).not.toContain(second.id);
  });

  it("refuse what the list would refuse", async () => {
    for (const options of [
      { project: "x" },
      { assignee: "ich" },
      { limit: "1" },
      { customFields: JSON.stringify({ [randomUUID()]: "a" }) },
      { sort: `customFields.${randomUUID()}` },
      { groupBy: `customFields.${randomUUID()}` },
    ]) {
      const error = await refusal(
        await request("POST", VIEWS, "owner", { name: "x", options }),
        400,
      );
      expect(error.field, JSON.stringify(options)).toBe("options");
    }
  });

  it("are only their account's, also in the changes", async () => {
    const before = await cursor("owner");
    const view = await create("owner", { assignee: "me" });
    expect(await about("owner", before, view)).toEqual(["upsert"]);
    expect(await listed("second")).not.toContain(view.id);
    for (const who of ["second", "outsider", "stranger"] as const) {
      for (const response of [
        await request("GET", `${VIEWS}/${view.id}`, who),
        await change(who, view, { name: "x" }),
        await remove(who, view),
      ]) {
        expect((await refusal(response, 404)).code).toBe("not_found");
      }
    }
    expect(await about("second", before, view)).toEqual([]);
    for (const who of ["outsider", "stranger"] as const) {
      await refusal(await request("GET", VIEWS, who), 404);
      await refusal(
        await request("POST", VIEWS, who, { name: "x", options: {} }),
        404,
      );
    }
    // Not through the other workspace either.
    await refusal(
      await request("GET", `${viewsOf(ws.other)}/${view.id}`, "stranger"),
      404,
    );
    expect(rows(view.id)).toBe("1");
  });

  it("are out of reach of a token for single projects", async () => {
    const before = await cursor("owner");
    const view = await create("owner");
    await refusal(await request("GET", VIEWS, "single"), 404);
    await refusal(await request("GET", `${VIEWS}/${view.id}`, "single"), 404);
    await refusal(
      await request("POST", VIEWS, "single", { name: "x", options: {} }),
      404,
    );
    expect(await about("single", before, view)).toEqual([]);
  });

  it("end with the membership and with the account", async () => {
    const left = await create("leaving");
    const gone = await create("deleted");
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.leaving}'`,
    );
    await refusal(await request("GET", VIEWS, "leaving"), 404);
    expect(rows(left.id)).toBe("0");
    // Deleting an account is for an instance admin with a second factor, outsider is one for this.
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.instance_admin (user_id) VALUES ('${ids.outsider}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.outsider}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.outsider}';
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.outsider}', true) \\g /dev/null
SELECT app.delete_account('${ids.deleted}')->>'status';
COMMIT;
DELETE FROM app.instance_admin WHERE user_id = '${ids.outsider}';`,
    );
    expect(out).not.toContain("ERROR");
    expect(rows(gone.id)).toBe("0");
  });
});
