import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  openClient,
  openTaskClient,
  type TestClient,
} from "@/collab/test-client";
import {
  COLLAB_CLOSE,
  collabTaskPath,
  type CollabMessage,
} from "@/lib/pages/collab-protocol";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Several people and an agent on the description of the same task: the people over the connections of
// the service collab, the agent over the API. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // edits the project main
  "ben", // edits the project main
  "agent", // manages both projects, over the API
  "reader", // reads the project main, without its history
  "guest", // edits only the project second
  "outsider", // member of the workspace, but of none of the projects
  "foreign", // manages a project of another workspace
  "stranger", // account without any workspace
  // Edit the project main, until each of them loses that in another way.
  "removed",
  "reduced",
  "grouped", // through a group
  "leaving",
  "locked",
  "expiring",
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessionIds = byName(() => randomUUID());
const sessions = byName(() => randomBytes(24).toString("hex"));
const token = createApiTokenValue();
const tokenName = `Nachtlauf ${run}`;
const ws = { own: randomUUID(), other: randomUUID() };
const projects = { main: randomUUID(), second: randomUUID() };
const foreignProject = randomUUID();
const type = randomUUID();
const group = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const wsList = `'${ws.own}', '${ws.other}'`;

let secret: string;
const cookieOf = (who: Name) => {
  const value = sessions[who];
  const signature = createHmac("sha256", secret).update(value).digest("base64");
  return `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
};
const origin = new URL(baseUrl).origin;

type Task = {
  id: string;
  description: string;
  descriptionRevision: number;
  version: number;
};
async function api<T>(
  method: string,
  path: string,
  body?: object,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      // No keep-alive, see oberflaeche-konten.test.ts.
      Connection: "close",
      ...(body && { "Content-Type": "application/json" }),
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json();
  expect(response.ok, JSON.stringify(answer)).toBe(true);
  return answer as T;
}
async function create(
  description: string,
  project = projects.main,
): Promise<string> {
  const path = `/projects/${project}/tasks`;
  return (await api<Task>("POST", path, { title: "Gemeinsam", description }))
    .id;
}
const read = (task: string) => api<Task>("GET", `/tasks/${task}`);
/** Changes the text as an agent, based on what is stored when it is called. */
async function write(task: string, change: (text: string) => string) {
  const { description, descriptionRevision } = await read(task);
  await api("PATCH", `/tasks/${task}`, {
    description: change(description),
    descriptionRevision,
  });
}
const append = (task: string, paragraph: string) =>
  write(task, (text) => `${text}\n\n${paragraph}`);
const share = async (task: string) =>
  api("PUT", `/tasks/${task}/projects/${projects.second}`, {
    version: (await read(task)).version,
  });
const leave = async (task: string, project: string) =>
  api("DELETE", `/tasks/${task}/projects/${project}`, undefined, {
    "If-Match": `"${(await read(task)).version}"`,
  });
const remove = async (task: string) =>
  api<{ version: number }>("DELETE", `/tasks/${task}`, undefined, {
    "If-Match": `"${(await read(task)).version}"`,
  });
const restore = (task: string) =>
  api("POST", `/tasks/${task}/restore`, {
    version: Number(
      psql("postgres", `SELECT version FROM app.task WHERE id = '${task}'`),
    ),
  });

const clients: TestClient[] = [];
const keep = <T extends TestClient>(client: T): T => {
  clients.push(client);
  return client;
};
const open = (task: string, headers: Record<string, string>, format?: string) =>
  keep(openTaskClient(baseUrl, task, { Origin: origin, ...headers }, format));
async function until(
  what: string,
  done: () => boolean | Promise<boolean>,
  seconds = 30,
) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
async function editing(task: string, who: Name) {
  const client = open(task, { Cookie: cookieOf(who) });
  await until(`${who} has the task open`, client.isSaved);
  return client;
}
/** Keeps everything the service sends, as bytes and as messages. */
async function watching(task: string, who: Name) {
  const client = open(task, { Cookie: cookieOf(who) });
  const raw: Buffer[] = [];
  const messages: CollabMessage[] = [];
  client.provider.on(
    "message",
    ({ message }: { message: { data: Uint8Array } }) =>
      raw.push(Buffer.from(message.data)),
  );
  client.provider.on("stateless", ({ payload }: { payload: string }) =>
    messages.push(JSON.parse(payload) as CollabMessage),
  );
  await until(`${who} has the task open`, client.isSaved);
  /** The names it knows now. */
  const known = () =>
    messages.reduce<string[]>((all, it) => {
      if (it.type !== "names") return all;
      const added = Object.values(it.names);
      return it.replace ? added : [...all, ...added];
    }, []);
  const agent = () => messages.filter((it) => it.type === "agent");
  const sent = () => Buffer.concat(raw).toString("utf8");
  return { ...client, known, agent, sent };
}
const xmlOf = ({ provider }: Pick<TestClient, "provider">) =>
  provider.document.getXmlFragment(FRAGMENT).toString();
/** The text of all blocks, without their IDs. */
const all = (client: Pick<TestClient, "provider">) =>
  xmlOf(client).replace(/<[^>]*>/g, " ");
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** Runs SQL as the runtime role, for an account that acts in person or for none. */
const acting = (who: Name | null, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null\n${statement}\nCOMMIT;`,
  );

beforeAll(() => {
  secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const members = names.filter((n) => n !== "foreign" && n !== "stranger");
  const at = (
    project: string,
    n: Name,
    key: string,
    workspace: string = ws.own,
  ) =>
    `('${project}', '${workspace}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-aufgemeinsam-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${sessionIds[n]}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Aufgem 1 ${run}'), ('${ws.other}', 'Aufgem 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${members.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.foreign}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.main}', '${ws.own}', 'Main'), ('${projects.second}', '${ws.own}', 'Second'),
  ('${foreignProject}', '${ws.other}', 'Foreign');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(projects.main, "agent", "manager"),
    at(projects.second, "agent", "manager"),
    at(projects.main, "reader", "viewer"),
    at(projects.second, "guest", "editor"),
    at(foreignProject, "foreign", "manager", ws.other),
    ...(
      [
        "anna",
        "ben",
        "removed",
        "reduced",
        "leaving",
        "locked",
        "expiring",
      ] as const
    ).map((n) => at(projects.main, n, "editor")),
  ].join(",")};
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'G');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${projects.main}', '${ws.own}', 'project', '${group}', ${role("project_editor")});
INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  VALUES ('${group}', '${ws.own}', '${ids.grouped}');
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.agent}', '${tokenName}', '${token.hash}', 'x');`,
  );
  expect(out).not.toContain("ERROR");
});

afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (
  SELECT id::text FROM app.task WHERE workspace_id IN (${wsList})
  UNION ALL SELECT id::text FROM app.page WHERE workspace_id IN (${wsList}));
DELETE FROM app.workspace WHERE id IN (${wsList});
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).toBe("");
});

describe("a description that several have open", () => {
  it("keeps what two people and an agent write at the same time", async () => {
    const task = await create("Start\n=====\n\n* bleibt\n\n<b>roh</b>");
    const { version } = await read(task);
    const [anna, ben, reader] = await Promise.all([
      editing(task, "anna"),
      editing(task, "ben"),
      editing(task, "reader"),
    ]);
    const type = async ({ text }: TestClient, letter: string) => {
      for (let n = 0; n < 30; n++) {
        text.insert(text.length, letter);
        await pause(20);
      }
    };
    const agent = async () => {
      for (let n = 0; n < 4; n++) await append(task, `Absatz ${n}`);
    };
    await Promise.all([type(anna, "x"), type(ben, "y"), agent()]);
    const isComplete = (text: string) =>
      text.split("x").length === 31 &&
      text.split("y").length === 31 &&
      [0, 1, 2, 3].every((n) => text.split(`Absatz ${n}`).length === 2);
    await until("everybody has everything", () =>
      [anna, ben, reader].every((client) => isComplete(all(client))),
    );
    await until("it is all saved", () => anna.isSaved() && ben.isSaved());
    expect(new Set([anna, ben, reader].map(xmlOf)).size).toBe(1);

    const after = await read(task);
    expect(isComplete(after.description)).toBe(true);
    // What nobody touched is as it was written, and the version of the task stays.
    expect(after.description).toMatch(
      /^Start[xy]{60}\n=====\n\n\* bleibt\n\n<b>roh<\/b>\n\nAbsatz 0\n/,
    );
    expect(after.version).toBe(version);
    // In the log each change has the name of who made it, without a gap.
    expect(
      psql(
        "postgres",
        `SELECT count(DISTINCT c.created_by) || ' ' || (count(*) = max(h.revision))
  FROM app.task_description_change c JOIN app.task_description_head h USING (task_id) WHERE c.task_id = '${task}'`,
      ),
    ).toBe("3 true");
  });

  it("takes nothing from who may only read", async () => {
    const task = await create("Text");
    const [reader, anna] = await Promise.all([
      editing(task, "reader"),
      editing(task, "anna"),
    ]);
    expect(reader.provider.authorizedScope).toBe("readonly");
    reader.text.insert(0, "q");
    anna.text.insert(4, "!");
    await until("the change of anna arrives", () =>
      all(reader).includes("Text!"),
    );
    // The same change once more, as a part of the whole document.
    reader.socket.webSocket!.close();
    await until("the reader is back", () => reader.closed.length > 0);
    await until("the reader has the task", () => reader.provider.isSynced);
    expect(reader.provider.hasUnsyncedChanges).toBe(true);
    expect((await read(task)).description).toBe("Text!");
    expect(all(anna)).not.toContain("q");
  });

  it("gives nobody the Markdown or what is gone, whoever opens it first", async () => {
    const task = await create("GEHEIM bleibt");
    await write(task, () => "ANDERS bleibt");
    const anna = await editing(task, "anna");
    anna.text.delete(0, "ANDERS ".length);
    await until("it is saved", anna.isSaved);
    anna.destroy();
    // The service has nothing of it in memory now, and reads the log for somebody who may not.
    await pause(500);
    const reader = await watching(task, "reader");
    expect(all(reader).trim()).toBe("bleibt");
    await append(task, "neu");
    await until("the change arrives", () => all(reader).includes("neu"));
    for (const text of ["GEHEIM", "ANDERS", "markdown"]) {
      expect(reader.sent(), text).not.toContain(text);
    }
  });

  it("ends a connection that writes what a description cannot have", async () => {
    const task = await create("Text");
    const target = await create("fremd", projects.second);
    const paragraph = (id: string, content?: object[]) => ({
      type: "paragraph",
      attrs: { id },
      ...(content && { content }),
    });
    const add = (block: object) => (doc: Y.Doc) =>
      doc.getXmlFragment(FRAGMENT).insert(0, createTypes([block]));
    for (const [change, close] of [
      [
        add({
          type: "callout",
          attrs: { id: "aaaaaaaaaaaa", kind: "note" },
          content: [paragraph("bbbbbbbbbbbb")],
        }),
        COLLAB_CLOSE.invalidChange,
      ],
      [
        (doc: Y.Doc) => doc.getMap("markdown").set("text", "falsch"),
        COLLAB_CLOSE.invalidChange,
      ],
      [
        // Anna sees nothing of the second project.
        add(
          paragraph("cccccccccccc", [
            { type: "reference", attrs: { kind: "task", target } },
          ]),
        ),
        COLLAB_CLOSE.unknownTarget,
      ],
      [
        (doc: Y.Doc) =>
          (
            (doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(
              0,
            ) as unknown as Y.XmlText
          ).insert(0, "x".repeat(100_001)),
        COLLAB_CLOSE.pageTooLarge,
      ],
    ] as const) {
      const anna = await editing(task, "anna");
      change(anna.provider.document);
      await until("the connection ends", () => anna.closed.length > 0);
      expect(anna.closed).toEqual([close]);
      expect((await read(task)).description).toBe("Text");
    }
  });
});

describe("who may open a description", () => {
  it("lets in only members of a project of the task", async () => {
    const task = await create("Text");
    const refused = async (
      headers: Record<string, string>,
      close: object,
      format?: string,
      id = task,
    ) => {
      const client = open(id, headers, format);
      await until("it is refused", () => client.closed.length > 0);
      expect(client.closed).toEqual([close]);
      expect(xmlOf(client)).toBe("");
    };
    const Cookie = cookieOf("anna");
    for (const who of ["guest", "outsider", "foreign", "stranger"] as const) {
      await refused({ Cookie: cookieOf(who) }, COLLAB_CLOSE.notFound);
    }
    await refused({ Cookie }, COLLAB_CLOSE.notFound, undefined, randomUUID());
    await refused({}, COLLAB_CLOSE.unauthenticated);
    const Authorization = `Bearer ${token.token}`;
    await refused({ Authorization }, COLLAB_CLOSE.unauthenticated);
    await refused({ Cookie }, COLLAB_CLOSE.format, "0");

    const url = baseUrl.replace(/^http/, "ws") + collabTaskPath(task);
    const socket = new WebSocket(url, {
      headers: { Cookie, Origin: "https://other.test" },
    } as never);
    const answer = await new Promise((done) => {
      socket.onopen = () => done("open");
      socket.onerror = () => done("refused");
    });
    expect(answer).toBe("refused");
  });

  it("never takes a page for a task or a task for a page", async () => {
    const task = await create("Text");
    const page = await api<{ id: string }>(
      "POST",
      `/projects/${projects.main}/pages`,
      { title: "Seite", type, content: "Inhalt der Seite" },
    );
    const headers = { Origin: origin, Cookie: cookieOf("anna") };
    for (const client of [
      keep(openClient(baseUrl, task, headers)),
      keep(openTaskClient(baseUrl, page.id, headers)),
    ]) {
      await until("it is refused", () => client.closed.length > 0);
      expect(client.closed).toEqual([COLLAB_CLOSE.notFound]);
      expect(xmlOf(client)).toBe("");
    }
  });

  it("is what the functions of the database answer as well", async () => {
    const task = await create("Text");
    // With a log, which only who may edit can read otherwise.
    await append(task, "mehr");
    const sees = (who: Name | null) =>
      acting(
        who,
        `SELECT count(*) || ' ' || coalesce(max(cardinality(updates)), 0) FROM app.live_task_description('${task}', NULL);`,
      );
    for (const who of ["anna", "ben", "reader"] as const) {
      expect(sees(who), who).toBe("1 2");
    }
    for (const who of ["guest", "outsider", "foreign", "stranger"] as const) {
      expect(sees(who), who).toBe("0 0");
    }
    expect(sees(null)).toBe("0 0");
    expect(
      acting(
        "reader",
        `SELECT count(*) FROM app.task_description_change WHERE task_id = '${task}';`,
      ),
    ).toBe("0");

    const asked = [
      "anna",
      "ben",
      "reader",
      "guest",
      "outsider",
      "foreign",
      "stranger",
    ] as const;
    const list = (of: Record<Name, string>) =>
      `ARRAY[${asked.map((n) => `'${of[n]}'`).join(",")}]::uuid[]`;
    const rights = () =>
      acting(
        null,
        `SELECT string_agg(concat(signed_in::int, may_view::int, may_edit::int, may_history::int), ' ')
  FROM app.live_task_access(${list(sessionIds)}, ${list(ids)}, ARRAY[${asked.map(() => `'${task}'`).join(",")}]::uuid[]);`,
      );
    expect(rights()).toBe("1111 1111 1100 1000 1000 1000 1000");
    await share(task);
    expect(rights()).toBe("1111 1111 1100 1111 1000 1000 1000");
    await remove(task);
    expect(rights()).toBe("1100 1100 1100 1100 1000 1000 1000");
    expect(sees("anna")).toBe("0 0");
    // The session of one account does not count for another one.
    expect(
      acting(
        null,
        `SELECT signed_in FROM app.live_task_access(ARRAY['${sessionIds.ben}']::uuid[], ARRAY['${ids.anna}']::uuid[], ARRAY['${task}']::uuid[]);`,
      ),
    ).toBe("f");
  });
});

describe("a right that ends while the description is open", () => {
  it.each([
    [
      "removed",
      "membership in the workspace",
      `DELETE FROM app.workspace_member WHERE user_id = '${ids.removed}'`,
      COLLAB_CLOSE.notFound,
    ],
    [
      "grouped",
      "membership in the group",
      `DELETE FROM app.account_group_member WHERE user_id = '${ids.grouped}'`,
      COLLAB_CLOSE.notFound,
    ],
    [
      "leaving",
      "session",
      `DELETE FROM app.auth_session WHERE user_id = '${ids.leaving}'`,
      COLLAB_CLOSE.unauthenticated,
    ],
    [
      // As app.lock_account does it.
      "locked",
      "account",
      `WITH ended AS (DELETE FROM app.auth_session WHERE user_id = '${ids.locked}')
UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.locked}'`,
      COLLAB_CLOSE.unauthenticated,
    ],
  ] as const)("ends the connection of %s with the %s", async (...way) => {
    const [who, , sql, close] = way;
    const task = await create("Text");
    const [client, anna] = await Promise.all([
      editing(task, who),
      editing(task, "anna"),
    ]);
    psql("postgres", sql);
    await until("the connection ends", () => client.closed.length > 0, 1);
    expect(client.closed).toEqual([close]);
    await append(task, "Absatz vom Agenten");
    await until("others go on", () => all(anna).includes("Agenten"));
    expect(all(client)).not.toContain("Agenten");
    expect(anna.closed).toEqual([]);
  });

  it("leaves reading to who may no longer edit", async () => {
    const task = await create("Text");
    const [reduced, anna] = await Promise.all([
      editing(task, "reduced"),
      editing(task, "anna"),
    ]);
    const { provider } = reduced;
    expect(provider.authorizedScope).toBe("read-write");
    psql(
      "postgres",
      `UPDATE app.place_member SET role_id = ${role("project_viewer")} WHERE user_id = '${ids.reduced}'`,
    );
    await until(
      "it only reads",
      () => provider.authorizedScope === "readonly",
      1,
    );
    reduced.text.insert(0, "q");
    anna.text.insert(4, "!");
    await until("the change of anna arrives", () =>
      all(reduced).includes("Text!"),
    );
    expect((await read(task)).description).toBe("Text!");
    expect(reduced.closed).toEqual([]);
  });

  it("ends the connection of who saw the task only in the project it leaves", async () => {
    const task = await create("Text");
    await share(task);
    const [guest, anna] = await Promise.all([
      editing(task, "guest"),
      editing(task, "anna"),
    ]);
    guest.text.insert(4, "!");
    await until("the guest may edit", () => all(anna).includes("Text!"));
    await leave(task, projects.second);
    await until("the connection ends", () => guest.closed.length > 0, 1);
    expect(guest.closed).toEqual([COLLAB_CLOSE.notFound]);
    await append(task, "Absatz vom Agenten");
    await until("others go on", () => all(anna).includes("Agenten"));
    expect(all(guest)).not.toContain("Agenten");
    expect(anna.closed).toEqual([]);
    const again = open(task, { Cookie: cookieOf("guest") });
    await until("it stays that way", () => again.closed.length > 0);
    expect(again.closed).toEqual([COLLAB_CLOSE.notFound]);
  });

  // The one way without a trigger.
  it("ends the connection of a session that expires", async () => {
    const task = await create("Text");
    const client = await editing(task, "expiring");
    psql(
      "postgres",
      `UPDATE app.auth_session SET expires_at = now() - interval '1 second' WHERE user_id = '${ids.expiring}'`,
    );
    await until("the connection ends", () => client.closed.length > 0);
    expect(client.closed).toEqual([COLLAB_CLOSE.unauthenticated]);
  });
});

describe("a task that is deleted while its description is open", () => {
  it("can only be read until it is back, and what was typed stays", async () => {
    const task = await create("Text");
    const [anna, reader] = await Promise.all([
      editing(task, "anna"),
      editing(task, "reader"),
    ]);
    await remove(task);
    await until(
      "it only reads",
      () => anna.provider.authorizedScope === "readonly",
      1,
    );
    anna.text.insert(4, " von Anna");
    await pause(1_000);
    expect(anna.provider.hasUnsyncedChanges).toBe(true);
    expect(anna.text.toString()).toBe("Text von Anna");
    expect(all(reader)).not.toContain("Anna");
    expect([...anna.closed, ...reader.closed]).toEqual([]);
    const late = open(task, { Cookie: cookieOf("ben") });
    await until("nobody else gets in", () => late.closed.length > 0);
    expect(late.closed).toEqual([COLLAB_CLOSE.notFound]);

    await restore(task);
    expect((await read(task)).description).toBe("Text");
    await until(
      "it can be written again",
      () => anna.provider.authorizedScope === "read-write",
      1,
    );
    expect(reader.provider.authorizedScope).toBe("readonly");
    anna.provider.forceSync();
    await until("it is saved", anna.isSaved);
    await until("the reader has it", () => all(reader).includes("von Anna"));
    expect((await read(task)).description).toBe("Text von Anna");
  });

  it("refuses what is typed at that very moment", async () => {
    const task = await create("Text");
    const anna = await editing(task, "anna");
    let typed = 0;
    const isReadOnly = () => anna.provider.authorizedScope === "readonly";
    const typing = (async () => {
      while (!isReadOnly() && anna.closed.length === 0 && typed < 2_000) {
        anna.text.insert(anna.text.length, "x");
        typed++;
        await pause(10);
      }
    })();
    await remove(task);
    await typing;
    anna.text.insert(anna.text.length, "x");
    await pause(500);
    expect(isReadOnly()).toBe(true);
    expect(anna.closed).toEqual([]);
    expect(anna.text.toString()).toBe(`Text${"x".repeat(typed + 1)}`);
    expect(anna.provider.hasUnsyncedChanges).toBe(true);
  });

  it("ends the connection when the task is deleted for good", async () => {
    const task = await create("Text");
    const anna = await editing(task, "anna");
    await remove(task);
    await until(
      "it only reads",
      () => anna.provider.authorizedScope === "readonly",
    );
    psql("postgres", `DELETE FROM app.task WHERE id = '${task}'`);
    await until("the connection ends", () => anna.closed.length > 0, 1);
    expect(anna.closed).toEqual([COLLAB_CLOSE.notFound]);
  });
});

describe("who is on an open description", () => {
  it("is named only to who may see the history in one of its projects", async () => {
    const task = await create("Text");
    await share(task);
    const restrict = (access: string) =>
      psql(
        "postgres",
        `UPDATE app.project SET history_access = '${access}' WHERE id = '${projects.second}'`,
      );
    restrict("managers");
    const anna = await watching(task, "anna");
    const reader = await watching(task, "reader");
    const guest = await watching(task, "guest");
    await until("anna has the names", () => anna.known().length === 2);
    expect(anna.known().toSorted()).toEqual(["Name guest", "Name reader"]);
    await append(task, "Absatz vom Agenten");
    await until("all are told of the agent", () =>
      [anna, reader, guest].every((it) => it.agent().length > 0),
    );
    expect(anna.agent()[0]).toMatchObject({
      by: { tokenName, name: "Name agent" },
    });
    for (const client of [reader, guest]) {
      expect(client.agent()[0]).toMatchObject({ by: null });
      for (const it of [...Object.values(ids), tokenName, "Name "]) {
        expect(client.sent()).not.toContain(it);
      }
    }

    restrict("editors");
    await until("the guest has them now", () => guest.known().length === 2);
    restrict("managers");
    await until("and forgets them", () => guest.known().length === 0, 1);
    // In the trash nobody sees the history of a task.
    await remove(task);
    await until("anna forgets them", () => anna.known().length === 0, 1);
    expect(reader.known()).toEqual([]);
  });
});
