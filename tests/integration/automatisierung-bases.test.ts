import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { BaseAutomation, BaseAutomationRun } from "@/lib/automations";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Rules of a base, from the change of an entry or a day to what they do, through the API and the worker.
// Days lie in 2090 and the test gives the moment itself, so the worker, which looks with the real time, leaves
// them alone.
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
const addEntry = async (
  values: object,
  table: Table = wines,
  who: Who = "boss",
) => ok<Entry>(await send("POST", entries(table), who, { values }), 201);
const readEntry = async (id: string, table: Table = wines) =>
  ok<Entry>(await send("GET", `${entries(table)}/${id}`, "boss"));
const changeEntry = async (
  id: string,
  values: object,
  table: Table = wines,
  who: Who = "boss",
) =>
  ok<Entry>(
    await send("PATCH", `${entries(table)}/${id}`, who, {
      version: (await readEntry(id, table)).version,
      values,
    }),
  );
const titles = (part: string) =>
  sql(
    `SELECT string_agg(title, ',' ORDER BY title) FROM app.task WHERE workspace_id = '${ws.own}' AND title LIKE '%${part}%'`,
  );
const raise = (moment: string) =>
  sql(`SELECT app.raise_due_automations('${moment}')`);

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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-base-rules-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Regeln ${run}'), ('${ws.other}', 'Regeln fremd ${run}');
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

// Every test starts without rules.
afterEach(() => {
  sql(`DELETE FROM app.automation WHERE workspace_id IN (${workspaces})`);
  forgetRequests();
});

afterAll(() => {
  forgetRequests();
  admin(`DELETE FROM app.workspace WHERE id IN (${workspaces});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

const CREATED = { type: "entry.created", tableId: wines.id };
const STOCK = {
  type: "entry.field_changed",
  tableId: wines.id,
  fieldId: wines.stock,
};
const LOW = { ...STOCK, comparison: "lt", value: 12 };
const RENAME = { type: "set_field", fieldId: wines.name, value: "Geprüft" };
const TOLD = { type: "notify", accountId: ids.editor };
const order = (title: string, projectId: string = projects.target) => ({
  type: "create_task",
  projectId,
  title,
});

describe("managing", () => {
  it("is for managers, and a token without the right only reads", async () => {
    const own = await addRule(LOW, TOLD);
    expect(own).toMatchObject({
      baseId: bases.a,
      trigger: LOW,
      action: TOLD,
      active: true,
      account: { id: ids.manager },
    });
    const reads = [rules(), rule(own), `${rule(own)}/runs`];
    const writes = [
      ["POST", rules(), { trigger: LOW, action: TOLD }],
      ["PATCH", rule(own), { version: own.version, active: false }],
      ["DELETE", rule(own), undefined],
    ] as const;
    for (const [who, status, code] of [
      ["editor", 403, "forbidden"],
      ["reader", 403, "forbidden"],
      ["foreign", 404, "not_found"],
      ["elsewhere", 404, "not_found"],
      ["editorToken", 403, "forbidden"],
    ] as const) {
      for (const path of reads) {
        await refusal(await send("GET", path, who), status, code);
      }
      if (who === "editorToken") continue;
      for (const [method, path, body] of writes) {
        await refusal(
          await send(method, path, who, body, own.version),
          status,
          code,
        );
      }
    }
    for (const path of reads) {
      await ok(await send("GET", path, "managerToken"));
    }
    for (const [method, path, body] of writes) {
      await refusal(
        await send(method, path, "managerToken", body, own.version),
        403,
        "token_right_missing",
      );
    }
    // A rule is only found in its own base, and a base is no project.
    for (const path of [
      `${rules(bases.b)}/${own.id}`,
      `/projects/${bases.a}/automations`,
      `/projects/${projects.target}/automations/${own.id}`,
    ]) {
      await refusal(await send("GET", path, "manager"), 404, "not_found");
    }
    // The policies hold the same without the operations.
    const acting = (n: Name) =>
      psqlSession(
        "buketz_app",
        `SELECT set_config('buketz.acting_account', '${ids[n]}', false) \\g /dev/null
SELECT count(*) FROM app.automation WHERE id = '${own.id}';`,
      );
    expect(names.map(acting)).toEqual(["1", "0", "0", "1", "0", "0"]);
    expect(await readRule(own)).toEqual(own);
  });

  it("tells which part cannot be used", async () => {
    for (const [trigger, action, part] of [
      [{ ...LOW, tableId: other.id }, TOLD, "trigger"],
      [{ ...LOW, fieldId: other.stock }, TOLD, "trigger"],
      [{ ...LOW, value: null }, TOLD, "trigger"],
      [{ ...LOW, fieldId: wines.name, value: "x" }, TOLD, "trigger"],
      [{ ...STOCK, type: "entry.choice_changed" }, TOLD, "trigger"],
      [{ ...STOCK, type: "entry.date_reached" }, TOLD, "trigger"],
      [CREATED, order("x", projects.hidden), "action"],
      [CREATED, order("{Projekt}"), "action"],
      [CREATED, { type: "notify", accountId: ids.foreign }, "action"],
      [CREATED, { type: "notify", fieldId: wines.name }, "action"],
      [CREATED, { ...RENAME, fieldId: wines.stock }, "action"],
      [CREATED, { ...RENAME, fieldId: other.name }, "action"],
    ] as const) {
      const error = await refusal(
        await send("POST", rules(), "manager", { trigger, action }),
        400,
        "invalid_request",
      );
      expect(error.field, JSON.stringify([trigger, action])).toBe(part);
    }
  });
});

describe("setting off", () => {
  it("counts a condition only when it comes true, and a formula with it", async () => {
    const formula = await ok<{ id: string }>(
      await send(
        "POST",
        `/bases/${bases.a}/tables/${wines.id}/fields`,
        "manager",
        {
          name: "Doppelt",
          type: "formula",
          formula: `{#${wines.stock}} * 2`,
        },
      ),
      201,
    );
    const mark = `Bestellen ${run}`;
    const low = await addRule(LOW, order(`${mark} {Name}, {Tabelle}, {Base}`));
    const doubled = await addRule(
      { ...LOW, fieldId: formula.id, value: 24 },
      TOLD,
    );
    const any = await addRule(STOCK, TOLD);
    const created = await addRule(CREATED, TOLD);
    const { id } = await addEntry({
      [wines.name]: "Riesling",
      [wines.stock]: 13,
    });
    for (const stock of [11, 10, 14, 9]) {
      await changeEntry(id, { [wines.stock]: stock }, wines, "editor");
    }
    for (const entry of await finished(low, 2)) {
      expect(entry).toMatchObject({
        status: "done",
        reason: null,
        object: {
          type: "base_entry",
          id,
          tableId: wines.id,
          title: "Riesling",
        },
      });
    }
    const title = `${mark} Riesling, Weine, Keller`;
    expect(titles(mark)).toBe(`${title},${title}`);
    await finished(doubled, 2);
    await finished(any, 4);
    await finished(created, 1);
    // Empty is not below twelve, and neither is an entry that is created like that.
    await changeEntry(id, { [wines.stock]: null });
    await addEntry({ [wines.stock]: 1 });
    await finished(any, 5);
    expect(await runs(low)).toHaveLength(2);
  });

  it("takes an option and tells whoever is in a field", async () => {
    const chosen = await addRule(
      {
        type: "entry.choice_changed",
        tableId: wines.id,
        fieldId: wines.kind,
        value: wines.option,
      },
      { type: "notify", fieldId: wines.who },
    );
    const nobody = await addEntry({});
    const { id } = await addEntry({ [wines.who]: ids.reader });
    for (const entry of [nobody.id, id]) {
      await changeEntry(entry, { [wines.kind]: wines.option });
      await changeEntry(entry, { [wines.kind]: null });
    }
    const log = await finished(chosen, 2);
    expect(log.map(({ reason }) => reason).sort()).toEqual([
      "no_recipient",
      null,
    ]);
    const told = await waitFor(
      async () =>
        sql(`SELECT count(*) FROM app.notification WHERE account_id = '${ids.reader}'
               AND base_entry_id = '${id}' AND events = '{automation}'`),
      (count) => count !== "0",
      60_000,
      200,
    );
    expect(told).toBe("1");
  });

  it("ends after one step when two rules would set each other off", async () => {
    const first = await addRule(STOCK, RENAME);
    const second = await addRule(
      { ...STOCK, fieldId: wines.name },
      { type: "set_field", fieldId: wines.stock, value: 5 },
    );
    const { id } = await addEntry({ [wines.name]: "A", [wines.stock]: 1 });
    await changeEntry(id, { [wines.stock]: 2 });
    expect((await finished(first))[0]).toMatchObject({ status: "done" });
    expect((await readEntry(id)).values).toMatchObject({
      [wines.name]: "Geprüft",
      [wines.stock]: 2,
    });
    expect(await runs(second)).toEqual([]);

    // A person sets the second one off as usual.
    await changeEntry(id, { [wines.name]: "B" });
    expect((await finished(second))[0]).toMatchObject({ status: "done" });
    expect((await readEntry(id)).values).toMatchObject({ [wines.stock]: 5 });
    expect(await runs(first)).toHaveLength(1);
  });

  it("does not let many entries of one base hold up another", async () => {
    const many = await addRule(CREATED, RENAME);
    const one = await addRule(
      { type: "entry.created", tableId: other.id },
      { type: "set_field", fieldId: other.name, value: "Fertig" },
      bases.b,
    );
    await ok(
      await send("POST", `${entries(wines)}/batch`, "boss", {
        entries: Array.from({ length: 400 }, () => ({ values: {} })),
      }),
    );
    await addEntry({}, other);
    await finished(one);
    const finishedAt = (of: BaseAutomation) =>
      `(SELECT max(finished_at) FROM app.automation_run WHERE automation_id = '${of.id}')`;
    const left = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.automation_run WHERE automation_id = '${many.id}' AND status = 'waiting'`,
        ),
      (count) => count === "0",
      120_000,
    );
    expect(left).toBe("0");
    expect(sql(`SELECT ${finishedAt(one)} < ${finishedAt(many)}`)).toBe("t");
  });
});

describe("days", () => {
  const reached = {
    type: "entry.date_reached",
    tableId: wines.id,
    fieldId: wines.day,
  };

  it("come once per entry and day, in the time zone of the base", async () => {
    const of = await addRule(reached, RENAME);
    const { id } = await addEntry({ [wines.day]: "2090-05-10" });
    raise("2090-05-09T21:59:00Z");
    expect(await runs(of)).toEqual([]);
    raise("2090-05-09T22:00:00Z");
    raise("2090-05-10T09:00:00Z");
    expect(await finished(of)).toMatchObject([
      {
        status: "done",
        object: { id },
        happenedAt: "2090-05-09T22:00:00.000Z",
      },
    ]);
    // Moved back it is nothing new, and more than three days are not caught up on.
    await changeEntry(id, { [wines.day]: "2090-05-09" });
    raise("2090-05-10T09:00:00Z");
    await addEntry({ [wines.day]: "2090-05-05" });
    raise("2090-05-10T10:00:00Z");
    expect(await runs(of)).toHaveLength(1);
    await changeEntry(id, { [wines.day]: "2090-05-11" });
    raise("2090-05-11T09:00:00Z");
    await finished(of, 2);
  });

  it("set off nothing when a rule sets them", async () => {
    const of = await addRule(reached, TOLD);
    const sets = await addRule(STOCK, {
      type: "set_field",
      fieldId: wines.day,
      value: "2090-06-01",
    });
    const { id } = await addEntry({});
    await changeEntry(id, { [wines.stock]: 1 });
    await finished(sets);
    raise("2090-06-01T09:00:00Z");
    expect(await runs(of)).toMatchObject([
      { status: "canceled", reason: "automation" },
    ]);
  });
});

describe("what a rule needs goes away", () => {
  it("halts at a project that the account does not see any more", async () => {
    const mark = `Nie ${run}`;
    const of = await addRule(LOW, order(mark));
    const { id } = await addEntry({ [wines.stock]: 20 });
    const member = `place_id = '${projects.target}' AND user_id = '${ids.manager}'`;
    admin(`DELETE FROM app.place_member WHERE ${member};`);
    try {
      await changeEntry(id, { [wines.stock]: 3 });
      expect(await paused(of)).toBe("project_unavailable");
      expect(titles(mark)).toBe("");
      // The one who does not see it is not told which one it was.
      expect((await readRule(of)).action).toMatchObject({ projectId: null });
      for (const entry of await runs(of)) {
        expect(entry).toMatchObject({
          status: "canceled",
          reason: "project_unavailable",
        });
      }
    } finally {
      admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
        VALUES ('${projects.target}', '${ws.own}', 'project', '${ids.manager}', ${role("project_manager")});`);
    }
  });

  it("rests with its table, and halts without its field", async () => {
    const table = newTable(bases.a);
    admin(insertTable(table));
    const path = `/bases/${table.base}/tables/${table.id}`;
    const of = await addRule(
      {
        type: "entry.field_changed",
        tableId: table.id,
        fieldId: table.stock,
      },
      { type: "set_field", fieldId: table.name, value: "x" },
    );
    const { id } = await addEntry({}, table);
    type Versioned = { version: number };
    const preview = async (at: string) =>
      (
        await ok<{ ruleCount: number }>(
          await send("GET", `${at}/deletion-preview`, "manager"),
        )
      ).ruleCount;
    expect(await preview(path)).toBe(1);
    expect(await preview(`${path}/fields/${table.stock}`)).toBe(1);
    expect(await preview(`${path}/fields/${table.day}`)).toBe(0);

    const { version } = await ok<Versioned>(await send("GET", path, "manager"));
    const gone = await ok<Versioned>(
      await send("DELETE", path, "manager", undefined, version),
    );
    sql("SELECT app.tend_automations()");
    expect(await readRule(of)).toMatchObject({ active: true });
    await ok(
      await send("POST", `${path}/restore`, "manager", {
        version: gone.version,
      }),
    );
    await changeEntry(id, { [table.stock]: 1 }, table);
    await finished(of);

    const field = `${path}/fields/${table.stock}`;
    const before = await ok<Versioned>(await send("GET", field, "manager"));
    await ok(await send("DELETE", field, "manager", undefined, before.version));
    sql("SELECT app.tend_automations()");
    expect(await paused(of)).toBe("field_unavailable");
  });
});

describe("an import", () => {
  it("sets nothing off", async () => {
    const source = `regeln-basen-${run}`;
    type Import = { id: string; version: number };
    const path = (id: string) => `/base-imports/${id}`;
    const settled = async (id: string) => {
      await waitFor(
        async () =>
          sql(`SELECT status FROM app.base_import WHERE id = '${id}'`),
        (status) => !["reading", "previewing", "executing"].includes(status),
        90_000,
        200,
      );
      return ok<Import & { status: string }>(
        await send("GET", path(id), "managerToken"),
      );
    };
    const importEntries = async (many: number) => {
      const own = await ok<Import>(
        await send("POST", `/bases/${bases.b}/imports`, "managerToken", {
          format: "qatlas-one-base",
        }),
        201,
      );
      await ok(
        await send("POST", `${path(own.id)}/content`, "managerToken", {
          format: "qatlas-one-base",
          formatVersion: 1,
          source,
          base: { name: "Quelle" },
          tables: [
            {
              id: "T",
              name: `Import ${run}`,
              fields: [
                { id: "N", name: "Name", type: "text" },
                { id: "D", name: "Tag", type: "date" },
              ],
              entries: Array.from({ length: many }, (_, i) => ({
                id: `${i}`,
                values: { N: `E ${i}`, D: today },
              })),
            },
          ],
        }),
        201,
      );
      let state: Import & { status: string } = { ...own, status: "" };
      for (const step of ["reading", "preview", "execution"]) {
        await ok(
          await send(
            "POST",
            `${path(own.id)}/${step}`,
            "managerToken",
            undefined,
            state.version,
          ),
        );
        state = await settled(own.id);
      }
      expect(state.status).toBe("executed");
    };
    // Reached already, wherever the server is.
    const today = new Date().toISOString().slice(0, 10);
    await importEntries(1);
    const [tableId, dayId] = sql(
      `SELECT f.table_id || ' ' || f.id FROM app.base_field f JOIN app.base_table t ON t.id = f.table_id
        WHERE t.name = 'Import ${run}' AND f.type = 'date'`,
    ).split(" ");
    const told = { type: "notify", accountId: ids.boss };
    const created = await addRule(
      { type: "entry.created", tableId },
      told,
      bases.b,
    );
    const reached = await addRule(
      { type: "entry.date_reached", tableId, fieldId: dayId },
      told,
      bases.b,
    );
    // Otherwise the day was over before the rule was there.
    sql(
      `UPDATE app.automation SET active_since = now() - interval '3 days' WHERE id = '${reached.id}'`,
    );
    await importEntries(5);
    expect(
      sql(`SELECT count(*) FROM app.base_entry WHERE table_id = '${tableId}'`),
    ).toBe("5");
    sql("SELECT app.raise_due_automations(now())");
    expect(await runs(created)).toEqual([]);
    const log = await runs(reached);
    expect(log.filter(({ reason }) => reason === "import")).toHaveLength(4);
  });
});
