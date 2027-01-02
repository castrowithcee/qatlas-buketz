import { randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { mcpClient, messageOf, rpc, split } from "./mcp-client";
import {
  admin,
  call,
  enter,
  get,
  ids,
  newPlace,
  place,
  post,
  role,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./ort-loeschen-daten";

// The tools of the MCP endpoint that change something: what each token may, that a repetition changes once, that
// nothing that others wrote gets lost and who the history names.

type Spec = {
  of: Name;
  readOnly?: true;
  isNarrow?: true;
  isCommenter?: true;
  changeLimit?: number;
};
const specs = {
  writer: { of: "member" },
  reader: { of: "member", readOnly: true },
  // Reads the open project and the base and nothing more.
  viewer: { of: "plain" },
  // The manager sees everything, this token the open project alone.
  narrow: { of: "manager", isNarrow: true },
  // Comments in projects and sees no base, whatever the account may do.
  commenter: { of: "member", isCommenter: true },
  // Changes three objects a minute.
  limited: { of: "member", changeLimit: 3 },
  // May manage the catalogs, boss with a second factor and unsecured without one.
  boss: { of: "owner" },
  unsecured: { of: "admin" },
  // The same as boss, but does not see every place as an owner does.
  keeper: { of: "leaver" },
} satisfies Record<string, Spec>;
type Token = keyof typeof specs;
const tokens = Object.fromEntries(
  Object.keys(specs).map((name) => [name, createApiTokenValue()]),
) as Record<Token, ReturnType<typeof createApiTokenValue>>;
const { as, tool, good } = mcpClient(tokens);

type Item = { id: string; shortId: string; version: number };
type Target = "open" | "secret" | "unknown";
const project = {} as Record<"open" | "secret" | "flow", string>;
const task = {} as Record<"open" | "secret" | "claimed" | "hidden", Item>;
const page = {} as Record<"open" | "secret", Item>;
const stock = {} as Record<
  "base" | "secret" | "table" | "secretTable" | "name" | "secretName",
  string
>;
const entry = {} as Record<"open" | "secret", Item>;
let teamspace = "";

/** A change with a new key, or with the given one. */
const change = (
  token: Token,
  name: string,
  input: object,
  idempotencyKey: string = randomUUID(),
) => tool(token, name, { ...input, idempotencyKey });
/** What the answer holds between the tags, once it succeeded. */
async function changed(
  token: Token,
  name: string,
  input: object,
  key?: string,
): Promise<Record<string, Record<string, unknown>>> {
  const { text, isError } = await change(token, name, input, key);
  expect(isError, text).toBe(false);
  return decode(split(text).inside) as Record<string, Record<string, unknown>>;
}
const plain = ({ text, isError }: { text: string; isError: boolean }) => ({
  text: text.replace(/-[0-9a-f]{16}\b/g, ""),
  isError,
});
const read = <T = Record<string, unknown>>(path: string) => get<T>(path);
const count = (table: string, where: string) =>
  Number(sql(`SELECT count(*) FROM app.${table} WHERE ${where}`));
const newTask = (projectId: string, title: string) =>
  // By an agent: what somebody writes in person holds a task back from claim_task for a while.
  post<Item>(`/projects/${projectId}/tasks`, { title }, "managerAgent");

/** The input of each tool that changes something, aimed at what is open, hidden or does not exist. */
function inputs(target: Target): [name: string, input: object][] {
  const none = randomUUID();
  const at = <T>(open: T, secret: T, unknown: T) =>
    ({ open, secret, unknown })[target];
  const projectId = at(project.open, project.secret, none);
  const taskOf = at(task.open.id, task.secret.id, none);
  const table = {
    base: at(stock.base, stock.secret, none),
    table: at(stock.table, stock.secretTable, none),
  };
  const field = at(stock.name, stock.secretName, stock.name);
  return [
    ["create_task", { project: projectId, title: "Neu" }],
    ["update_task", { task: taskOf, version: 1, title: "Anders" }],
    ["comment_task", { task: taskOf, body: "Gesehen" }],
    ["claim_task", { task: taskOf }],
    ["release_task", { task: at(task.claimed.id, task.hidden.id, none) }],
    [
      "create_page",
      {
        place: { kind: "project", id: projectId },
        title: "Neu",
      },
    ],
    [
      "update_page",
      {
        page: at(page.open.id, page.secret.id, none),
        revision: 0,
        content: "Anders",
      },
    ],
    ["create_base_entry", { ...table, values: { [field]: "Neu" } }],
    [
      "update_base_entry",
      {
        ...table,
        entry: at(entry.open.id, entry.secret.id, none),
        version: 1,
        values: { [field]: "Anders" },
      },
    ],
    [
      "save_base_entries",
      { ...table, entries: [{ values: { [field]: "Viele" } }] },
    ],
  ];
}

beforeAll(async () => {
  await setUp();
  project.open = await place("project", "Offenes Projekt", "member");
  enter("project", project.open, "plain", "viewer");
  project.secret = (await newPlace("project", "Geheimes Projekt")).id;
  project.flow = await place("project", "Ablauf", "member");
  teamspace = await place("teamspace", "Runde", "member");
  task.open = await newTask(project.open, "Zaun streichen");
  task.secret = await newTask(project.secret, "Verdeckt");
  task.claimed = await newTask(project.open, "Belegt");
  task.hidden = await newTask(project.secret, "Verdeckt belegt");
  await post(`/tasks/${task.claimed.id}/claim`, {}, "memberAgent");
  await post(`/tasks/${task.hidden.id}/claim`, {}, "managerAgent");

  for (const [key, id] of [
    ["open", project.open],
    ["secret", project.secret],
  ] as const) {
    page[key] = await post<Item>(`/projects/${id}/pages`, {
      ...{ title: "Notiz", content: "Vorab." },
    });
  }

  stock.base = await place("base", "Lager", "member");
  enter("base", stock.base, "plain", "viewer");
  stock.secret = (await newPlace("base", "Geheimes Lager")).id;
  const newTable = async (base: string) => {
    const { id } = await post(`/bases/${base}/tables`, { name: "Teile" });
    const path = `/bases/${base}/tables/${id}`;
    const { data } = await get<{ data: Item[] }>(`${path}/fields`);
    const name = data[0]!.id;
    const made = await post<Item>(`${path}/entries`, {
      values: { [name]: "Brett" },
    });
    return { id, name, entry: made };
  };
  const open = await newTable(stock.base);
  const secret = await newTable(stock.secret);
  Object.assign(stock, { table: open.id, name: open.name });
  Object.assign(stock, { secretTable: secret.id, secretName: secret.name });
  Object.assign(entry, { open: open.entry, secret: secret.entry });

  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids, projects_level, knowledge_level, bases_level, change_limit) VALUES
  ${(Object.entries(specs) as [Token, Spec][])
    .map(
      ([name, { of, readOnly, isNarrow, isCommenter, changeLimit }]) =>
        `('${ids[of]}', 'mcp ${name}', '${tokens[name].hash}', '${tokens[name].displayPrefix}', ${readOnly ?? false}, ${isNarrow ? `'{}', ARRAY['${project.open}']::uuid[]` : "NULL, NULL"}, ${isCommenter ? "'comment', 'none', 'none'" : "'manage', 'manage', 'manage'"}, ${changeLimit ?? "NULL"})`,
    )
    .join(",")};`);
});
afterAll(tearDown);

describe("who may change", () => {
  it("is not a token that only reads", async () => {
    const next: [string, object] = ["claim_task", { projects: [project.open] }];
    for (const [name, input] of [...inputs("open"), next]) {
      const { text, isError } = await change("reader", name, input);
      expect(isError, name).toBe(true);
      expect(text, name).toMatch(/^Error token_rights\./);
    }
  });

  it("is not an account without the permission", async () => {
    for (const [name, input] of inputs("open")) {
      const { text, isError } = await change("viewer", name, input);
      expect(isError, name).toBe(true);
      expect(text, name).toMatch(/^Error forbidden\./);
    }
    expect(
      (await change("viewer", "claim_task", { projects: [project.open] })).text,
    ).toContain("There is no task to work on.");
  });

  it("is limited by the level of the token in each area", async () => {
    for (const [name, input] of inputs("open")) {
      const { text, isError } = await change("commenter", name, input);
      if (name === "comment_task") {
        expect(isError, text).toBe(false);
        continue;
      }
      expect(isError, name).toBe(true);
      expect(text, name).toMatch(/^Error token_rights\./);
    }
    expect(
      (await tool("commenter", "describe_base", { base: stock.base })).text,
    ).toMatch(
      /^Error token_rights\. describe_base needs the level read in bases\./,
    );
  });

  it("is told by the list, which follows the token from the next call on", async () => {
    const listed = async (token: Token) =>
      messageOf(await rpc(as(token), "tools/list")).result.tools as {
        name: string;
        annotations: { readOnlyHint: boolean };
      }[];
    const reading = await listed("reader");
    expect(reading.every((it) => it.annotations.readOnlyHint)).toBe(true);
    const names = async () => (await listed("commenter")).map((it) => it.name);
    expect(await names()).toContain("comment_task");
    expect(await names()).not.toContain("create_task");
    expect(await names()).not.toContain("describe_base");

    const levelOfProjects = (level: "read" | "comment") =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true);
UPDATE app.api_token SET projects_level = '${level}', read_only = ${level === "read"} WHERE token_hash = '${tokens.commenter.hash}';
COMMIT;`);
    levelOfProjects("read");
    expect(await names()).not.toContain("comment_task");
    const { text } = await change("commenter", "comment_task", {
      task: task.open.id,
      body: "Zu spät",
    });
    expect(text).toMatch(
      /^Error token_rights\. comment_task needs the level comment in projects\./,
    );
    levelOfProjects("comment");
  });

  it("learns nothing of what is hidden", async () => {
    const unknown = inputs("unknown");
    for (const [index, [name, input]] of inputs("secret").entries()) {
      const found = plain(await change("writer", name, input));
      expect(found.text, name).toMatch(/^Error not_found\./);
      expect(found, name).toEqual(
        plain(await change("writer", name, unknown[index]![1])),
      );
      // The account of the narrow token may, the token may not.
      expect((await change("narrow", name, input)).text, name).toMatch(
        /^Error not_found\./,
      );
    }
    for (const projects of [[project.secret], [randomUUID()]]) {
      expect(
        (await change("writer", "claim_task", { projects })).text,
      ).toContain("There is no task to work on.");
    }
    expect(
      (await change("narrow", "claim_task", { projects: [project.secret] }))
        .text,
    ).toContain("There is no task to work on.");
  });
});

describe("a change", () => {
  /** The same call twice: one answer. */
  async function twice(name: string, input: object) {
    const key = randomUUID();
    const first = await changed("writer", name, input, key);
    expect(await changed("writer", name, input, key), name).toEqual(first);
    return first;
  }
  const historyOf = async (id: string) =>
    (
      await read<{
        data: {
          field: string;
          actor: { type: string; tokenName: string | null };
        }[];
      }>(`/tasks/${id}/history?limit=100`)
    ).data;
  const byAgent = { type: "agent", tokenName: "mcp writer" };

  it("of a task happens once, by the agent, with a short answer", async () => {
    const made = await twice("create_task", {
      project: project.open,
      title: "Tor ölen",
      description: "Mit Öl",
    });
    const id = String(made.task!.id);
    expect(made.task).toEqual({
      ...{ id, shortId: expect.any(String), version: 1 },
      descriptionRevision: expect.any(Number),
      url: expect.stringContaining(
        `/workspaces/${ws.own}/projekte/${project.open}/aufgaben/${id}`,
      ),
    });
    expect(
      count("task", `workspace_id = '${ws.own}' AND title = 'Tor ölen'`),
    ).toBe(1);

    const input = {
      ...{ task: made.task!.shortId, version: 1, priority: "high" },
      description: {
        text: "Mit Fett",
        revision: made.task!.descriptionRevision,
      },
    };
    const updated = await twice("update_task", input);
    expect(updated.task!.version).toBe(2);
    expect(await read(`/tasks/${id}`)).toMatchObject({
      ...{ priority: "high", description: "Mit Fett", version: 2 },
    });

    const stale = await change("writer", "update_task", {
      ...{ task: id, version: 1, title: "Überschrieben" },
    });
    expect(stale.text).toMatch(/^Error version_conflict\. Reload/);
    expect(stale.text).toContain("new Idempotency-Key");
    expect((await read(`/tasks/${id}`)).title).toBe("Tor ölen");

    await twice("comment_task", { task: id, body: "Erledigt" });
    const { data } = await read<{ data: { author: object }[] }>(
      `/tasks/${id}/comments`,
    );
    expect(data).toHaveLength(1);
    expect(data[0]!.author).toMatchObject(byAgent);

    await twice("claim_task", { task: id, minutes: 5 });
    expect((await read(`/tasks/${id}`)).claim).toMatchObject({
      claimant: byAgent,
    });
    await twice("release_task", { task: id });
    expect((await read(`/tasks/${id}`)).claim).toBeNull();

    const history = await historyOf(id);
    for (const field of ["created", "priority", "claim"]) {
      expect(
        history.find((line) => line.field === field)!.actor,
        field,
      ).toMatchObject(byAgent);
    }
  });

  it("of a page happens once and keeps what others wrote", async () => {
    const made = await twice("create_page", {
      place: { kind: "project", id: project.open },
      title: "Protokoll",
      content: "# Eins\n\nErster Satz.\n\n# Zwei\n\nZweiter Satz.",
    });
    const id = String(made.page!.id);
    expect(
      count("page", `workspace_id = '${ws.own}' AND title = 'Protokoll'`),
    ).toBe(1);
    const revision = made.page!.revision as number;
    const content = () => good("writer", "read_page", { page: id });
    expect(await content()).toContain(`revision: ${revision}`);

    const first = {
      ...{ page: id, revision },
      content: "# Eins\n\nErster Satz, neu.\n\n# Zwei\n\nZweiter Satz.",
    };
    const written = await twice("update_page", first);
    expect(Number(written.page!.revision)).toBeGreaterThan(revision);
    // From the same revision, as somebody who has not read the change above.
    await changed("writer", "update_page", {
      ...{ page: id, revision },
      content: "# Eins\n\nErster Satz.\n\n# Zwei\n\nZweiter Satz, neu.",
    });
    const both = await content();
    expect(both).toContain("Erster Satz, neu.");
    expect(both).toContain("Zweiter Satz, neu.");

    const { data } = await read<{ data: { id: string; text: string }[] }>(
      `/pages/${id}/outline`,
    );
    const section = data[1]!.id;
    const { behind } = split(
      await good("writer", "read_page", { page: id, section }),
    );
    const current = Number(/revision of the page is (\d+)/.exec(behind)![1]);
    await changed("writer", "update_page", {
      ...{ page: id, section, revision: current },
      content: "# Zwei\n\nNur dieser Abschnitt.",
    });
    const after = await content();
    expect(after).toContain("Erster Satz, neu.");
    expect(after).toContain("Nur dieser Abschnitt.");
    expect(after).not.toContain("Zweiter Satz");

    const versions = await read(`/pages/${id}/versions`);
    expect(JSON.stringify(versions)).toContain("mcp writer");
    const inTeamspace = await changed("writer", "create_page", {
      place: { kind: "teamspace", id: teamspace },
      title: "Runde",
    });
    // A page of a teamspace has its address as well.
    expect(inTeamspace.page!.url).toContain(
      `/workspaces/${ws.own}/wissen/${teamspace}/seiten/${inTeamspace.page!.id}`,
    );
  });

  it("of an entry happens once and refuses a stale version", async () => {
    const table = { base: stock.base, table: stock.table };
    const made = await twice("create_base_entry", {
      ...table,
      values: { [stock.name]: "Latte" },
    });
    const id = String(made.entry!.id);
    expect(made.entry!.url).toContain(
      `/workspaces/${ws.own}/bases/${stock.base}/tabellen/${stock.table}?eintrag=${id}`,
    );
    expect(count("base_entry", `table_id = '${stock.table}'`)).toBe(2);
    const input = {
      ...{ ...table, entry: id, version: made.entry!.version },
      values: { [stock.name]: "Leiste" },
    };
    const updated = await twice("update_base_entry", input);
    expect(Number(updated.entry!.version)).toBeGreaterThan(
      Number(made.entry!.version),
    );
    const stale = await change("writer", "update_base_entry", {
      ...{ ...input, values: { [stock.name]: "Pfosten" } },
    });
    expect(stale.text).toMatch(/^Error version_conflict\./);
    const path = `/bases/${stock.base}/tables/${stock.table}/entries/${id}`;
    expect((await read(path)).name).toBe("Leiste");
    expect(JSON.stringify(await read(`${path}/history`))).toContain(
      "mcp writer",
    );
    // The list names the version also when single fields are asked for.
    expect(
      await good("writer", "query_base_entries", {
        ...{ ...table, fields: [stock.name] },
      }),
    ).toContain("version");
  });

  it("of many entries writes the good ones once and says why the others are not", async () => {
    const table = { base: stock.base, table: stock.table };
    const before = count("base_entry", `table_id = '${stock.table}'`);
    type Saved = {
      written: number;
      entries?: { n: number; id: string; version: number }[];
      refused?: { n: number; code: string; field?: string }[];
    };
    const save = async (entries: object[], key: string = randomUUID()) => {
      const text = await change(
        "writer",
        "save_base_entries",
        { ...table, entries },
        key,
      );
      expect(text.isError, text.text).toBe(false);
      return {
        ...(decode(split(text.text).inside) as Saved),
        text: split(text.text).inside,
      };
    };
    const boards = Array.from({ length: 50 }, (_, index) => ({
      values: { [stock.name]: `Brett ${index}` },
    }));
    const key = randomUUID();
    const made = await save(boards, key);
    expect(made.written).toBe(50);
    expect(made.entries!.map(({ n }) => n)).toEqual(
      boards.map((_, index) => index + 1),
    );
    expect((await save(boards, key)).text).toBe(made.text);
    expect(count("base_entry", `table_id = '${stock.table}'`)).toBe(
      before + 50,
    );

    const [first, second] = made.entries!;
    const mixed = await save([
      {
        entry: first!.id,
        version: first!.version,
        values: { [stock.name]: "Bohle" },
      },
      { values: { [randomUUID()]: "x" } },
      { entry: second!.id, values: { [stock.name]: "Ohne Version" } },
      { entry: randomUUID(), version: 1, values: { [stock.name]: "Fremd" } },
      { description: { text: "x", revision: 1 } },
      { entry: "Brett 1", version: 1, values: { [stock.name]: "Name" } },
      { values: { [stock.name]: "Latte" }, description: "Lang" },
    ]);
    expect(mixed.entries!.map(({ n }) => n)).toEqual([1, 7]);
    expect(mixed.refused!.map(({ n }) => n)).toEqual([2, 3, 4, 5, 6]);
    const stale = await save([
      {
        entry: first!.id,
        version: first!.version,
        values: { [stock.name]: "Alt" },
      },
    ]);
    expect(stale.written).toBe(0);
    expect(stale.refused).toMatchObject([{ n: 1, code: "version_conflict" }]);
  });

  it("changes nothing when a text comes back without the whitespace at its end", async () => {
    const made = await changed("writer", "create_task", {
      ...{ project: project.open, title: "Leerraum" },
      description: "Ende&#x20;",
    });
    const id = String(made.task!.id);
    const text = await good("writer", "get_task", { task: id });
    expect(text).toContain("description: Ende\n");
    expect(text).not.toContain("&#x20;");
    const back = await changed("writer", "update_task", {
      ...{ task: id, version: made.task!.version },
      description: {
        text: "Ende",
        revision: made.task!.descriptionRevision,
      },
    });
    expect(back.task).toMatchObject({
      version: made.task!.version,
      descriptionRevision: made.task!.descriptionRevision,
    });
    expect(await read(`/tasks/${id}`)).toMatchObject({
      description: "Ende&#x20;",
    });
  });

  it("keeps an entry description that comes back without that whitespace", async () => {
    const table = { base: stock.base, table: stock.table };
    const made = await changed("writer", "create_base_entry", {
      ...table,
      values: { [stock.name]: "Leerraum" },
      description: "Ende&#x20;",
    });
    const back = await changed("writer", "update_base_entry", {
      ...{ ...table, entry: made.entry!.id, version: made.entry!.version },
      values: {},
      description: {
        text: "Ende",
        revision: made.entry!.descriptionRevision,
      },
    });
    expect(back.entry!.descriptionRevision).toBe(
      made.entry!.descriptionRevision,
    );
  });

  it("leads from finding a task to finishing it", async () => {
    const todo = await newTask(project.flow, "Dach prüfen");
    const found = await good("writer", "search", {
      ...{ query: "Dach", kinds: ["task"], places: [project.flow] },
    });
    expect(found).toContain(todo.id);

    const claim = await changed("writer", "claim_task", {
      projects: [project.flow],
    });
    expect(claim.claimed!.id).toBe(todo.id);
    const version = claim.claimed!.version as number;
    expect(await good("writer", "get_task", { task: todo.id })).toContain(
      "Dach prüfen",
    );
    const worked = await changed("writer", "update_task", {
      ...{ task: todo.id, version, priority: "urgent" },
    });
    await changed("writer", "comment_task", {
      ...{ task: todo.id, body: "Zwei Ziegel fehlen." },
    });
    const written = await changed("writer", "create_page", {
      place: { kind: "project", id: project.flow },
      title: "Befund",
    });
    await changed("writer", "update_page", {
      ...{ page: written.page!.id, revision: written.page!.revision },
      content: "Zwei Ziegel fehlen.",
    });
    const done = sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'done' ORDER BY position LIMIT 1`,
    );
    await changed("writer", "update_task", {
      ...{ task: todo.id, version: worked.task!.version, status: done },
    });
    expect(
      (await change("writer", "release_task", { task: todo.id })).isError,
    ).toBe(false);
    expect(await read(`/tasks/${todo.id}`)).toMatchObject({
      ...{ statusCategory: "done", claim: null },
    });
  });
});

describe("many tasks in one call", () => {
  type Saved = {
    tasks?: { n: number; task: string; version: number }[];
    refused?: {
      n: number;
      code: string;
      message: string;
      currentVersion?: number;
      possibleValues?: string[];
    }[];
    open?: number[];
  };
  const names = { type: "Mcp Fehler", label: "Mcp Marke", status: "Mcp offen" };
  const typed = {} as Record<"type" | "label" | "status", string>;
  const save = async (
    token: Token,
    input: object,
    key: string = randomUUID(),
  ) => {
    const answer = await change(token, "save_tasks", input, key);
    expect(answer.isError, answer.text).toBe(false);
    return decode(split(answer.text).inside) as Saved;
  };
  const titled = (prefix: string) => count("task", `title LIKE '${prefix} %'`);

  beforeAll(async () => {
    // Catalogs are the business of the owner, whose account needs two factors for it.
    secure("owner");
    const catalogs = `/workspaces/${ws.own}/catalogs`;
    typed.type = (
      await post(`${catalogs}/task-types`, { name: names.type }, "owner")
    ).id;
    typed.label = (
      await post(
        `${catalogs}/labels`,
        { name: names.label, color: "red" },
        "owner",
      )
    ).id;
    typed.status = (
      await post(
        `${catalogs}/statuses`,
        {
          name: names.status,
          category: "open",
        },
        "owner",
      )
    ).id;
  });

  it("creates and changes 25, each with its own values, once", async () => {
    const creation = {
      project: project.open,
      tasks: Array.from({ length: 25 }, (_, index) => ({
        title: `Viele ${index}`,
        priority: index % 2 ? "high" : "low",
        type: names.type,
        labels: [typed.label],
        status: names.status,
      })),
    };
    const key = randomUUID();
    const made = await save("writer", creation, key);
    expect(made.refused).toBeUndefined();
    expect(made.tasks).toHaveLength(25);
    expect(await save("writer", creation, key)).toEqual(made);
    expect(titled("Viele")).toBe(25);

    const changes = {
      tasks: made.tasks!.map(({ task, version }, index) => ({
        ...{ task, version, title: `Viele anders ${index}` },
        type: typed.type,
      })),
    };
    const next = randomUUID();
    const answer = await change("writer", "save_tasks", changes, next);
    expect(answer.isError, answer.text).toBe(false);
    expect(Buffer.byteLength(answer.text)).toBeLessThanOrEqual(1536);
    const saved = decode(split(answer.text).inside) as Saved;
    expect(saved.tasks!.map(({ version }) => version)).toEqual(
      Array.from({ length: 25 }, () => 2),
    );
    expect(await save("writer", changes, next)).toEqual(saved);
    expect(titled("Viele anders")).toBe(25);
    const first = await read(`/tasks/${made.tasks![0]!.task}`);
    expect(first).toMatchObject({ title: "Viele anders 0", version: 2 });
  });

  it("refuses one and does the others", async () => {
    const one = await newTask(project.open, "Einzeln eins");
    const two = await newTask(project.open, "Einzeln zwei");
    const saved = await save("writer", {
      tasks: [
        { task: one.id, version: 1, type: names.type.toUpperCase() },
        { task: two.id, version: 1, type: "Nie gehört" },
        { task: one.id, version: 1, priority: "high" },
        { task: "ZZZZ-999", version: 1, priority: "high" },
        { task: two.id, version: 1, status: typed.status },
      ],
    });
    expect(saved.tasks!.map(({ n }) => n)).toEqual([1, 5]);
    expect(saved.refused!.map(({ n, code }) => [n, code])).toEqual([
      [2, "invalid_request"],
      [3, "version_conflict"],
      [4, "not_found"],
    ]);
    expect(saved.refused![0]!.possibleValues).toContain(names.type);
    expect(saved.refused![1]!.currentVersion).toBe(2);
    expect((await read(`/tasks/${one.id}`)).type).toBe(typed.type);
  });

  it("keeps the place of each task when a name is found only later or no longer", async () => {
    const later = "Mcp Später";
    const tasks = {
      project: project.open,
      tasks: [
        { title: "Platz eins", type: later },
        { title: "Platz zwei", type: names.type },
      ],
    };
    const key = randomUUID();
    const first = await save("writer", tasks, key);
    expect(first.tasks!.map(({ n }) => n)).toEqual([2]);

    const types = `/workspaces/${ws.own}/catalogs/task-types`;
    await post(types, { name: later }, "owner");
    const renamed = await call("PATCH", `${types}/${typed.type}`, "owner", {
      name: "Mcp Anders",
      version: 1,
    });
    expect(renamed.status, await renamed.text()).toBe(200);

    const again = await save("writer", tasks, key);
    expect(again.tasks).toEqual(first.tasks);
    expect(again.refused!.map(({ n }) => n)).toEqual([1]);
    expect(titled("Platz")).toBe(1);
    const back = await call("PATCH", `${types}/${typed.type}`, "owner", {
      name: names.type,
      version: 2,
    });
    expect(back.status, await back.text()).toBe(200);
  });

  it("does the rest later when the limit of changes ends", async () => {
    const tasks = {
      project: project.open,
      tasks: Array.from({ length: 5 }, (_, index) => ({
        title: `Knapp ${index}`,
      })),
    };
    const key = randomUUID();
    const first = await save("limited", tasks, key);
    expect(first.tasks!.map(({ n }) => n)).toEqual([1, 2, 3]);
    expect(first.open).toEqual([4, 5]);
    expect(titled("Knapp")).toBe(3);

    const token = sql(
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.limited.hash}'`,
    );
    sql(
      `DELETE FROM app.rate_limit_counter WHERE key = 'token:${token}:changes'`,
    );
    const second = await save("limited", tasks, key);
    expect(second.tasks!.map(({ n }) => n)).toEqual([1, 2, 3, 4, 5]);
    expect(second.tasks!.slice(0, 3)).toEqual(first.tasks);
    expect(titled("Knapp")).toBe(5);
  });

  it("writes none of many entries when the limit of changes does not take them all", async () => {
    const write = () =>
      change("limited", "save_base_entries", {
        ...{ base: stock.base, table: stock.table },
        entries: Array.from({ length: 3 }, () => ({
          values: { [stock.name]: "Knapp" },
        })),
      });
    // Takes what the tests before have left of the limit.
    await write();
    const before = count("base_entry", `table_id = '${stock.table}'`);
    const { text, isError } = await write();
    expect(isError, text).toBe(true);
    expect(text).toMatch(/^Error rate_limited\./);
    expect(count("base_entry", `table_id = '${stock.table}'`)).toBe(before);
  });

  it("has the rights of the single calls", async () => {
    const input = (target: "open" | "secret") => ({
      project: project[target],
      tasks: [
        { title: "Recht neu" },
        { task: task[target].id, version: 1, title: "Recht anders" },
      ],
    });
    const codes = async (token: Token, target: "open" | "secret") =>
      (await save(token, input(target))).refused!.map(({ code }) => code);

    const reader = await change("reader", "save_tasks", input("open"));
    expect(reader.text).toMatch(/^Error token_rights\./);
    expect(await codes("viewer", "open")).toEqual(["forbidden", "forbidden"]);
    const commenter = await change("commenter", "save_tasks", input("open"));
    expect(commenter.text).toMatch(/^Error token_rights\./);
    expect(await codes("narrow", "secret")).toEqual(["not_found", "not_found"]);
    expect(titled("Recht")).toBe(0);
  });
});

describe("custom fields and labels", () => {
  type Made = {
    field: { id: string; version: number };
    options: { id: string; name: string }[];
  };
  const areas = Array.from({ length: 11 }, (_, index) => `Area ${index}`);
  let own = "";
  let readable = "";
  const fields = () => `workspace_id = '${ws.own}'`;
  const named = (name: string) =>
    count("field_definition", `${fields()} AND lower(name) = lower('${name}')`);
  const refused = async (token: Token, name: string, input: object) => {
    const { text, isError } = await change(token, name, input);
    expect(isError, text).toBe(true);
    return text;
  };

  beforeAll(async () => {
    admin(
      `UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.leaver}';`,
    );
    secure("owner", "leaver");
    own = await place("project", "Felder", "member");
    readable = await place("project", "Nur lesen");
    enter("project", readable, "leaver", "viewer");
  });

  it("creates a choice field with eleven options in one call, to be set at a task", async () => {
    const input = {
      project: own,
      name: "Area",
      type: "single_select",
      options: areas.map((name) => ({ name })),
    };
    const key = randomUUID();
    const made = (await changed(
      "boss",
      "save_field",
      input,
      key,
    )) as unknown as Made;
    expect(made.options.map(({ name }) => name)).toEqual(areas);
    expect(await changed("boss", "save_field", input, key)).toEqual(made);
    expect(named("Area")).toBe(1);
    expect(count("project_field", `definition_id = '${made.field.id}'`)).toBe(
      1,
    );
    expect(
      count(
        "field_definition",
        `id = '${made.field.id}' AND project_id = '${own}'`,
      ),
    ).toBe(1);

    const chosen = made.options[10]!.id;
    const task = await changed("writer", "create_task", {
      project: own,
      title: "Zugeordnet",
      customFields: { [made.field.id]: chosen },
    });
    expect((await read(`/tasks/${task.task!.id}`)).customFields).toMatchObject({
      [made.field.id]: chosen,
    });
  });

  it("names the field that there is instead of making a second one", async () => {
    const made = (await changed("boss", "save_field", {
      workspace: ws.own,
      name: "Bereich",
      type: "text",
    })) as unknown as Made;
    const again = {
      workspace: ws.own,
      name: " bereich ",
      type: "number",
    };
    const text = await refused("boss", "save_field", again);
    expect(text).toMatch(/^Error conflict\./);
    expect(text).toContain(made.field.id);

    await changed("boss", "save_field", {
      workspace: ws.own,
      field: made.field.id,
      version: made.field.version,
      archived: true,
    });
    expect(await refused("boss", "save_field", again)).toContain("archived");
    expect(
      await refused("boss", "save_field", {
        workspace: ws.own,
        field: made.field.id,
        version: made.field.version,
        name: "Alt",
      }),
    ).toMatch(/^Error version_conflict\./);
    expect(named("Bereich")).toBe(1);
  });

  it("adds a field of the workspace to a project, and changes its options", async () => {
    const made = (await changed("boss", "save_field", {
      workspace: ws.own,
      name: "Stufe",
      type: "multi_select",
      options: [{ name: "Eins", color: "red" }],
    })) as unknown as Made;
    const at = { workspace: ws.own, field: made.field.id };
    expect(count("project_field", `definition_id = '${made.field.id}'`)).toBe(
      0,
    );
    const bound = await changed("boss", "save_field", { ...at, project: own });
    expect(bound.added!.fieldId).toBe(made.field.id);

    const key = randomUUID();
    const more = { ...at, options: [{ name: "Zwei" }, { name: "Drei" }] };
    const added = await changed("boss", "save_field", more, key);
    expect(await changed("boss", "save_field", more, key)).toEqual(added);
    const options = () =>
      count("field_option", `definition_id = '${made.field.id}'`);
    expect(options()).toBe(3);

    await changed("boss", "save_field", {
      ...at,
      option: made.options[0]!.id,
      version: 1,
      name: "Erste",
      color: "blue",
      active: false,
    });
    const versions = await good("boss", "describe_workspace", {
      workspace: ws.own,
      versions: true,
    });
    expect(versions).toContain(`${made.options[0]!.id},Erste,false,2`);
  });

  it("creates a field of the workspace for one project with shared", async () => {
    const made = (await changed("boss", "save_field", {
      project: own,
      shared: true,
      name: "Geteilt",
      type: "text",
    })) as unknown as Made;
    expect(
      count(
        "field_definition",
        `id = '${made.field.id}' AND project_id IS NULL`,
      ),
    ).toBe(1);
    expect(
      count(
        "project_field",
        `definition_id = '${made.field.id}' AND project_id = '${own}'`,
      ),
    ).toBe(1);
  });

  it("leaves nothing behind when a part is refused", async () => {
    const input = {
      workspace: ws.own,
      name: "Halb",
      type: "single_select",
      options: [{ name: "Gleich" }, { name: "gleich" }],
    };
    expect(await refused("keeper", "save_field", input)).toMatch(
      /^Error invalid_request\./,
    );
    const options = [{ name: "A" }, { name: "B" }];
    // The field and its options are written before the project refuses.
    expect(
      await refused("keeper", "save_field", {
        ...{ ...input, options },
        project: readable,
        shared: true,
      }),
    ).toMatch(/^Error forbidden\./);
    expect(named("Halb")).toBe(0);
  });

  it("needs the rights of the single calls", async () => {
    const field = { workspace: ws.own, name: "Recht", type: "text" };
    const label = { workspace: ws.own, name: "Recht" };
    for (const [name, input] of [
      ["save_field", field],
      ["save_label", label],
    ] as const) {
      expect(await refused("reader", name, input)).toMatch(
        /^Error token_rights\./,
      );
      expect(await refused("writer", name, input)).toMatch(
        /^Error forbidden\./,
      );
      expect(await refused("unsecured", name, input)).toMatch(
        /^Error totp_required\./,
      );
    }
    // An editor of the project does not manage it.
    expect(
      await refused("writer", "save_field", {
        project: own,
        name: "Recht",
        type: "text",
      }),
    ).toMatch(/^Error forbidden\./);
    expect(named("Recht")).toBe(0);
    expect(count("label", `${fields()} AND name = 'Recht'`)).toBe(0);
  });

  it("tells nothing of a field of a hidden project", async () => {
    await post(`/workspaces/${ws.own}/fields`, {
      name: "Unsichtbar",
      type: "text",
      projectId: project.secret,
    });
    await changed("keeper", "save_field", {
      workspace: ws.own,
      name: "Unsichtbar",
      type: "text",
    });
    expect(named("Unsichtbar")).toBe(2);
  });

  it("creates and changes a label", async () => {
    const input = { workspace: ws.own, name: "Dringlich", color: "red" };
    const key = randomUUID();
    const made = await changed("boss", "save_label", input, key);
    expect(await changed("boss", "save_label", input, key)).toEqual(made);
    const id = String(made.label!.id);
    const double = await refused("boss", "save_label", {
      workspace: ws.own,
      name: "dringlich",
    });
    expect(double).toMatch(/^Error conflict\./);
    expect(double).toContain(id);

    const changedOne = await changed("boss", "save_label", {
      ...{ workspace: ws.own, label: id, version: made.label!.version },
      name: "Eilig",
      color: "blue",
      active: false,
    });
    expect(changedOne.label!.version).toBe(2);
    expect(
      await refused("boss", "save_label", {
        workspace: ws.own,
        name: "Eilig",
      }),
    ).toContain("deactivated");
    const plainAnswer = await good("boss", "describe_workspace", {
      workspace: ws.own,
    });
    expect(plainAnswer).toContain(`${id},Eilig,false`);
    expect(plainAnswer).not.toContain(`${id},Eilig,false,2`);
  });
});

describe("projects with lists of their own", () => {
  type Applied = {
    statuses: {
      listId: string;
      entries: { id: string; name: string; isDefaultDone: boolean }[];
    };
  };
  const catalogs = () => `/workspaces/${ws.own}/catalogs/statuses`;
  const appliedIn = (projectId: string) =>
    read<Applied>(`/projects/${projectId}/catalogs`);
  const statusOf = async ({ id }: Item) =>
    (await read<{ status: string }>(`/tasks/${id}`)).status;
  let first = "";
  let own = "";

  beforeAll(async () => {
    first = await place("project", "Erste Liste", "member");
    own = await place("project", "Eigene Liste", "member");
    // A copy of the list it used, with ids of its own, and another status for the checkbox.
    const list = await post(
      `${catalogs()}/lists`,
      { name: "Kampagne", projectId: own },
      "manager",
    );
    const live = await post<{ id: string; version: number }>(
      catalogs(),
      { name: "Live", category: "done", listId: list.id },
      "manager",
    );
    const answer = await call("PATCH", `${catalogs()}/${live.id}`, "manager", {
      version: live.version,
      isDefaultDone: true,
    });
    expect(answer.status).toBe(200);
  });

  it("set done in each by name and by the status of the checkbox", async () => {
    const tasks = [
      await newTask(first, "Liste eins"),
      await newTask(own, "Liste zwei"),
    ];
    const lists = [await appliedIn(first), await appliedIn(own)];
    const described = await good("writer", "describe_workspace", {
      workspace: ws.own,
    });
    expect(described).toMatch(new RegExp(`\\d,Kampagne,${own}`));

    const saved = await changed("writer", "save_tasks", {
      tasks: tasks.map(({ id }) => ({
        task: id,
        version: 1,
        status: "Erledigt",
      })),
    });
    expect(saved.refused).toBeUndefined();
    for (const [index, task] of tasks.entries()) {
      const named = lists[index]!.statuses.entries.find(
        ({ name }) => name === "Erledigt",
      )!;
      expect(await statusOf(task)).toBe(named.id);

      const checked = lists[index]!.statuses.entries.find(
        ({ isDefaultDone }) => isDefaultDone,
      )!;
      await changed("writer", "update_task", {
        task: task.id,
        version: 2,
        status: checked.id,
      });
      expect(await statusOf(task)).toBe(checked.id);
    }
    expect(lists[1]!.statuses.entries.find((s) => s.isDefaultDone)!.name).toBe(
      "Live",
    );
  });
});
