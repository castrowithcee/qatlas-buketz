import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Descriptions of tasks written by several at once: joined, saved as versions in bundles and kept
// from everybody without the right. People write with a session, agents with a token. Everything is
// created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // manages the projects, so edits them
  "reader", // reads the project
  "leaver", // edits the project until a test takes that away
  "outsider", // manages a project in another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const agentToken = createApiTokenValue(); // of the editor
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
// A project of its own for the next task and one for the webhook, so that nothing else counts there.
const projects = {
  main: randomUUID(),
  queue: randomUUID(),
  hooked: randomUUID(),
};
const foreign = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const wsList = `'${ws.own}', '${ws.other}'`;
const origin = new URL(baseUrl).origin;

type Who = Name | "agent";
type Task = {
  id: string;
  title: string;
  description: string;
  descriptionRevision: number;
  status: string;
  version: number;
};
type Actor = {
  type: string;
  tokenName: string | null;
  account: { id: string; name: string };
};
type Version = {
  number: number;
  title: string;
  description: string;
  actors: Actor[];
};
type Entry = { field: string; oldValue: unknown; newValue: unknown };

const person: Actor = {
  type: "account",
  tokenName: null,
  account: { id: ids.editor, name: "Name editor" },
};
const agent: Actor = {
  type: "agent",
  tokenName: `Agent ${run}`,
  account: person.account,
};

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Who = "editor",
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      ...(who === "agent"
        ? { Authorization: `Bearer ${agentToken.token}` }
        : { Cookie: cookies[who], Origin: origin }),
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
const path = ({ id }: { id: string }) => `/api/v1/tasks/${id}`;
const create = async (
  description: string,
  more: object = {},
  project = projects.main,
) =>
  ok<Task>(
    await send("POST", `/api/v1/projects/${project}/tasks`, "editor", {
      title: "Aufgabe",
      description,
      ...more,
    }),
    201,
  );
const read = async (task: Task, who?: Who) =>
  ok<Task>(await send("GET", path(task), who));
const listed = async (task: Task) =>
  (
    await ok<{ data: Task[] }>(
      await send(
        "GET",
        `/api/v1/projects/${projects.main}/tasks?fields=id,description,descriptionRevision&limit=100`,
      ),
    )
  ).data.find(({ id }) => id === task.id)!;
/** A change of the description that names the revision it was made from. */
const patch = (task: Task, description: string, who?: Who) =>
  send("PATCH", path(task), who, {
    description,
    descriptionRevision: task.descriptionRevision,
  });
const write = async (task: Task, description: string, who?: Who) =>
  ok<Task>(await patch(task, description, who));
const change = async (task: Task, body: object, who?: Who) =>
  ok<Task>(
    await send("PATCH", path(task), who, { version: task.version, ...body }),
  );
const versions = async (task: Task) =>
  (
    await ok<{ data: Version[] }>(
      await send(
        "GET",
        `${path(task)}/versions?fields=number,title,description,actors&limit=100`,
      ),
    )
  ).data;
const told = async (task: Task) =>
  (await versions(task)).map(({ description, actors }) => [
    description,
    actors,
  ]);
const descriptionHistory = async (task: Task) =>
  (
    await ok<{ data: Entry[] }>(
      await send("GET", `${path(task)}/history?limit=100`),
    )
  ).data.filter(({ field }) => field === "description");

const sql = (text: string) => psql("postgres", text);
const versionCount = (task: Task) =>
  sql(`SELECT count(*) FROM app.task_version WHERE task_id = '${task.id}'`);
const logged = (task: Task) =>
  sql(
    `SELECT coalesce(string_agg(revision::text, ',' ORDER BY revision), '') FROM app.task_description_change WHERE task_id = '${task.id}'`,
  );
const checkpoints = (task: Task) =>
  sql(
    `SELECT coalesce(string_agg(revision::text, ',' ORDER BY revision), '') FROM app.task_description_state WHERE task_id = '${task.id}'`,
  );
type JobType = "task_version" | "task_description";
const jobOf = (task: Task, type: JobType) =>
  `type = '${type}' AND key = '${task.id}'`;
/** Lets the waiting job of the task run now and waits for it. */
async function rest(task: Task, type: JobType) {
  sql(`UPDATE app.job SET run_at = now() WHERE ${jobOf(task, type)}`);
  expect(
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE ${jobOf(task, type)} AND status <> 'done'`,
        ),
      (left) => left === "0",
      30_000,
      500,
    ),
  ).toBe("0");
}
const delay = (task: Task) =>
  sql(
    `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE ${jobOf(task, "task_description")}`,
  );
const age = (task: Task, upTo: number, hours = 26) =>
  sql(
    `UPDATE app.task_description_change SET created_at = now() - interval '${hours} hours' WHERE task_id = '${task.id}' AND revision <= ${upTo}`,
  );

/** Runs SQL as the runtime role for an account that acts in person. */
const acting = (who: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null\n${statement}\nCOMMIT;`,
  );

beforeAll(() => {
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
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (project: string, n: Name, key: string, workspace = ws.own) =>
    `('${project}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-gemeinsam-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Gem 1 ${run}'), ('${ws.other}', 'Gem 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.editor}', ${role("member")}), ('${ws.own}', '${ids.reader}', ${role("member")}),
  ('${ws.own}', '${ids.leaver}', ${role("member")}), ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${Object.entries(projects)
    .map(([n, id]) => `('${id}', '${ws.own}', '${n}')`)
    .join(",")}, ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    ...Object.values(projects).map((id) => at(id, "editor", "project_manager")),
    at(projects.main, "reader", "project_viewer"),
    at(projects.main, "leaver", "project_editor"),
    at(foreign, "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.editor}', 'Agent ${run}', '${agentToken.hash}', '${agentToken.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE type IN ('task_version', 'task_description')
   AND payload ->> 'taskId' IN (SELECT id::text FROM app.task WHERE workspace_id IN (${wsList}));
DELETE FROM app.job WHERE type = 'webhooks.deliver'
   AND payload ->> 'webhookId' IN (SELECT id::text FROM app.webhook WHERE workspace_id IN (${wsList}));
DELETE FROM app.workspace WHERE id IN (${wsList});
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("writing at the same time", () => {
  it("keeps the changes of two writers in different paragraphs", async () => {
    const task = await create("eins\n\nzwei");
    await write(task, "eins A\n\nzwei");
    const joined = await write(task, "eins\n\nzwei B", "agent");
    expect(joined).toMatchObject({
      description: "eins A\n\nzwei B",
      descriptionRevision: 2,
      // A description with its revision leaves the version.
      version: task.version,
    });
  });

  it("lets the status change while somebody else writes", async () => {
    const task = await create("Text");
    const writing = await write(task, "Text weiter");
    const status = sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND active AND category <> 'open' LIMIT 1`,
    );
    const moved = await change(task, { status }, "agent");
    expect(moved.version).toBe(task.version + 1);
    expect(await write(writing, "Text noch weiter")).toMatchObject({
      description: "Text noch weiter",
      status,
      version: moved.version,
    });
  });

  it("takes a call with version and description on the current state as before", async () => {
    const task = await create("alt");
    const changed = await change(task, { description: "neu" }, "agent");
    expect(changed).toMatchObject({
      description: "neu",
      version: task.version + 1,
    });
    expect(await listed(task)).toMatchObject({
      description: "neu",
      descriptionRevision: changed.descriptionRevision,
    });
  });

  it("keeps what another wrote when an old call follows the new way", async () => {
    const task = await create("erster Absatz\n\nzweiter Absatz");
    await write(task, "ganz anders geschrieben vom Ersten\n\nzweiter Absatz");
    const changed = await change(
      task,
      { description: "erster Absatz\n\nzweiter Absatz, ergänzt" },
      "agent",
    );
    expect(changed).toMatchObject({
      description:
        "ganz anders geschrieben vom Ersten\n\nzweiter Absatz, ergänzt",
      version: task.version + 1,
    });
  });

  it("keeps raw HTML and a table character for character", async () => {
    const text =
      '<div class="x">\n  <b>roh</b>\n</div>\n\n<!-- Kommentar -->\n\nName|Wert\n-|:-:\nEINS|1\n a  |  **b**\nZWEI |3|\n\nText __fett__ und _kursiv_\n';
    const task = await create(text);
    const first = await write(task, text.replace("EINS", "1111"));
    expect(first.description).toBe(text.replace("EINS", "1111"));
    // From the same revision, so it is joined with the first one.
    const second = await write(task, text.replace("ZWEI", "2222"), "agent");
    expect(second.description).toBe(
      text.replace("EINS", "1111").replace("ZWEI", "2222"),
    );
  });

  it("refuses to remove what others changed, an expired base and an unknown one", async () => {
    const task = await create("a\n\nb");
    const first = await write(task, "a\n\nb 2");
    const conflict = await refusal(
      await patch(task, "a\n\n# b"),
      409,
      "block_conflict",
    );
    expect(conflict.current).toMatchObject({
      description: "a\n\nb 2",
      descriptionRevision: first.descriptionRevision,
    });

    const second = await write(first, "a 2\n\nb 2");
    age(task, second.descriptionRevision, 25);
    const expired = await refusal(
      await patch(first, "a\n\nb 3"),
      409,
      "revision_expired",
    );
    expect(expired.current).toMatchObject({
      description: "a 2\n\nb 2",
      descriptionRevision: second.descriptionRevision,
    });

    const unknown = await refusal(
      await patch({ ...second, descriptionRevision: 99 }, "x"),
      400,
      "invalid_request",
    );
    expect(unknown.field).toBe("descriptionRevision");
    expect(await read(task)).toMatchObject({
      description: "a 2\n\nb 2",
      version: task.version,
    });
  });

  it("writes in a batch, also from the result of an operation before", async () => {
    const task = await create("a\n\nb");
    const operation = (description: string, descriptionRevision: number) => ({
      method: "PATCH",
      path: path(task),
      body: { description, descriptionRevision },
    });
    const batch = async (...operations: object[]) =>
      (
        await ok<{
          results: {
            status: number;
            body: Task & { error?: { code: string } };
          }[];
        }>(
          await send("POST", "/api/v1/batch", "agent", {
            operations: [{ atomic: true, operations }],
          }),
        )
      ).results;
    const done = await batch(
      operation("a 2\n\nb", 0),
      operation("a 2\n\nb 2", 1),
    );
    expect(done.map(({ status }) => status)).toEqual([200, 200]);
    expect(done[1]!.body).toMatchObject({
      description: "a 2\n\nb 2",
      descriptionRevision: 2,
      version: task.version,
    });
    const refused = await batch(
      operation("a 3\n\nb 2", 2),
      operation("a\n\n# b", 0),
    );
    expect(refused[1]!.body.error?.code).toBe("block_conflict");
    expect(await read(task)).toMatchObject({
      description: "a 2\n\nb 2",
      descriptionRevision: 2,
    });
  });
});

describe("what follows", () => {
  it("has the text at once for one task, and later in lists, links and changes", async () => {
    const target = await create("Ziel");
    const task = await create("alt");
    const feed = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<{ nextCursor: string }>(
      await send("GET", feed),
    );
    const changed = async () =>
      (
        await ok<{ data: { id: string }[] }>(
          await send("GET", `${feed}?limit=100&after=${nextCursor}`),
        )
      ).data.map(({ id }) => id);
    const links = async () =>
      (
        await ok<{
          data: {
            direction: string;
            origin: string;
            kind: string;
            id: string;
          }[];
        }>(await send("GET", `${path(task)}/links?limit=100`))
      ).data.map(
        ({ direction, origin, kind, id }) =>
          `${direction} ${origin} ${kind} ${id}`,
      );
    const text = `[Ziel](${origin}/workspaces/${ws.own}/projekte/${projects.main}/aufgaben/${target.id})`;
    await write(task, text);
    delay(task);
    expect(await read(task)).toMatchObject({
      description: text,
      descriptionRevision: 1,
    });
    expect(await listed(task)).toMatchObject({
      description: "alt",
      descriptionRevision: 0,
    });
    expect(await links()).toEqual([]);
    expect(await changed()).not.toContain(task.id);

    await rest(task, "task_description");
    expect(await listed(task)).toMatchObject({
      description: text,
      descriptionRevision: 1,
    });
    expect(await links()).toEqual([`outgoing description task ${target.id}`]);
    expect(await changed()).toEqual(
      expect.arrayContaining([task.id, target.id]),
    );
    expect((await read(task)).version).toBe(task.version);
  });

  it("tells of twenty small changes of a person once", async () => {
    let task = await create("Start", {}, projects.hooked);
    const hook = await ok<{ id: string }>(
      await send(
        "POST",
        `/api/v1/projects/${projects.hooked}/webhooks`,
        "editor",
        // Never arrives, what counts is what is queued for it.
        { url: "http://blocked.test:8080/ok/x", events: ["task.updated"] },
      ),
      201,
    );
    const deliveries = () =>
      sql(
        `SELECT count(*) FROM app.webhook_delivery WHERE webhook_id = '${hook.id}'`,
      );
    for (let index = 0; index < 20; index += 1) {
      task = await write(task, `${task.description}.`);
    }
    expect(task.descriptionRevision).toBe(20);
    expect(versionCount(task)).toBe("1");
    expect(await descriptionHistory(task)).toEqual([]);
    expect(deliveries()).toBe("0");

    await rest(task, "task_version");
    const text = `Start${".".repeat(20)}`;
    expect(await told(task)).toEqual([
      ["Start", [person]],
      [text, [person]],
    ]);
    expect(await descriptionHistory(task)).toMatchObject([
      { oldValue: { length: 5 }, newValue: { length: text.length } },
    ]);
    expect(deliveries()).toBe("1");
  });

  it("does not give an agent the task that a person is writing", async () => {
    const written = await create("a", { priority: "urgent" }, projects.queue);
    const other = await create("b", {}, projects.queue);
    await write(written, "a b");
    const { task } = await ok<{ task: Task }>(
      await send("GET", `/api/v1/next-task?project=${projects.queue}`, "agent"),
    );
    expect(task.id).toBe(other.id);
    await ok(await send("POST", `${path(written)}/claim`, "agent", {}), 201);
  });

  it("refuses the next change of somebody who lost the right", async () => {
    const task = await create("a");
    const written = await write(task, "a b", "leaver");
    sql(
      `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer')
        WHERE project_id = '${projects.main}' AND user_id = '${ids.leaver}'`,
    );
    await refusal(await patch(written, "a b c", "leaver"), 403, "forbidden");
    expect((await read(task)).description).toBe("a b");
  });
});

describe("versions", () => {
  it("keeps what a person wrote apart from what an agent writes then", async () => {
    const task = await create("a");
    const written = await write(task, "a Mensch");
    await write(written, "a Mensch Agent", "agent");
    expect(await told(task)).toEqual([
      ["a", [person]],
      ["a Mensch", [person]],
      ["a Mensch Agent", [agent]],
    ]);
  });

  it("are saved after 30 minutes at the latest", async () => {
    const task = await create("a");
    const written = await write(task, "a b");
    expect(
      sql(
        `SELECT run_at > now() + interval '4 minutes' AND run_at <= now() + interval '5 minutes'
           FROM app.job WHERE ${jobOf(task, "task_version")} AND status = 'queued'`,
      ),
    ).toBe("t");
    sql(
      `UPDATE app.job SET created_at = now() - interval '31 minutes' WHERE ${jobOf(task, "task_version")}`,
    );
    await write(written, "a b c");
    expect(
      await waitFor(
        async () => versionCount(task),
        (found) => found === "2",
        30_000,
        500,
      ),
    ).toBe("2");
  });

  it("save what is open before a new title", async () => {
    const task = await create("a");
    await write(task, "a b");
    await change(task, { title: "Neu" });
    expect(
      (await versions(task)).map(({ title, description }) => [
        title,
        description,
      ]),
    ).toEqual([
      ["Aufgabe", "a"],
      ["Aufgabe", "a b"],
      ["Neu", "a b"],
    ]);
    expect(await descriptionHistory(task)).toHaveLength(1);
  });

  it("save what is open before an earlier one is restored", async () => {
    const task = await create("a");
    await write(task, "a b");
    const restored = await ok<Task>(
      await send("POST", `${path(task)}/versions/1/restore`, "editor", {
        version: task.version,
      }),
    );
    expect(restored.description).toBe("a");
    expect(await told(task)).toEqual([
      ["a", [person]],
      ["a b", [person]],
      ["a", [person]],
    ]);
  });

  it("wait while the task is in the trash", async () => {
    const task = await create("a");
    await write(task, "a b");
    const deleted = await ok<Task>(
      await send("DELETE", path(task), "editor", undefined, {
        "If-Match": `"${task.version}"`,
      }),
    );
    await rest(task, "task_version");
    await rest(task, "task_description");
    expect(versionCount(task)).toBe("1");
    await ok(
      await send("POST", `${path(task)}/restore`, "editor", {
        version: deleted.version,
      }),
    );
    await rest(task, "task_version");
    await rest(task, "task_description");
    expect(await told(task)).toEqual([
      ["a", [person]],
      ["a b", [person]],
    ]);
    expect((await listed(task)).description).toBe("a b");
  });
});

describe("shortening the log", () => {
  /** A task with `count` changes of a person, followed and, if wanted, saved. */
  async function changed(count: number, saved = true) {
    let task = await create("a\n\nb");
    for (let index = 1; index <= count; index += 1) {
      task = await write(task, `a ${index}\n\nb`);
    }
    await rest(task, "task_description");
    if (saved) await rest(task, "task_version");
    return task;
  }

  it("removes what a version covers after a day, and nothing else", async () => {
    // Of the two, the one that comes first is broken: the job goes on after it.
    const [broken, short] = [await changed(2), await changed(2)].sort((a, b) =>
      a.id < b.id ? -1 : 1,
    ) as [Task, Task];
    const mixed = await changed(3);
    const open = await changed(2, false);
    sql(
      `UPDATE app.task_description_state SET state = '\\xffffffffffffffff'::bytea WHERE task_id = '${broken.id}'`,
    );
    const row = () =>
      sql(
        `SELECT updated_at, (SELECT count(*) FROM app.task_version v WHERE v.task_id = t.id),
                (SELECT count(*) FROM app.task_history h WHERE h.task_id = t.id)
           FROM app.task t WHERE id = '${short.id}'`,
      );
    const before = row();
    age(broken, 2);
    age(short, 2);
    age(mixed, 2);
    age(open, 2);
    sql("INSERT INTO app.job (type) VALUES ('task_descriptions.cleanup')");
    expect(
      await waitFor(
        async () => [logged(short), logged(mixed)].join("|"),
        (found) => found === "|3",
        30_000,
        500,
      ),
    ).toBe("|3");
    expect(
      await waitFor(
        async () =>
          sql(
            "SELECT count(*) FROM app.job WHERE type = 'task_descriptions.cleanup' AND status IN ('queued', 'running')",
          ),
        (left) => left === "0",
        60_000,
        500,
      ),
    ).toBe("0");

    expect(checkpoints(short)).toBe("2");
    expect(checkpoints(mixed)).toBe("2");
    expect(logged(open)).toBe("1,2");
    expect(logged(broken)).toBe("1,2");

    // The version is new, so that whoever read the old one has to read again. Nothing else changed.
    expect(row()).toBe(before);
    const conflict = await refusal(
      await send("PATCH", path(short), "agent", {
        version: short.version,
        description: "alt",
      }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(short.version + 1);
    expect(await write(short, "a 2\n\nb neu")).toMatchObject({
      description: "a 2\n\nb neu",
      version: short.version + 1,
    });
    // A base that is still kept joins, one that is gone does not.
    expect(
      (await write({ ...mixed, descriptionRevision: 2 }, "a 2\n\nb neu"))
        .description,
    ).toBe("a 3\n\nb neu");
    await refusal(
      await patch({ ...mixed, descriptionRevision: 0 }, "x"),
      409,
      "revision_expired",
    );
  });
});

describe("rights", () => {
  it("keep readers from writing and others from everything", async () => {
    const task = await create("a");
    const written = await write(task, "a b");
    expect(await read(task, "reader")).toMatchObject({
      description: "a b",
      descriptionRevision: 1,
    });
    const calls = (who: Name) => [
      patch(written, "fremd", who),
      send("PATCH", path(task), who, {
        version: task.version,
        description: "fremd",
      }),
      send("GET", `${path(task)}/versions`, who),
      send("GET", `${path(task)}/versions/1`, who),
      send("GET", `${path(task)}/versions/compare?from=1&to=1`, who),
      send("POST", `${path(task)}/versions/1/restore`, who, {
        version: task.version,
      }),
    ];
    for (const response of await Promise.all(calls("reader"))) {
      await refusal(response, 403, "forbidden");
    }
    for (const who of ["outsider", "stranger"] as const) {
      for (const response of await Promise.all([
        send("GET", path(task), who),
        ...calls(who),
      ])) {
        await refusal(response, 404, "not_found");
      }
    }
    expect((await read(task)).description).toBe("a b");
  });

  it("hold in the database", async () => {
    const task = await create("a");
    await write(task, "a b");
    const untouched = await create("ohne Protokoll");
    const count = (who: Name, table: string) =>
      acting(
        who,
        `SELECT count(*) > 0 FROM app.${table} WHERE task_id = '${task.id}';`,
      );
    expect(count("reader", "task_description_head")).toBe("t");
    for (const table of [
      "task_description_head",
      "task_description_state",
      "task_description_change",
      "task_version_actor",
    ]) {
      expect(count("editor", table), table).toBe("t");
      for (const who of ["reader", "outsider", "stranger"] as const) {
        if (who === "reader" && table === "task_description_head") continue;
        expect(count(who, table), `${who} ${table}`).toBe("f");
      }
    }
    for (const who of ["reader", "outsider", "stranger"] as const) {
      expect(
        acting(
          who,
          `WITH touched AS (UPDATE app.task_description_head SET text = 'x' WHERE task_id = '${task.id}' RETURNING 1) SELECT count(*) FROM touched;`,
        ),
      ).toBe("0");
      for (const insert of [
        `task_description_head (task_id, workspace_id, text) VALUES ('${untouched.id}', '${ws.own}', 'x')`,
        `task_description_state (task_id, workspace_id, revision, format, state) VALUES ('${task.id}', '${ws.own}', 1, 1, '\\x00')`,
        `task_description_change (task_id, workspace_id, revision, yjs_update, blocks, created_by) VALUES ('${task.id}', '${ws.own}', 2, '\\x00', '{}', '${ids[who]}')`,
      ]) {
        expect(acting(who, `INSERT INTO app.${insert};`)).toContain(
          "row-level security",
        );
      }
      expect(
        acting(who, `SELECT app.save_task_description('${task.id}', true);`),
      ).toContain("the task cannot be edited");
    }
    // Nobody deletes, and only the worker reads and shortens a log through the functions.
    for (const who of ["editor", "reader", "outsider", "stranger"] as const) {
      for (const table of [
        "task_description_change",
        "task_description_state",
      ]) {
        expect(
          acting(
            who,
            `WITH touched AS (DELETE FROM app.${table} WHERE task_id = '${task.id}' RETURNING 1) SELECT count(*) FROM touched;`,
          ),
        ).toBe("0");
      }
      expect(
        acting(who, `SELECT app.task_description_updates('${task.id}', 1);`),
      ).toContain("only the worker reads this");
      expect(
        acting(
          who,
          `SELECT app.delete_covered_task_description('${task.id}', 1, '\\x00');`,
        ),
      ).toContain("only the worker deletes this");
      expect(
        acting(
          who,
          "SELECT count(*) FROM app.covered_task_descriptions(NULL, 10);",
        ),
      ).toBe("0");
    }
    expect(logged(task)).toBe("1");
  });
});
