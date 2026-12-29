import { randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { mcpClient, split } from "./mcp-client";
import {
  admin,
  enter,
  get,
  ids,
  newPlace,
  place,
  post,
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
} satisfies Record<string, Spec>;
type Token = keyof typeof specs;
const tokens = Object.fromEntries(
  Object.keys(specs).map((name) => [name, createApiTokenValue()]),
) as Record<Token, ReturnType<typeof createApiTokenValue>>;
const { tool, good } = mcpClient(tokens);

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

  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids, projects_level, knowledge_level, bases_level) VALUES
  ${(Object.entries(specs) as [Token, Spec][])
    .map(
      ([name, { of, readOnly, isNarrow, isCommenter }]) =>
        `('${ids[of]}', 'mcp ${name}', '${tokens[name].hash}', '${tokens[name].displayPrefix}', ${readOnly ?? false}, ${isNarrow ? `'{}', ARRAY['${project.open}']::uuid[]` : "NULL, NULL"}, ${isCommenter ? "'comment', 'none', 'none'" : "'manage', 'manage', 'manage'"})`,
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
      expect(text, name).toMatch(/^Error token_read_only\./);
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
      expect(text, name).toMatch(
        name.endsWith("base_entry")
          ? /^Error not_found\./
          : /^Error forbidden\./,
      );
    }
    expect(
      (await tool("commenter", "describe_base", { base: stock.base })).text,
    ).toMatch(/^Error not_found\./);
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
    expect(inTeamspace.page!.id).toEqual(expect.any(String));
  });

  it("of an entry happens once and refuses a stale version", async () => {
    const table = { base: stock.base, table: stock.table };
    const made = await twice("create_base_entry", {
      ...table,
      values: { [stock.name]: "Latte" },
    });
    const id = String(made.entry!.id);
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
