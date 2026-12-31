import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Saved views, through the API and the pages. Everything is created and removed with SQL, so the
// stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "reader", // reads the project
  "editor", // edits the project
  "second", // edits the project too
  "manager", // manages the project
  "leaving", // edits the project, the account is deleted
  "member", // member of the workspace without the project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const projectId = randomUUID();
const foreignProject = randomUUID();
const field = randomUUID();
const archivedField = randomUUID();
const option = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const VIEWS = `/api/v1/projects/${projectId}/views`;

type View = {
  id: string;
  name: string;
  shared: boolean;
  version: number;
  options: {
    group: string;
    filters: Record<string, string[]>;
    fields: string[] | null;
  };
};
type Resolved = View & {
  resolved: {
    options: View["options"];
    query: string;
    ignored: { key: string; value: string }[];
  };
};
type Entry = { type: string; id: string; kind: string };

const request = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Name,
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
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
const create = async (
  who: Name,
  options: object = {},
  name = "Ansicht",
): Promise<View> =>
  ok<View>(
    await request("POST", VIEWS, who, { name, presentation: "list", options }),
    201,
  );
const change = (who: Name, view: View, body: object) =>
  request("PATCH", `${VIEWS}/${view.id}`, who, {
    version: view.version,
    ...body,
  });
const share = async (who: Name, view: View, shared = true) =>
  ok<View>(await change(who, view, { shared }));
const open = async (who: Name, view: View) =>
  ok<Resolved>(await request("GET", `${VIEWS}/${view.id}`, who));
const listed = async (who: Name) =>
  (
    await ok<{ data: View[] }>(await request("GET", `${VIEWS}?limit=100`, who))
  ).data.map(({ id }) => id);

const changesUrl = `/api/v1/workspaces/${ws.own}/changes`;
/** The entries about saved views the account may see since the cursor. */
async function changes(who: Name, after: string): Promise<Entry[]> {
  const page = await ok<{ data: Entry[] }>(
    await request("GET", `${changesUrl}?limit=100&after=${after}`, who),
  );
  return page.data.filter(({ type }) => type === "saved_view");
}
const cursor = async (who: Name) =>
  (await ok<{ nextCursor: string }>(await request("GET", changesUrl, who)))
    .nextCursor;
const about = (entries: Entry[], view: View) =>
  entries.filter(({ id }) => id === view.id).map(({ kind }) => kind);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const projectMembers: [Name, string][] = [
    ["reader", "project_viewer"],
    ["editor", "project_editor"],
    ["second", "project_editor"],
    ["leaving", "project_editor"],
    ["manager", "project_manager"],
  ];
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-ansichten-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ans 1 ${run}'), ('${ws.other}', 'Ans 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projectId}', '${ws.own}', 'P'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${projectMembers.map(([n, key]) => `('${projectId}', '${ws.own}', '${ids[n]}', ${role(key)})`).join(",")},
  ('${foreignProject}', '${ws.other}', '${ids.outsider}', ${role("project_editor")});
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${field}', '${ws.own}', 'F', 'single_select'), ('${archivedField}', '${ws.own}', 'A', 'text');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color) VALUES
  ('${option}', '${ws.own}', '${field}', 'O', 1, 'red');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${projectId}', '${field}', 'task', 1), ('${ws.own}', '${projectId}', '${archivedField}', 'task', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'ans ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.saved_view WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("personal views", () => {
  it("are created by a reader, who cannot share them, and hidden from everybody else", async () => {
    const before = await cursor("editor");
    const view = await create("reader", { descending: true });
    expect(view).toMatchObject({ shared: false, version: 1 });
    await refusal(
      await change("reader", view, { shared: true }),
      403,
      "forbidden",
    );
    expect(await listed("reader")).toContain(view.id);
    expect(about(await changes("reader", before), view)).toEqual(["upsert"]);

    const missing = await refusal(
      await request("GET", `${VIEWS}/${randomUUID()}`, "editor"),
      404,
      "not_found",
    );
    for (const who of ["editor", "manager"] as const) {
      expect(await listed(who)).not.toContain(view.id);
      for (const response of [
        await request("GET", `${VIEWS}/${view.id}`, who),
        await change(who, view, { name: "x" }),
        await change(who, view, { options: { group: "nichts" } }),
        await request("DELETE", `${VIEWS}/${view.id}`, who, undefined, {
          "If-Match": "1",
        }),
      ]) {
        expect(await refusal(response, 404, "not_found")).toEqual(missing);
      }
      expect(about(await changes(who, before), view)).toEqual([]);
    }
    // Neither does its id place another view, and its name is free.
    const own = await create("editor", {}, view.name);
    const answer = await refusal(
      await change("editor", own, { after: view.id }),
      400,
      "invalid_request",
    );
    expect(
      await refusal(
        await change("editor", own, { after: randomUUID() }),
        400,
        "invalid_request",
      ),
    ).toEqual(answer);
  });

  it("do not exist without access to the project, nor in another workspace", async () => {
    const view = await create("reader");
    for (const who of ["member", "outsider"] as const) {
      await refusal(await request("GET", VIEWS, who), 404, "not_found");
      await refusal(
        await request("GET", `${VIEWS}/${view.id}`, who),
        404,
        "not_found",
      );
      await refusal(
        await request("POST", VIEWS, who, {
          name: "x",
          presentation: "list",
          options: {},
        }),
        404,
        "not_found",
      );
    }
    await refusal(
      await request(
        "GET",
        `/api/v1/projects/${foreignProject}/views/${view.id}`,
        "outsider",
      ),
      404,
      "not_found",
    );
  });
});

describe("shared views", () => {
  it("are changed by their author and by managers only", async () => {
    let view = await share("editor", await create("editor"));
    expect(view.shared).toBe(true);
    for (const who of ["reader", "second"] as const) {
      expect(await listed(who)).toContain(view.id);
      await refusal(await change(who, view, { name: "x" }), 403, "forbidden");
      await refusal(
        await request("DELETE", `${VIEWS}/${view.id}`, who, undefined, {
          "If-Match": String(view.version),
        }),
        403,
        "forbidden",
      );
    }
    const renamed = await ok<View>(
      await change("manager", view, { name: "Neu", presentation: "board" }),
    );
    expect(renamed).toMatchObject({ name: "Neu", version: view.version + 1 });
    await refusal(
      await change("editor", view, { name: "alt" }),
      409,
      "version_conflict",
    );
    view = await ok<View>(await change("editor", renamed, { after: null }));
    expect((await listed("editor"))[0]).toBe(view.id);
    const response = await request(
      "DELETE",
      `${VIEWS}/${view.id}`,
      "manager",
      undefined,
      { "If-Match": String(view.version) },
    );
    expect(response.status).toBe(204);
    expect(await listed("editor")).not.toContain(view.id);
  });

  it("become personal to their author when a manager stops sharing them", async () => {
    const before = await cursor("second");
    let view = await create("editor");
    view = await share("editor", view);
    expect(about(await changes("second", before), view)).toEqual(["upsert"]);

    const unshared = await share("manager", view, false);
    expect(unshared.shared).toBe(false);
    await refusal(
      await request("GET", `${VIEWS}/${view.id}`, "manager"),
      404,
      "not_found",
    );
    const mine = await open("editor", view);
    expect(mine.shared).toBe(false);
    // The others learn that it is gone and nothing of what happened before or happens after.
    await ok(await change("editor", mine, { name: "nur meins" }));
    for (const who of ["second", "manager", "reader"] as const) {
      expect(about(await changes(who, before), view)).toEqual(["delete"]);
    }
    expect(about(await changes("editor", before), view)).toContain("upsert");
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.change WHERE object_id = '${view.id}' AND account_id IS NULL AND kind = 'upsert'`,
      ),
    ).not.toBe("0");
  });

  it("stay for the managers when their author loses the project", async () => {
    const view = await share("second", await create("second"));
    const personal = await create("second");
    psql(
      "postgres",
      `DELETE FROM app.project_member WHERE project_id = '${projectId}' AND user_id = '${ids.second}'`,
    );
    await refusal(await request("GET", VIEWS, "second"), 404, "not_found");
    expect(await listed("manager")).toContain(view.id);
    expect(await listed("manager")).not.toContain(personal.id);
    await ok(await change("manager", view, { name: "gepflegt" }));
    psql(
      "postgres",
      `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
         SELECT '${projectId}', '${ws.own}', '${ids.second}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'`,
    );
  });

  it("outlive the account of their author, personal ones do not", async () => {
    const view = await share("leaving", await create("leaving"));
    const personal = await create("leaving");
    psql(
      "postgres",
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.leaving}'`,
    );
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.saved_view WHERE id = '${personal.id}'`,
      ),
    ).toBe("0");
    await refusal(
      await change("manager", view, { shared: false }),
      409,
      "conflict",
    );
    await ok(await change("manager", view, { name: "bleibt" }));
  });

  it("show each account its own tasks for the filter 'ich'", async () => {
    for (const who of ["editor", "second"] as const) {
      await ok(
        await request("POST", `/api/v1/projects/${projectId}/tasks`, "editor", {
          title: `Aufgabe von ${who} ${run}`,
          assignee: ids[who],
        }),
        201,
      );
    }
    const view = await share(
      "editor",
      await create("editor", { filters: { zustaendig: ["ich"] } }),
    );
    for (const [who, other] of [
      ["editor", "second"],
      ["second", "editor"],
    ] as const) {
      const { resolved } = await open(who, view);
      expect(resolved.options.filters.zustaendig).toEqual(["ich"]);
      const page = await fetch(
        new URL(
          `/workspaces/${ws.own}/projekte/${projectId}${resolved.query}`,
          baseUrl,
        ),
        { headers: { Cookie: cookies[who] } },
      );
      const html = await page.text();
      expect(html).toContain(`Aufgabe von ${who} ${run}`);
      expect(html).not.toContain(`Aufgabe von ${other} ${run}`);
    }
  });
});

describe("a client that does not send the presentation", () => {
  it("keeps it when it changes something else", async () => {
    let view = await ok<View & { presentation: string }>(
      await request("POST", VIEWS, "editor", {
        name: "Brett",
        presentation: "board",
        options: {},
      }),
      201,
    );
    for (const body of [{ name: "Neu" }, { options: { descending: true } }]) {
      view = await ok(await change("editor", view, body));
      expect(view.presentation).toBe("board");
    }
    const { resolved } = await open("editor", view);
    expect(resolved.query).toBe("?darstellung=kanban&richtung=ab");
  });
});

describe("the pages", () => {
  const page = async (who: Name, query = "") =>
    (
      await fetch(
        new URL(`/workspaces/${ws.own}/projekte/${projectId}${query}`, baseUrl),
        { headers: { Cookie: cookies[who] } },
      )
    ).text();
  const GONE = "Diese Ansicht ist nicht verfügbar.";
  const menu = (name: string) => `Ansicht „${name}“ bearbeiten`;

  it("offer personal views to their author and shared ones to all who see the project", async () => {
    const mine = `Persönlich ${run}`;
    const ours = `Geteilt ${run}`;
    const personal = await create("editor", {}, mine);
    const shared = await share("editor", await create("editor", {}, ours));
    const own = await page("editor", `?ansicht=${shared.id}`);
    expect(own).toContain(mine);
    expect(own).toContain(menu(ours));
    for (const who of ["reader", "manager"] as const) {
      const html = await page(who, `?ansicht=${shared.id}`);
      expect(html).toContain(ours);
      expect(html).not.toContain(mine);
      expect(html).not.toContain(GONE);
      expect(html.includes(menu(ours))).toBe(who === "manager");
    }
    // A view of somebody else answers like one that never existed.
    for (const id of [personal.id, randomUUID()]) {
      const html = await page("reader", `?ansicht=${id}`);
      expect(html).toContain(GONE);
      expect(html).not.toContain(mine);
    }
  });
});

describe("content", () => {
  it("refuses what the project does not offer", async () => {
    for (const options of [
      { group: "nichts" },
      { filters: { status: [randomUUID()] } },
      { filters: { zustaendig: [ids.outsider] } },
      { fields: ["nichts"] },
    ]) {
      const error = await refusal(
        await request("POST", VIEWS, "editor", {
          name: "x",
          presentation: "list",
          options,
        }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("options");
    }
  });

  it("stays usable when an option is deleted and a field removed or archived", async () => {
    const view = await create("editor", {
      group: `feld.${field}`,
      filters: {
        [`feld.${field}`]: [option],
        [`feld.${archivedField}`]: ["Text"],
      },
      fields: ["status", `feld.${field}`],
    });
    expect((await open("editor", view)).resolved.ignored).toEqual([]);

    psql("postgres", `DELETE FROM app.field_option WHERE id = '${option}'`);
    psql(
      "postgres",
      `UPDATE app.field_definition SET archived = true WHERE id = '${archivedField}'`,
    );
    let { resolved } = await open("editor", view);
    expect(resolved.ignored).toEqual([{ key: `feld.${field}`, value: option }]);
    expect(resolved.options.group).toBe(`feld.${field}`);

    psql(
      "postgres",
      `DELETE FROM app.project_field WHERE definition_id = '${field}'`,
    );
    ({ resolved } = await open("editor", view));
    expect(resolved.ignored).toEqual([
      { key: "gruppe", value: `feld.${field}` },
      { key: `feld.${field}`, value: option },
      { key: "felder", value: `feld.${field}` },
    ]);
    expect(resolved.options.filters).toEqual({
      [`feld.${archivedField}`]: ["Text"],
    });
  });

  it("is created once for a repeated request", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const body = { name: "einmal", presentation: "table", options: {} };
    const send = async () =>
      ok<View>(await request("POST", VIEWS, "editor", body, key), 201);
    expect((await send()).id).toBe((await send()).id);
  });
});
