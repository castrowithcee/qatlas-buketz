import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Idempotency keys and versions, shown at the project endpoints. Everything is created and removed
// with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // manages the projects
  "reader", // project viewer
  "plain", // member of the workspace, no project membership
  "wsadmin", // admin of the workspace, no project membership
  "outsider", // admin of another workspace
  "instance", // instance admin, no membership
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const secondToken = createApiTokenValue();
const limited = {
  project: createApiTokenValue(), // the owner, for one other project
  workspace: createApiTokenValue(), // the owner, for another workspace
  read: createApiTokenValue(), // the owner, reading only
};
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const more = [randomUUID(), randomUUID()];
const hidden = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const sql = (text: string) => psql("postgres", text);
const state = () =>
  sql(
    `SELECT name || ':' || (archived_at IS NOT NULL) || ':' || version FROM app.project WHERE id = '${project}'`,
  );
const version = () =>
  Number(sql(`SELECT version FROM app.project WHERE id = '${project}'`));
const storedKeys = (key: string) =>
  sql(`SELECT count(*) FROM app.idempotency_key WHERE key = '${key}'`);

const projectPath = `/api/v1/projects/${project}`;
const listPath = (id: string = ws.own) => `/api/v1/workspaces/${id}/projects`;
const get = (path: string, token = tokens.owner.token) =>
  fetch(new URL(path, baseUrl), {
    headers: { Authorization: `Bearer ${token}` },
  });
function patch(
  body: object | string,
  key: string | null = randomUUID(),
  options: { token?: string; path?: string; headers?: object } = {},
) {
  return fetch(new URL(options.path ?? projectPath, baseUrl), {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${options.token ?? tokens.owner.token}`,
      "Content-Type": "application/json",
      ...(key === null ? {} : { "Idempotency-Key": key }),
      ...options.headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const token = (n: Name, value: { hash: string; displayPrefix: string }) =>
    `('${ids[n]}', 'schreiben ${run}', '${value.hash}', '${value.displayPrefix}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-schreiben-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${[...names.map((n) => token(n, tokens[n])), token("owner", secondToken)].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ('${ids.owner}', 'p ${run}', '${limited.project.hash}', 'p', false, '{}', '{${more[0]}}'),
  ('${ids.owner}', 'w ${run}', '${limited.workspace.hash}', 'w', false, '{${ws.other}}', '{}'),
  ('${ids.owner}', 'r ${run}', '${limited.read.hash}', 'r', true, NULL, NULL);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Schreiben 1 ${run}'), ('${ws.other}', 'Schreiben 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "plain", "member"),
    member(ws.own, "wsadmin", "admin"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${project}', '${ws.own}', 'b', NULL), ('${more[0]}', '${ws.own}', 'A', now()),
  ('${more[1]}', '${ws.own}', 'B', NULL), ('${hidden}', '${ws.own}', 'fremd', NULL);
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[project, ...more].map((id) => projectMember(id, ws.own, "owner", "project_manager")).join(",")},
  ${projectMember(project, ws.own, "reader", "project_viewer")},
  ${projectMember(hidden, ws.own, "reader", "project_manager")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DROP TRIGGER IF EXISTS test_refuse_answer ON app.idempotency_key;
DROP FUNCTION IF EXISTS app.test_refuse_answer();
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("GET /api/v1/workspaces/{workspaceId}/projects", () => {
  it("pages through the own projects only", async () => {
    const all = await (await get(listPath())).json();
    expect(Object.keys(all.data[0]).sort()).toEqual(["id", "name"]);
    expect(all.data.map((p: { id: string }) => p.id)).toEqual([
      more[0],
      ...[project, more[1]].sort(),
    ]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: { id: string }[]; nextCursor: string | null } =
        await (
          await get(`${listPath()}?limit=1${cursor ? `&cursor=${cursor}` : ""}`)
        ).json();
      seen.push(...page.data.map((p) => p.id));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 10);
    expect(seen).toEqual(all.data.map((p: { id: string }) => p.id));
  });

  it("returns the requested fields with the own role", async () => {
    const fields = "?fields=id,name,archived,version,role";
    const page = await (
      await get(listPath() + fields, tokens.reader.token)
    ).json();
    expect(page.data).toEqual([
      { id: project, name: "b", archived: false, version: 1, role: "Leser" },
      {
        id: hidden,
        name: "fremd",
        archived: false,
        version: 1,
        role: "Verwalter",
      },
    ]);
  });

  it("shows nothing without a project membership and no foreign workspace", async () => {
    for (const n of ["plain", "wsadmin"] as const) {
      const response = await get(listPath(), tokens[n].token);
      expect(await response.json(), n).toEqual({ data: [], nextCursor: null });
    }
    for (const n of ["outsider", "instance"] as const) {
      await refusal(await get(listPath(), tokens[n].token), 404, "not_found");
    }
    await refusal(await get(listPath(randomUUID())), 404, "not_found");
    await refusal(await get(listPath("x")), 400, "invalid_request");
  });
});

describe("PATCH /api/v1/projects/{projectId}", () => {
  it("is refused without the right and changes nothing", async () => {
    const before = state();
    const as = (n: Name) =>
      patch({ version: 1, name: "Hacked" }, undefined, {
        token: tokens[n].token,
      });
    await refusal(await as("reader"), 403, "forbidden");
    for (const n of ["plain", "wsadmin", "outsider", "instance"] as const) {
      await refusal(await as(n), 404, "not_found");
    }
    expect(state()).toBe(before);
  });

  it("stays within the restriction of the token, as does the list", async () => {
    const before = state();
    const change = { version: 1, name: "Hacked" };
    const as = (token: { token: string }) =>
      patch(change, undefined, { token: token.token });
    await refusal(await as(limited.project), 404, "not_found");
    await refusal(await as(limited.workspace), 404, "not_found");
    await refusal(await as(limited.read), 403, "token_read_only");
    expect(state()).toBe(before);

    const own = await (await get(listPath(), limited.project.token)).json();
    expect(own.data.map((p: { id: string }) => p.id)).toEqual([more[0]]);
    await refusal(
      await get(listPath(), limited.workspace.token),
      404,
      "not_found",
    );
    expect((await get(listPath(), limited.read.token)).status).toBe(200);
  });

  it("refuses a bad request", async () => {
    const before = state();
    for (const [body, field] of [
      ["{", undefined],
      [{ version: 1 }, undefined],
      [{ name: "x" }, "version"],
      [{ version: 1, name: " " }, "name"],
      [{ version: 1, archived: false }, "archived"],
      [{ version: 1, owner: "x" }, "owner"],
    ] as const) {
      const error = await refusal(await patch(body), 400, "invalid_request");
      expect(error.field, JSON.stringify(body)).toBe(field);
    }
    expect(state()).toBe(before);
  });

  it("changes against the version in the body or in If-Match", async () => {
    const start = version();
    const first = await patch({ version: start, name: "  Erster  Name " });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      id: project,
      name: "Erster Name",
      archived: false,
      version: start + 1,
      customFields: {},
      sharing: "editors",
      responsibleGroup: null,
      role: "Verwalter",
    });
    const second = await patch({ name: "Zweiter" }, undefined, {
      headers: { "If-Match": `"${start + 1}"` },
    });
    expect((await second.json()).version).toBe(start + 2);

    for (const response of [
      await patch({ version: start, name: "Veraltet" }),
      await patch({ name: "Veraltet" }, undefined, {
        headers: { "If-Match": String(start) },
      }),
    ]) {
      const error = await refusal(response, 409, "version_conflict");
      expect(error.currentVersion).toBe(start + 2);
    }
    expect(state()).toBe(`Zweiter:false:${start + 2}`);
  });

  it("lets only one of several changes to the same version through", async () => {
    const start = version();
    const statuses = await Promise.all(
      [1, 2, 3, 4].map(
        async (n) =>
          (await patch({ version: start, name: `Wettlauf ${n}` })).status,
      ),
    );
    expect(statuses.sort()).toEqual([200, 409, 409, 409]);
    expect(version()).toBe(start + 1);
  });
});

describe("Idempotency-Key", () => {
  it("is required for a write", async () => {
    const before = state();
    await refusal(
      await patch({ version: version(), name: "Ohne" }, null),
      400,
      "idempotency_key_required",
    );
    expect(state()).toBe(before);
  });

  it("changes once and answers a repetition the same, also in parallel", async () => {
    const start = version();
    const key = `einmal-${run}`;
    const body = { version: start, name: "Einmal" };
    const answers = await Promise.all([1, 2, 3, 4].map(() => patch(body, key)));
    answers.push(await patch(body, key));
    const texts = await Promise.all(answers.map((a) => a.text()));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(texts).size).toBe(1);
    expect(state()).toBe(`Einmal:false:${start + 1}`);
    expect(answers[4]!.headers.get("content-type")).toContain("json");
    expect(answers[4]!.headers.get("cache-control")).toBe("no-store");
  });

  it("repeats a refusal although it would succeed by now", async () => {
    const start = version();
    const key = `konflikt-${run}`;
    const body = { version: start + 1, name: "Zu früh" };
    await refusal(await patch(body, key), 409, "version_conflict");
    expect((await patch({ version: start, name: "Weiter" })).status).toBe(200);
    await refusal(await patch(body, key), 409, "version_conflict");
    expect(state()).toBe(`Weiter:false:${start + 1}`);
  });

  it("refuses the key for another request, but keeps tokens apart", async () => {
    const start = version();
    const key = `missbrauch-${run}`;
    expect((await patch({ version: start, name: "Eins" }, key)).status).toBe(
      200,
    );
    const other = { version: start + 1, name: "Zwei" };
    await refusal(await patch(other, key), 422, "idempotency_key_reused");
    expect(state()).toBe(`Eins:false:${start + 1}`);
    expect((await patch(other, key, { token: secondToken.token })).status).toBe(
      200,
    );
    expect(state()).toBe(`Zwei:false:${start + 2}`);
    expect(storedKeys(key)).toBe("2");
  });

  it("does not execute twice when the client never saw the answer", async () => {
    const start = version();
    const key = `abbruch-${run}`;
    const body = JSON.stringify({ version: start, name: "Abbruch" });
    await new Promise<void>((resolve) => {
      const url = new URL(projectPath, baseUrl);
      const request = httpRequest(url, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${tokens.owner.token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
      });
      request.on("error", () => {});
      request.on("close", () => resolve());
      request.end(body, () => setTimeout(() => request.destroy(), 5));
    });
    const repeated = await patch(body, key);
    expect(repeated.status).toBe(200);
    expect((await repeated.json()).version).toBe(start + 1);
    expect(state()).toBe(`Abbruch:false:${start + 1}`);
  });

  it("undoes the change when its answer cannot be stored", async () => {
    const start = version();
    const before = state();
    const key = `atomar-${run}`;
    const body = { version: start, name: "Atomar" };
    psqlSession(
      "postgres",
      `CREATE FUNCTION app.test_refuse_answer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'refused by test'; END $$;
CREATE TRIGGER test_refuse_answer BEFORE UPDATE ON app.idempotency_key
  FOR EACH ROW WHEN (NEW.key = '${key}') EXECUTE FUNCTION app.test_refuse_answer();`,
    );
    await refusal(await patch(body, key), 500, "internal");
    expect(state()).toBe(before);
    expect(storedKeys(key)).toBe("0");
    sql("DROP TRIGGER test_refuse_answer ON app.idempotency_key");
    expect((await patch(body, key)).status).toBe(200);
    expect(state()).toBe(`Atomar:false:${start + 1}`);
  });

  it("is free again after it expired, and the worker removes expired keys", async () => {
    const start = version();
    const key = `ablauf-${run}`;
    const expire = () =>
      sql(
        `UPDATE app.idempotency_key SET expires_at = now() - interval '1 second' WHERE key = '${key}'`,
      );
    expect((await patch({ version: start, name: "Alt" }, key)).status).toBe(
      200,
    );
    expire();
    expect((await patch({ version: start + 1, name: "Neu" }, key)).status).toBe(
      200,
    );
    expect(state()).toBe(`Neu:false:${start + 2}`);

    const kept = `bleibt-${run}`;
    await patch({ version: start + 2, name: "Bleibt" }, kept);
    expire();
    psql("buketz_app", "INSERT INTO job (type) VALUES ('idempotency.cleanup')");
    expect(
      await waitFor(
        async () => storedKeys(key),
        (n) => n === "0",
        30_000,
        500,
      ),
    ).toBe("0");
    expect(storedKeys(kept)).toBe("1");
  });

  it("is visible to its own account only and never logged", () => {
    const visible = (account: string | null) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
${account ? `SELECT set_config('buketz.acting_account', '${account}', true);` : ""}
SELECT 'n=' || count(*) FROM idempotency_key WHERE account_id = '${ids.owner}';
COMMIT;`,
      );
    expect(visible(ids.owner)).not.toContain("n=0");
    expect(visible(ids.reader)).toContain("n=0");
    expect(visible(null)).toContain("n=0");
    expect(compose(["logs", "--no-color", "app", "worker"])).not.toContain(
      `einmal-${run}`,
    );
  });
});

describe("archiving", () => {
  it("archives and describes both endpoints", async () => {
    const start = version();
    const response = await patch({ version: start, archived: true });
    expect(await response.json()).toMatchObject({
      archived: true,
      version: start + 1,
    });
    const doc = await (await get("/api/v1/openapi.json")).json();
    expect(
      doc.paths["/api/v1/workspaces/{workspaceId}/projects"],
    ).toHaveProperty("get");
    expect(
      doc.paths["/api/v1/projects/{projectId}"].patch.responses,
    ).toHaveProperty("409");
  });
});
