import { randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { mcpClient, messageOf, rpc, split } from "./mcp-client";
import {
  admin,
  enter,
  get,
  ids,
  place,
  post,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./ort-loeschen-daten";
import { waitFor } from "./stack";

// The tools of the MCP endpoint that find people, build subtasks and dependencies, and change the projects of a task.

type Spec = {
  of: Name;
  readOnly?: true;
  /** Reaches these projects alone. */
  isNarrow?: true;
  /** Nothing but the chat, which it writes in as an agent. */
  isChatOnly?: true;
};
const specs = {
  writer: { of: "member" },
  reader: { of: "member", readOnly: true },
  // Reads the project "ro" and nothing more.
  viewer: { of: "plain" },
  narrow: { of: "manager", isNarrow: true },
  guest: { of: "leaver" },
  chat: { of: "member", isChatOnly: true },
} satisfies Record<string, Spec>;
type Token = keyof typeof specs;
const tokens = Object.fromEntries(
  Object.keys(specs).map((name) => [name, createApiTokenValue()]),
) as Record<Token, ReturnType<typeof createApiTokenValue>>;
const { as, tool, good } = mcpClient(tokens);

type Item = { id: string; shortId: string; version: number };
type Full = Item & {
  parent: { id: string } | null;
  blockedBy: { id: string }[];
  projects: { id: string }[];
  assignee: string | null;
};
const project = {} as Record<
  "plan" | "from" | "shop" | "same" | "ro" | "secret" | "guest",
  string
>;

const change = (
  token: Token,
  name: string,
  input: object,
  idempotencyKey: string = randomUUID(),
) => tool(token, name, { ...input, idempotencyKey });
type Decoded = Record<string, unknown> & {
  task?: Record<string, unknown>;
  people?: { id: string; name: string; external?: boolean }[];
};
const inside = (text: string) => decode(split(text).inside) as Decoded;
async function changed(
  token: Token,
  name: string,
  input: object,
  key?: string,
) {
  const { text, isError } = await change(token, name, input, key);
  expect(isError, text).toBe(false);
  return inside(text);
}
async function refused(token: Token, name: string, input: object) {
  const { text, isError } = await change(token, name, input);
  expect(isError, text).toBe(true);
  return text.replace(/-[0-9a-f]{16}\b/g, "");
}
const full = (id: string) => get<Full>(`/tasks/${id}`);
const newTask = (projectId: string, title: string) =>
  post<Item>(`/projects/${projectId}/tasks`, { title });
const people = async (token: Token, name: string) => {
  const text = await good(token, "find_people", { workspace: ws.own, name });
  return text.includes("Nobody found.") ? [] : inside(text).people!;
};
const versionOf = async (id: string) => (await full(id)).version;

beforeAll(async () => {
  await setUp();
  project.plan = await place("project", "Vorhaben", "member", "plain");
  project.from = await place("project", "Herkunft", "member");
  project.shop = await place("project", "Laden", "member", "plain");
  project.same = await place("project", "Gleiche Runde", "member");
  project.ro = await place("project", "Nur lesen", "member");
  enter("project", project.ro, "plain", "viewer");
  project.secret = await place("project", "Geheim");
  project.guest = await place("project", "Mit Gast");
  admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.owner}', true);
UPDATE app.workspace_member SET role_id = ${role("guest")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.leaver}';
COMMIT;`);
  enter("project", project.guest, "leaver", "viewer");

  const agent = randomUUID();
  admin(`INSERT INTO app.agent (id, user_id, name) VALUES ('${agent}', '${ids.member}', 'Planer');
INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, read_only, workspace_ids, project_ids, projects_level, knowledge_level, bases_level, chat_level) VALUES
  ${(Object.entries(specs) as [Token, Spec][])
    .map(([name, { of, readOnly, isNarrow, isChatOnly }]) => {
      const reach = isChatOnly
        ? `'{${ws.own}}', '{}'`
        : isNarrow
          ? `'{}', ARRAY['${project.plan}']::uuid[]`
          : "NULL, NULL";
      const levels = isChatOnly
        ? "'none', 'none', 'none', 'write'"
        : "'manage', 'manage', 'manage', 'none'";
      return `('${ids[of]}', ${isChatOnly ? `'${agent}'` : "NULL"}, 'mcp ${name}', '${tokens[name].hash}', '${tokens[name].displayPrefix}', ${Boolean(readOnly || isChatOnly)}, ${reach}, ${levels})`;
    })
    .join(",")};`);
});
afterAll(tearDown);

describe("who gets which tool", () => {
  const WRITING = [
    "set_task_dependency",
    "set_task_parent",
    "set_task_project",
  ];
  it.each([
    ["writer", WRITING],
    ["reader", []],
    ["chat", []],
  ] as [Token, string[]][])(
    "a %s token finds people and changes: %s",
    async (token, writing) => {
      const { result } = messageOf(await rpc(as(token), "tools/list"));
      const names: string[] = result.tools.map(
        ({ name }: { name: string }) => name,
      );
      expect(names).toContain("find_people");
      expect(names.filter((name) => WRITING.includes(name)).sort()).toEqual(
        writing,
      );
    },
  );

  it("refuses a token that only reads", async () => {
    const task = await newTask(project.plan, "Nur lesen");
    for (const [name, input] of [
      ["set_task_parent", { task: task.id, version: 1, parent: null }],
      ["set_task_dependency", { task: task.id, waitsFor: task.id }],
      [
        "set_task_project",
        { action: "add", task: task.id, version: 1, project: project.shop },
      ],
    ] as const) {
      expect(await refused("reader", name, input), name).toMatch(
        /^Error token_rights\./,
      );
    }
  });
});

describe("finding people", () => {
  it("shows members their workspace, marked guests included", async () => {
    expect(await people("writer", "Konto plain")).toEqual([
      expect.objectContaining({ id: ids.plain, name: "Konto plain" }),
    ]);
    expect(await people("chat", "Konto plain")).toHaveLength(1);
    expect(await people("writer", "Konto leaver")).toEqual([
      expect.objectContaining({ id: ids.leaver, external: true }),
    ]);
    expect(await people("writer", "outsider")).toEqual([]);
  });

  it("hides from a guest and a restricted token who shares no place", async () => {
    expect(await people("guest", "Konto manager")).toHaveLength(1);
    expect(await people("guest", "Konto plain")).toEqual([]);
    expect(await people("narrow", "Konto leaver")).toEqual([]);
    expect(await people("narrow", "Konto plain")).toHaveLength(1);
    const hidden = await tool("writer", "find_people", { workspace: ws.other });
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toMatch(/^Error not_found\./);
  });

  it("mentions in the chat whom it found, who is told of it", async () => {
    // Who creates it is in it, and so is the agent of that account.
    const channel = await post(
      `/workspaces/${ws.own}/chat-channels`,
      { name: `Runde ${randomUUID().slice(0, 8)}`, kind: "open" },
      "member",
    );
    const [found] = await people("chat", "Konto plain");
    await changed("chat", "write_chat_message", {
      workspace: ws.own,
      channel: channel.id,
      text: `[@${found!.name}](qatlas-one:account/${found!.id}) Passt das?`,
    });
    // The worker tells.
    const told = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.notification WHERE account_id = '${ids.plain}' AND chat_channel_id = '${channel.id}'`,
        ),
      (count) => count === "1",
      60_000,
      500,
    );
    expect(told).toBe("1");
  }, 90_000);
});

describe("planning", () => {
  it("creates three subtasks, the second waiting for the first, assigned to the person it found", async () => {
    const parent = await newTask(project.plan, "Gartenfest");
    const [anna] = await people("writer", "Konto plain");
    const keys = [randomUUID(), randomUUID(), randomUUID()];
    const made: Record<string, unknown>[] = [];
    for (const [index, title] of ["Einladen", "Backen", "Aufbauen"].entries()) {
      const { task } = await changed(
        "writer",
        "create_task",
        { parent: parent.shortId, title, assignee: anna!.id },
        keys[index],
      );
      expect(task!.projects).toBe("Vorhaben");
      expect(task!.url).toContain(`/projekte/${project.plan}/`);
      made.push(task!);
    }
    const [first, second] = made as unknown as Item[];
    const key = randomUUID();
    const waits = { task: second!.shortId, waitsFor: first!.shortId };
    const answer = await changed("writer", "set_task_dependency", waits, key);
    expect(answer.blocked).toBe(true);

    // Repeating changes nothing once more.
    expect(await changed("writer", "set_task_dependency", waits, key)).toEqual(
      answer,
    );
    await changed(
      "writer",
      "create_task",
      { parent: parent.shortId, title: "Einladen", assignee: anna!.id },
      keys[0],
    );
    expect(
      sql(
        `SELECT count(*) FROM app.task_parent WHERE parent_id = '${parent.id}'`,
      ),
    ).toBe("3");
    expect(await full(second!.id)).toMatchObject({
      parent: { id: parent.id },
      blockedBy: [{ id: first!.id }],
      assignee: ids.plain,
    });
  });

  it("refuses rings and takes a task out again", async () => {
    const top = await newTask(project.plan, "Oben");
    const below = await newTask(project.plan, "Unten");
    const key = randomUUID();
    const under = { task: below.id, version: 1, parent: top.id };
    const { task } = await changed("writer", "set_task_parent", under, key);
    expect(await changed("writer", "set_task_parent", under, key)).toEqual({
      task,
    });
    expect(
      await refused("writer", "set_task_parent", {
        ...{ task: top.id, version: await versionOf(top.id) },
        parent: below.id,
      }),
    ).toMatch(/^Error conflict\./);
    expect(await refused("writer", "set_task_parent", under)).toMatch(
      /^Error version_conflict\./,
    );
    await changed("writer", "set_task_parent", {
      ...{ task: below.id, version: task!.version, parent: null },
    });
    expect((await full(below.id)).parent).toBeNull();

    await changed("writer", "set_task_dependency", {
      ...{ task: below.id, waitsFor: top.id },
    });
    expect(
      await refused("writer", "set_task_dependency", {
        ...{ task: top.id, waitsFor: below.id },
      }),
    ).toMatch(/^Error conflict\./);
    await changed("writer", "set_task_dependency", {
      ...{ task: below.id, waitsFor: top.id, waits: false },
    });
    expect((await full(below.id)).blockedBy).toEqual([]);
  });

  it("answers hidden tasks like unknown ones and refuses without the right", async () => {
    const open = await newTask(project.ro, "Sichtbar");
    const other = await newTask(project.ro, "Auch sichtbar");
    const secret = await newTask(project.secret, "Verdeckt");
    const inputs = (id: string): [string, object][] => [
      ["create_task", { parent: id, title: "x" }],
      ["set_task_parent", { task: id, version: 1, parent: null }],
      ["set_task_parent", { task: open.id, version: 1, parent: id }],
      ["set_task_dependency", { task: open.id, waitsFor: id }],
      ["set_task_dependency", { task: id, waitsFor: open.id }],
      [
        "set_task_project",
        { action: "add", task: id, version: 1, project: project.shop },
      ],
    ];
    const unknown = randomUUID();
    for (const [index, [name, input]] of inputs(secret.id).entries()) {
      const hidden = await refused("writer", name, input);
      expect(hidden, name).toMatch(/^Error not_found\./);
      expect(hidden, name).toBe(
        await refused("writer", name, inputs(unknown)[index]![1]),
      );
    }
    for (const [name, input] of [
      ["create_task", { parent: open.id, title: "x" }],
      ["set_task_parent", { task: open.id, version: 1, parent: other.id }],
      ["set_task_dependency", { task: open.id, waitsFor: other.id }],
    ] as const) {
      expect(await refused("viewer", name, input), name).toMatch(
        /^Error forbidden\./,
      );
    }
    expect(
      await refused("viewer", "set_task_project", {
        ...{ action: "add", task: open.id, version: 1 },
        project: project.shop,
      }),
    ).toMatch(/^Error (forbidden|not_found)\./);
    expect((await full(open.id)).projects).toHaveLength(1);
  });
});

describe("the projects of a task", () => {
  const projectsOf = async (id: string) =>
    (await full(id)).projects.map((one) => one.id).sort();

  it("adds and removes only once the user agreed to who sees it then", async () => {
    const task = await newTask(project.from, "Teilen");
    const add = {
      ...{ action: "add", task: task.id, version: 1 },
      project: project.shop,
    };
    const asked = await change("writer", "set_task_project", add);
    expect(asked.isError, asked.text).toBe(false);
    expect(asked.text).toContain("Konto plain");
    expect(asked.text).toContain("Nothing was changed.");
    expect(await projectsOf(task.id)).toEqual([project.from]);

    const key = randomUUID();
    const agreed = { ...add, confirmed: true };
    const done = await changed("writer", "set_task_project", agreed, key);
    expect(JSON.stringify(done.nowSeenBy)).toContain("Konto plain");
    const again = await changed("writer", "set_task_project", agreed, key);
    expect(again.task).toEqual(done.task);
    expect(await projectsOf(task.id)).toEqual(
      [project.from, project.shop].sort(),
    );

    const remove = {
      ...{ action: "remove", task: task.id, version: done.task!.version },
      project: project.shop,
    };
    expect((await change("writer", "set_task_project", remove)).text).toContain(
      "Nothing was changed.",
    );
    const removal = randomUUID();
    const without = { ...remove, confirmed: true };
    await changed("writer", "set_task_project", without, removal);
    await changed("writer", "set_task_project", without, removal);
    expect(await projectsOf(task.id)).toEqual([project.from]);
    expect(await refused("writer", "set_task_project", without)).toMatch(
      /^Error /,
    );
  });

  it("moves at once where nobody else is concerned, and once however often it is sent", async () => {
    const task = await newTask(project.from, "Verschieben");
    const move = {
      ...{ action: "move", task: task.id, version: 1 },
      project: project.from,
      to: project.same,
    };
    const key = randomUUID();
    const moved = await changed("writer", "set_task_project", move, key);
    expect(await changed("writer", "set_task_project", move, key)).toEqual(
      moved,
    );
    expect(await projectsOf(task.id)).toEqual([project.same]);

    const back = {
      ...{ action: "move", task: task.id, project: project.same },
      to: project.shop,
      version: moved.task!.version,
    };
    expect((await change("writer", "set_task_project", back)).text).toContain(
      "Konto plain",
    );
    expect(await projectsOf(task.id)).toEqual([project.same]);
  });
});
