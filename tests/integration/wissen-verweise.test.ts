import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Links between pages, tasks and projects: by hand, from the text of pages and from descriptions.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both projects
  "editor", // edits the open project, does not see the closed one
  "viewer", // reads the open project
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const open = randomUUID();
const closed = randomUUID(); // only the manager sees it
const foreign = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const origin = new URL(baseUrl).origin;

type Doc = { id: string; version: number; [key: string]: unknown };
type Link = {
  direction: string;
  origin: string;
  kind: string;
  id: string;
  title: string;
};
type Links = { data: Link[]; nextCursor: string | null; hidden: number };

const get = (url: string, who: Name = "manager") =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
const send = (
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body: object | undefined,
  who: Name = "manager",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T = Doc>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function status(response: Response, expected: number) {
  const body = await response.text();
  expect(response.status, body).toBe(expected);
  return body;
}
const sql = (text: string) => psql("postgres", text);

const page = async (title: string, project = open, content = "") =>
  ok(
    await send("POST", `/api/v1/projects/${project}/pages`, {
      title,
      type,
      content,
    }),
    201,
  );
const task = async (
  title: string,
  description = "",
  project = open,
  who: Name = "manager",
) =>
  ok(
    await send(
      "POST",
      `/api/v1/projects/${project}/tasks`,
      { title, description },
      who,
    ),
    201,
  );
const describeTask = async (
  of: Doc,
  description: string,
  who: Name = "manager",
) =>
  ok(
    await send(
      "PATCH",
      `/api/v1/tasks/${of.id}`,
      { version: of.version, description },
      who,
    ),
  );
const writeContent = (
  of: Doc,
  revision: number,
  content: string,
  who: Name = "manager",
) =>
  send("PUT", `/api/v1/pages/${of.id}/content`, { content }, who, {
    "If-Match": `"${revision}"`,
  });

const pages = (id: string) => `/api/v1/pages/${id}`;
const tasks = (id: string) => `/api/v1/tasks/${id}`;
const projects = (id: string) => `/api/v1/projects/${id}`;
const linksOf = async (object: string, who: Name = "manager", query = "") =>
  ok<Links>(await get(`${object}/links?limit=100${query}`, who));
const brief = ({ direction, origin, kind, id }: Link) =>
  `${direction} ${origin} ${kind} ${id}`;
const briefs = async (object: string, who?: Name) =>
  (await linksOf(object, who)).data.map(brief).sort();
/** The worker follows the content of a page ten seconds after its last change. */
const followed = (object: string, expected: string[]) =>
  waitFor(
    () => briefs(object),
    (found) => found.join() === [...expected].sort().join(),
    60_000,
    500,
  ).then((found) => expect(found).toEqual([...expected].sort()));
const link = (from: string, kind: string, id: string, who?: Name) =>
  send("PUT", `${from}/links/${kind}/${id}`, undefined, who);
const unlink = (from: string, kind: string, id: string, who?: Name) =>
  send("DELETE", `${from}/links/${kind}/${id}`, undefined, who);

const changes = `/api/v1/workspaces/${ws.own}/changes`;
type Changes = { data: { id: string }[]; nextCursor: string };
const cursorOf = async (who: Name) =>
  (await ok<Changes>(await get(changes, who))).nextCursor;
const changedSince = async (cursor: string, who: Name) =>
  ok<Changes>(await get(`${changes}?limit=100&after=${cursor}`, who));

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const at = (project: string, n: Name, key: string, workspace = ws.own) =>
    `('${project}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-verweise-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verweise 1 ${run}'), ('${ws.other}', 'Verweise 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "viewer", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws.own}', 'Offen'), ('${closed}', '${ws.own}', 'Verschlossen'), ('${foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    at(open, "manager", "project_manager"),
    at(closed, "manager", "project_manager"),
    at(open, "editor", "project_editor"),
    at(open, "viewer", "project_viewer"),
    at(foreign, "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws.own}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'verweise ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.object_link WHERE workspace_id = '${ws.own}';`,
  );
  expect(out).toContain("left 0");
});

describe("links by hand", () => {
  it("shows at both ends, in the list and with fields=links", async () => {
    const plan = await page("plan");
    const other = await page("other");
    const work = await task("work");
    const start = await cursorOf("manager");
    expect(
      await ok<Link>(await link(tasks(work.id), "page", plan.id, "editor")),
    ).toEqual({
      direction: "outgoing",
      origin: "manual",
      kind: "page",
      id: plan.id,
      title: "plan",
      shortId: null,
    });
    // Once per pair, whichever end it was made at.
    expect(
      await ok<Link>(await link(pages(plan.id), "task", work.id)),
    ).toMatchObject({ direction: "incoming", id: work.id });
    await ok(await link(pages(plan.id), "page", other.id));
    expect(await briefs(pages(plan.id))).toEqual([
      `incoming manual task ${work.id}`,
      `outgoing manual page ${other.id}`,
    ]);
    expect(await briefs(pages(other.id))).toEqual([
      `incoming manual page ${plan.id}`,
    ]);
    const changed = (await changedSince(start, "manager")).data.map(
      ({ id }) => id,
    );
    expect(changed).toEqual(
      expect.arrayContaining([plan.id, other.id, work.id]),
    );

    for (const url of [tasks(work.id), pages(plan.id)]) {
      const shown = await ok(await get(`${url}?fields=links,title`));
      expect(Object.keys(shown).sort()).toEqual(["links", "title"]);
      expect(shown.links).toMatchObject({ hidden: 0, nextCursor: null });
    }
    // Without the field nothing changes, and no version counts.
    const whole = await ok(await get(tasks(work.id)));
    expect(whole).not.toHaveProperty("links");
    expect(whole.version).toBe(work.version);

    const first = await ok<Links>(
      await get(`${pages(plan.id)}/links?limit=1&fields=id`),
    );
    expect(first.data).toEqual([{ id: work.id }]);
    const rest = await ok<Links>(
      await get(`${pages(plan.id)}/links?limit=1&cursor=${first.nextCursor}`),
    );
    expect(rest.data.map(brief)).toEqual([`outgoing manual page ${other.id}`]);
    expect(rest.nextCursor).toBeNull();

    await status(await unlink(pages(plan.id), "task", work.id), 204);
    await status(await unlink(pages(plan.id), "task", work.id), 404);
    expect(await briefs(tasks(work.id))).toEqual([]);
  });

  it("needs the permission to edit at one end and sight of both", async () => {
    const plan = await page("seen");
    const secret = await page("secret", closed);
    const work = await task("public");
    await status(await link(tasks(work.id), "page", plan.id, "viewer"), 403);
    await status(await unlink(tasks(work.id), "page", plan.id, "viewer"), 403);
    for (const who of ["outsider", "stranger"] as const) {
      await status(await link(tasks(work.id), "page", plan.id, who), 404);
      await status(await get(`${tasks(work.id)}/links`, who), 404);
      await status(await get(`${pages(plan.id)}/links`, who), 404);
      await status(await get(`${projects(open)}/links`, who), 404);
      await status(await get(`${projects(open)}?fields=links`, who), 404);
    }
    // A hidden end answers like none at all.
    const hidden = await status(
      await link(tasks(work.id), "page", secret.id, "editor"),
      404,
    );
    const unknown = await status(
      await link(tasks(work.id), "page", randomUUID(), "editor"),
      404,
    );
    expect(hidden).toBe(unknown);
    await status(await link(pages(plan.id), "page", plan.id), 400);
    await status(await link(tasks(work.id), "task", work.id), 400);
    expect(await briefs(tasks(work.id))).toEqual([]);
  });

  it("tells only the number of hidden ends, also in the changes", async () => {
    const secret = await page("very secret", closed);
    const work = await task("open work");
    const start = await cursorOf("editor");
    await ok(await link(tasks(work.id), "page", secret.id));
    const shown = await linksOf(tasks(work.id), "editor");
    expect(shown).toEqual({ data: [], hidden: 1, nextCursor: null });
    const whole = await (
      await get(`${tasks(work.id)}?fields=links`, "editor")
    ).text();
    const after = await changedSince(start, "editor");
    expect(after.data.map(({ id }) => id)).toContain(work.id);
    for (const text of [whole, JSON.stringify(after)]) {
      expect(text).not.toContain(secret.id);
      expect(text).not.toContain("very secret");
    }
    await status(
      await unlink(tasks(work.id), "page", secret.id, "editor"),
      404,
    );
    expect((await linksOf(tasks(work.id))).data).toHaveLength(1);

    // Moving the page to a hidden place hides it at the other end.
    const moving = await page("moving");
    await ok(await link(tasks(work.id), "page", moving.id));
    expect((await linksOf(tasks(work.id), "editor")).hidden).toBe(1);
    await ok(
      await send("PUT", `${pages(moving.id)}/place`, {
        version: moving.version,
        projectId: closed,
      }),
    );
    expect(await linksOf(tasks(work.id), "editor")).toMatchObject({
      data: [],
      hidden: 2,
    });

    // A deleted end is gone altogether and comes back.
    const gone = await ok(
      await send("DELETE", pages(secret.id), undefined, "manager", {
        "If-Match": `"${secret.version}"`,
      }),
    );
    expect((await linksOf(tasks(work.id), "editor")).hidden).toBe(1);
    await ok(
      await send("POST", `${pages(secret.id)}/restore`, {
        version: gone.version,
      }),
    );
    expect((await linksOf(tasks(work.id), "editor")).hidden).toBe(2);
  });
});

describe("links from descriptions", () => {
  const taskAddress = (project: string, id: string) =>
    `${origin}/workspaces/${ws.own}/projekte/${project}/aufgaben/${id}`;
  const pageAddress = (id: string) =>
    `${origin}/workspaces/${ws.own}/projekte/${open}/dokumentation/${id}`;

  it("follows what the description links to, at both ends", async () => {
    const plan = await page("linked");
    const next = await page("next");
    const elsewhere = await page("elsewhere");
    const start = await cursorOf("manager");
    // By a token, as an agent does it.
    let work = await task(
      "agent work",
      `[plan](${pageAddress(plan.id)}) and https://other.test${new URL(pageAddress(elsewhere.id)).pathname} and \`${pageAddress(next.id)}\``,
      open,
      "editor",
    );
    expect(await briefs(tasks(work.id))).toEqual([
      `outgoing description page ${plan.id}`,
    ]);
    expect(await briefs(pages(plan.id))).toEqual([
      `incoming description task ${work.id}`,
    ]);
    expect(await briefs(pages(elsewhere.id))).toEqual([]);
    expect(
      (await changedSince(start, "manager")).data.map(({ id }) => id),
    ).toContain(plan.id);

    await ok(await link(tasks(work.id), "page", next.id));
    work = await describeTask(
      work,
      `${pageAddress(next.id)} ${taskAddress(open, work.id)} ${origin}/workspaces/${ws.own}/projekte/${closed}`,
      "manager",
    );
    expect(await briefs(tasks(work.id))).toEqual([
      `outgoing description page ${next.id}`,
      `outgoing description project ${closed}`,
      `outgoing manual page ${next.id}`,
    ]);
    expect(await briefs(projects(closed))).toContain(
      `incoming description task ${work.id}`,
    );
    const project = await ok<{ links: { items: Link[] } }>(
      await get(`${projects(closed)}?fields=links`),
    );
    expect(project.links.items.map(brief)).toContain(
      `incoming description task ${work.id}`,
    );

    // Saving by someone who does not see a target keeps its link.
    work = await describeTask(
      work,
      `${work.description as string} edited`,
      "editor",
    );
    expect((await linksOf(tasks(work.id), "editor")).hidden).toBe(1);
    // The link by hand stays when the text loses its own.
    await describeTask(work, "nothing");
    expect(await briefs(tasks(work.id))).toEqual([
      `outgoing manual page ${next.id}`,
    ]);
  });

  it("adds no target the writer does not see", async () => {
    const secret = await page("not yours", closed);
    const work = await task(
      "guess",
      `[x](${pageAddress(secret.id)}) [y](${pageAddress(randomUUID())})`,
      open,
      "editor",
    );
    expect(await linksOf(tasks(work.id), "editor")).toEqual({
      data: [],
      hidden: 0,
      nextCursor: null,
    });
    expect(await briefs(pages(secret.id))).toEqual([]);
  });

  it("reads descriptions that were there already", async () => {
    const plan = await page("old");
    const work = await task("old work");
    sql(
      `UPDATE app.task SET description = '${pageAddress(plan.id)}' WHERE id = '${work.id}';
       INSERT INTO app.job (type) VALUES ('links.backfill')`,
    );
    await followed(tasks(work.id), [`outgoing description page ${plan.id}`]);
  });
});

describe("links from the text of pages", () => {
  const bookmark = (kind: string, id: string) =>
    `::bookmark[x]{${kind}="${id}"}`;

  it("follows the content, at both ends", async () => {
    const target = await page("target");
    const work = await task("named task");
    const secret = await page("named secret", closed);
    const source = await page("source");
    await ok(await link(pages(source.id), "page", target.id));
    const start = await cursorOf("manager");
    const written = await ok<{ revision: number }>(
      await writeContent(
        source,
        0,
        [
          bookmark("page", target.id),
          `In a line :ref[t]{task="${work.id}"}.`,
          bookmark("project", open),
          bookmark("page", secret.id),
        ].join("\n\n"),
      ),
    );
    await followed(pages(source.id), [
      `outgoing manual page ${target.id}`,
      `outgoing text page ${target.id}`,
      `outgoing text task ${work.id}`,
      `outgoing text project ${open}`,
      `outgoing text page ${secret.id}`,
    ]);
    expect(await briefs(tasks(work.id))).toEqual([
      `incoming text page ${source.id}`,
    ]);
    expect(await briefs(projects(open))).toContain(
      `incoming text page ${source.id}`,
    );
    const seen = await (
      await get(`${pages(source.id)}/links`, "editor")
    ).text();
    expect(JSON.parse(seen).hidden).toBe(1);
    expect(seen).not.toContain(secret.id);
    expect(
      (await changedSince(start, "manager")).data.map(({ id }) => id),
    ).toEqual(expect.arrayContaining([source.id, target.id, work.id]));

    const { error } = await ok<{ error: { losses: object[] } }>(
      await writeContent(source, written.revision, "nothing"),
      409,
    );
    await ok(
      await send("PUT", `${pages(source.id)}/content`, {
        revision: written.revision,
        content: "nothing",
        allow_loss: error.losses,
      }),
    );
    await followed(pages(source.id), [`outgoing manual page ${target.id}`]);
    expect(await briefs(tasks(work.id))).toEqual([]);
  });

  it("takes no new target the writer does not see, but keeps one that is there", async () => {
    const secret = await page("kept secret", closed);
    const source = await page("shared source", open);
    await status(
      await writeContent(source, 0, bookmark("page", secret.id), "editor"),
      400,
    );
    const written = await ok<{ revision: number }>(
      await writeContent(source, 0, bookmark("page", secret.id)),
    );
    const content = await (
      await get(`${pages(source.id)}/content`, "editor")
    ).text();
    await ok(
      await writeContent(
        source,
        written.revision,
        `${content}\n\nmore`,
        "editor",
      ),
    );
  });
});
