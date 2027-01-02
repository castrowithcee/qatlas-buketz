import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { BaseAutomation, BaseAutomationRun } from "@/lib/automations";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// The button of a base: a field without a value that queues the rule of the button for one entry, through the
// API and the worker.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both bases and target
  "editor", // edits in the first base: a member without project.manage
  "reader", // only sees the first base
  "boss", // owner of the workspace, manages both bases and hidden
  "foreign", // in no workspace
  "elsewhere", // manages a base of another workspace
] as const;
type Name = (typeof names)[number];
type Who = Name | "managerToken" | "editorToken";
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = {
  managerToken: { id: randomUUID(), ...createApiTokenValue() },
  editorToken: { id: randomUUID(), ...createApiTokenValue() },
};
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const bases = {
  a: randomUUID(),
  b: randomUUID(),
  foreign: randomUUID(),
};
const projects = { target: randomUUID(), hidden: randomUUID() };
const newTable = (base: string) => ({
  base,
  id: randomUUID(),
  name: randomUUID(),
  stock: randomUUID(),
  day: randomUUID(),
  who: randomUUID(),
  kind: randomUUID(),
  option: randomUUID(),
});
type Table = ReturnType<typeof newTable>;
const wines = newTable(bases.a);
const other = newTable(bases.b);
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list(Object.values(ids));
const workspaces = list(Object.values(ws));
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  who: Who,
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(who === "managerToken" || who === "editorToken"
        ? { Authorization: `Bearer ${tokens[who].token}` }
        : { Cookie: cookies[who], Origin: new URL(baseUrl).origin }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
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
  return body.error as { field?: string };
}

const rules = (base: string = bases.a) => `/bases/${base}/automations`;
const rule = (of: BaseAutomation) => `${rules(of.baseId)}/${of.id}`;
const addRule = async (
  trigger: object,
  action: object,
  base: string = bases.a,
  who: Who = "manager",
) =>
  ok<BaseAutomation>(
    await send("POST", rules(base), who, { trigger, action }),
    201,
  );
const readRule = async (of: BaseAutomation, who: Who = "manager") =>
  ok<BaseAutomation>(await send("GET", rule(of), who));
const runs = async (of: BaseAutomation, who: Who = "manager") =>
  (
    await ok<{ data: BaseAutomationRun[] }>(
      await send(
        "GET",
        `${rule(of)}/runs?limit=100&fields=id,status,reason,object,happenedAt,finishedAt`,
        who,
      ),
    )
  ).data;
/** The log once it has this many entries and none of them waits. */
async function finished(of: BaseAutomation, count = 1, who: Who = "manager") {
  const log = await waitFor(
    () => runs(of, who),
    (all) =>
      all.length >= count && all.every(({ status }) => status !== "waiting"),
    60_000,
    200,
  );
  expect(log).toHaveLength(count);
  return log;
}
const paused = async (of: BaseAutomation, who: Who = "boss") => {
  const seen = await waitFor(
    () => readRule(of, who),
    ({ active }) => !active,
    60_000,
    200,
  );
  expect(seen.active).toBe(false);
  return seen.pauseReason;
};

type Entry = { id: string; version: number; values: Record<string, unknown> };
const entries = (table: Table) =>
  `/bases/${table.base}/tables/${table.id}/entries`;
const addEntry = async (values: object) =>
  ok<Entry>(await send("POST", entries(wines), "boss", { values }), 201);
const titles = (part: string) =>
  sql(
    `SELECT string_agg(title, ',' ORDER BY title) FROM app.task WHERE workspace_id = '${ws.own}' AND title LIKE '%${part}%'`,
  );
const insertTable = (t: Table) => `
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${t.id}', '${ws.own}', '${t.base}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, number_format, position) VALUES
  ${(
    [
      [t.name, "Name", "text"],
      [t.stock, "Bestand", "number"],
      [t.day, "Lieferung", "date"],
      [t.who, "Zuständig", "person"],
      [t.kind, "Art", "single_select"],
    ] as const
  )
    .map(
      ([id, name, type], at) =>
        `('${id}', '${ws.own}', '${t.base}', '${t.id}', '${name}', '${type}', ${type === "number" ? "'plain'" : "NULL"}, ${at + 1})`,
    )
    .join(",")};
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position)
  VALUES ('${t.option}', '${ws.own}', '${t.base}', '${t.id}', '${t.kind}', 'Rot', 'red', 1);`;

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const session = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(session)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids[n]}')`;
  });
  const member = (
    place: string,
    kind: "base" | "project",
    n: Name,
    key: string,
    inWs = ws.own,
  ) =>
    `('${place}', '${inWs}', '${kind}', '${ids[n]}', ${role(`project_${key}`)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-knopf-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Knopf ${run}'), ('${ws.other}', 'Knopf fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.manager}', ${role("member")}), ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.own}', '${ids.reader}', ${role("member")}), ('${ws.own}', '${ids.boss}', ${role("owner")}),
  ('${ws.other}', '${ids.elsewhere}', ${role("member")});
INSERT INTO app.base (id, workspace_id, name) VALUES
  ('${bases.a}', '${ws.own}', 'Keller'), ('${bases.b}', '${ws.own}', 'Zweite'), ('${bases.foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.target}', '${ws.own}', 'Einkauf'), ('${projects.hidden}', '${ws.own}', 'Verborgen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(bases.a, "base", "manager", "manager"),
    member(bases.a, "base", "boss", "manager"),
    member(bases.a, "base", "editor", "editor"),
    member(bases.a, "base", "reader", "viewer"),
    member(bases.b, "base", "manager", "manager"),
    member(bases.b, "base", "boss", "manager"),
    member(bases.foreign, "base", "elsewhere", "manager", ws.other),
    member(projects.target, "project", "manager", "manager"),
    member(projects.target, "project", "boss", "manager"),
    member(projects.hidden, "project", "boss", "manager"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${tokens.managerToken.id}', '${ids.manager}', 'Verwalter ${run}', '${tokens.managerToken.hash}', '${tokens.managerToken.displayPrefix}'),
  ('${tokens.editorToken.id}', '${ids.editor}', 'Bearbeiter ${run}', '${tokens.editorToken.hash}', '${tokens.editorToken.displayPrefix}');
${insertTable(wines)}${insertTable(other)}`);
});

const forgetRequests = () =>
  sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (${accounts}, '${tokens.managerToken.id}', '${tokens.editorToken.id}')`);

const fields = `/bases/${bases.a}/tables/${wines.id}/fields`;
type Field = {
  id: string;
  version: number;
  label: string | null;
  usable: boolean | null;
};
const addButton = async (name = "Nachbestellen", label?: string) =>
  ok<Field>(
    await send("POST", fields, "manager", { name, type: "button", label }),
    201,
  );
const readButton = async (id: string, who: Who = "reader") =>
  ok<Field>(await send("GET", `${fields}/${id}`, who));
const ORDER = {
  type: "create_task",
  projectId: projects.target,
  title: "{Name} bestellen",
};
const pressed = (fieldId: string) => ({
  type: "entry.button_pressed",
  tableId: wines.id,
  fieldId,
});
const buttonOf = (entryId: string, fieldId: string) =>
  `${entries(wines)}/${entryId}/buttons/${fieldId}`;
const press = (entryId: string, fieldId: string, who: Who = "editor") =>
  send("POST", `${buttonOf(entryId, fieldId)}/press`, who);
type Run = { id: string; status: string; reason?: string | null };
const outcome = (entryId: string, fieldId: string, id: string, who: Who) =>
  send("GET", `${buttonOf(entryId, fieldId)}/runs/${id}`, who);

// Every test starts without rules and buttons.
afterEach(() => {
  sql(`DELETE FROM app.automation WHERE workspace_id IN (${workspaces})`);
  sql(
    `DELETE FROM app.base_field_with_trash WHERE workspace_id IN (${workspaces}) AND type = 'button'`,
  );
  forgetRequests();
});

afterAll(() => {
  forgetRequests();
  admin(`DELETE FROM app.workspace WHERE id IN (${workspaces});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("a button", () => {
  it("has a label and tells everybody who sees it whether it works", async () => {
    const button = await addButton();
    expect(button).toMatchObject({ label: "Nachbestellen", usable: false });
    const named = await ok<Field>(
      await send("PATCH", `${fields}/${button.id}`, "manager", {
        version: button.version,
        label: "Los",
      }),
    );
    expect(named).toMatchObject({ label: "Los", version: button.version + 1 });
    await addRule(pressed(button.id), ORDER);
    expect(await readButton(button.id)).toMatchObject({ usable: true });
    await refusal(
      await send("POST", rules(), "manager", {
        trigger: pressed(button.id),
        action: ORDER,
      }),
      400,
      "invalid_request",
    );
  });

  it("creates one task, also when pressed twice at once", async () => {
    const button = await addButton();
    const own = await addRule(pressed(button.id), ORDER);
    const name = `Riesling ${run}`;
    const entry = await addEntry({ [wines.name]: name });
    const [one, two] = await Promise.all(
      [press(entry.id, button.id), press(entry.id, button.id, "manager")].map(
        async (response) => ok<Run>(await response),
      ),
    );
    expect(two!.id).toBe(one!.id);
    const log = await finished(own);
    expect(log[0]).toMatchObject({ status: "done" });
    expect(titles(name)).toBe(`${name} bestellen`);
    for (const who of ["editor", "manager"] as const) {
      expect(
        await ok<Run>(await outcome(entry.id, button.id, one!.id, who)),
      ).toEqual({ id: one!.id, status: "done", reason: null });
    }
    await refusal(
      await outcome(entry.id, button.id, one!.id, "boss"),
      404,
      "not_found",
    );
    const full = await ok<{ data: BaseAutomationRun[] }>(
      await send("GET", `${rule(own)}/runs?fields=id,pressedBy`, "manager"),
    );
    expect([ids.editor, ids.manager]).toContain(full.data[0]!.pressedBy?.id);
  });

  it("is for those who edit, and nobody else finds it", async () => {
    const button = await addButton();
    await addRule(pressed(button.id), ORDER);
    const entry = await addEntry({ [wines.name]: "Silvaner" });
    await refusal(await press(entry.id, button.id, "reader"), 403, "forbidden");
    for (const who of ["foreign", "elsewhere"] as const) {
      await refusal(await press(entry.id, button.id, who), 404, "not_found");
      await refusal(
        await send("GET", `${fields}/${button.id}`, who),
        404,
        "not_found",
      );
    }
    await ok(await press(entry.id, button.id, "editorToken"));
  });

  it("refuses while its rule is off and halts it without the right to its project", async () => {
    const button = await addButton();
    const own = await addRule(pressed(button.id), ORDER);
    const entry = await addEntry({ [wines.name]: "Traminer" });
    const off = await ok<BaseAutomation>(
      await send("PATCH", rule(own), "manager", {
        version: own.version,
        active: false,
      }),
    );
    await refusal(await press(entry.id, button.id), 409, "button_unavailable");
    await ok(
      await send("PATCH", rule(own), "manager", {
        version: off.version,
        active: true,
      }),
    );
    admin(
      `UPDATE app.automation SET published = jsonb_set(published, '{steps,1,settings,projectId}', '"${projects.hidden}"') WHERE id = '${own.id}'`,
    );
    expect(await readButton(button.id)).toMatchObject({ usable: false });
    await refusal(await press(entry.id, button.id), 409, "button_unavailable");
    sql("SELECT app.tend_automations()"); // the hourly job of the worker
    expect(await paused(own)).toBe("project_unavailable");
  });

  it("goes to the trash with its rule resting, and takes no value and no filter", async () => {
    const button = await addButton();
    const own = await addRule(pressed(button.id), ORDER);
    const entry = await addEntry({ [wines.name]: "Kerner" });
    await refusal(
      await send("POST", entries(wines), "boss", {
        values: { [button.id]: "x" },
      }),
      400,
      "invalid_request",
    );
    const filter = encodeURIComponent(JSON.stringify({ [button.id]: null }));
    await refusal(
      await send("GET", `${entries(wines)}?filter=${filter}`, "boss"),
      400,
      "invalid_request",
    );
    const field = await readButton(button.id, "manager");
    await ok(
      await send(
        "DELETE",
        `${fields}/${button.id}`,
        "manager",
        undefined,
        field.version,
      ),
    );
    await refusal(await press(entry.id, button.id), 404, "not_found");
    sql("SELECT app.tend_automations()");
    expect(await paused(own)).toBe("field_unavailable");
  });
});
