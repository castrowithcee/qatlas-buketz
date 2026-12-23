import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The trash for pages: deleting with subpages, restoring here or elsewhere, and the end of the 30 days.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages every place of the workspace under test
  "editor", // edits the project, reads the teamspace
  "old", // reads the project alone
  "guest", // guest of the workspace, reads the teamspace alone
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const teamspace = randomUUID();
const hidden = randomUUID(); // a teamspace only the manager sees
const archived = randomUUID();
const foreign = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Doc = { id: string; version: number; [key: string]: unknown };
type Who = Name | { token: string };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
type Target = { projectId: string } | { teamspaceId: string };
const inProject = (id = project) => `/api/v1/projects/${id}/pages`;
const inTeamspace = (id = teamspace) => `/api/v1/teamspaces/${id}/pages`;
const pageUrl = (id: string) => `/api/v1/pages/${id}`;

const get = (url: string, who: Who = "manager") =>
  fetch(new URL(url, baseUrl), {
    // No keep-alive, see oberflaeche-konten.test.ts.
    headers: { Authorization: `Bearer ${tokenOf(who)}`, Connection: "close" },
  });
const send = (
  method: "POST" | "PUT" | "DELETE",
  url: string,
  body: object | undefined,
  who: Who = "manager",
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      Connection: "close",
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      ...(method === "DELETE" && { "If-Match": '"1"' }),
    },
    body: JSON.stringify(body),
  });
async function ok<T = Doc>(response: Response, status = 200): Promise<T> {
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
const create = async (title: string, parentId?: string, url = inProject()) =>
  ok(await send("POST", url, { title, type, parentId }), 201);
type Listing = { data: Doc[]; nextCursor: string | null };
const titles = async (url: string, query = "") =>
  (await ok<Listing>(await get(`${url}?limit=100&${query}`))).data.map(
    ({ title }) => title,
  );
const position = (
  page: Doc,
  parentId: string | null,
  after?: string | null,
  who?: Who,
) =>
  send(
    "PUT",
    `${pageUrl(page.id)}/position`,
    { version: page.version, parentId, after },
    who,
  );
const move = (page: Doc, target: Target, who?: Who) =>
  send(
    "PUT",
    `${pageUrl(page.id)}/place`,
    { version: page.version, ...target },
    who,
  );
const sql = (text: string) => psql("postgres", text);
const changes = `/api/v1/workspaces/${ws.own}/changes`;
const cursorOf = async (who: Who) =>
  (await ok<Listing>(await get(changes, who))).nextCursor;
type Change = { id: string; kind: string; [key: string]: unknown };
const since = async (cursor: string | null, who: Who) =>
  (
    await ok<{ data: Change[] }>(
      await get(`${changes}?limit=100&after=${cursor}`, who),
    )
  ).data;
beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const at = (
    place: string,
    kind: string,
    n: Name,
    key: string,
    workspace = ws.own,
  ) => `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-papierkorb-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Papierkorb 1 ${run}'), ('${ws.other}', 'Papierkorb 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "old", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${project}', '${ws.own}', 'A', NULL),
  ('${archived}', '${ws.own}', 'Z', now()), ('${foreign}', '${ws.other}', 'F', NULL);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${teamspace}', '${ws.own}', 'T'), ('${hidden}', '${ws.own}', 'H');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[project, archived].map((id) =>
      at(id, "project", "manager", "project_manager"),
    ),
    ...[teamspace, hidden].map((id) =>
      at(id, "teamspace", "manager", "project_manager"),
    ),
    at(project, "project", "editor", "project_editor"),
    at(teamspace, "teamspace", "editor", "project_viewer"),
    at(project, "project", "old", "project_viewer"),
    at(teamspace, "teamspace", "guest", "project_viewer"),
    at(foreign, "project", "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws.own}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'papierkorb ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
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
SELECT 'left ' || count(*) FROM app.page WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toContain("left 0");
});

type Trashed = Doc & { deletedWith: string | null; subpages?: number };
const remove = (page: Doc, who?: Who) =>
  send("DELETE", pageUrl(page.id), undefined, who);
const deleted = async (page: Doc) => ok<Trashed>(await remove(page));
const restore = (page: Doc, target: object = {}, who?: Who) =>
  send(
    "POST",
    `${pageUrl(page.id)}/restore`,
    { version: page.version, ...target },
    who,
  );
const trashOf = (url = inProject()) => url.replace("/pages", "/trash/pages");
const trashed = async (url = inProject(), who?: Who) =>
  (await ok<{ data: Trashed[] }>(await get(`${trashOf(url)}?limit=100`, who)))
    .data;
const idsOf = (pages: { id: string }[]) => pages.map(({ id }) => id);
const write = (page: Doc, content: string) =>
  send("PUT", `${pageUrl(page.id)}/content`, { revision: 0, content });
const text = async (page: Doc) =>
  (await get(`${pageUrl(page.id)}/content`)).text();
/** Where a page lies: parent, place and whether it is in the trash. */
const where = (page: Doc) =>
  sql(
    `SELECT coalesce(parent_id::text, '-') || ' ' || place_id || ' ' || (deleted_at IS NOT NULL)::text
       FROM app.page WHERE id = '${page.id}'`,
  );
const at = (parent: Doc | null, place = project, inTrash = false) =>
  `${parent?.id ?? "-"} ${place} ${inTrash}`;
const backdate = (page: Doc, age: string) =>
  sql(
    `UPDATE app.page SET deleted_at = now() - interval '${age}' WHERE id = '${page.id}'`,
  );
const level = async (parent: Doc) => titles(inProject(), `parent=${parent.id}`);

describe("deleting a page", () => {
  it("takes its subpages along and brings them back as they were", async () => {
    const root = await create("root");
    const first = await create("first", root.id);
    const second = await create("second", root.id);
    const third = await create("third", root.id);
    const leaf = await create("leaf", first.id);
    await ok(await write(leaf, "bleibt"));
    const alone = await deleted(third);
    expect(alone.subpages).toBe(0);

    expect(
      await ok(await get(`${pageUrl(root.id)}/deletion-preview`)),
    ).toMatchObject({ subpages: 3 });
    const start = await cursorOf("manager");
    const gone = await deleted(root);
    expect(gone).toMatchObject({ id: root.id, subpages: 3, deletedWith: null });
    for (const page of [root, first, second, leaf]) {
      await refusal(await get(pageUrl(page.id)), 404, "not_found");
      await refusal(await get(`${pageUrl(page.id)}/content`), 404, "not_found");
      await refusal(await write(page, "nein"), 404, "not_found");
      await refusal(await position(page, null), 404, "not_found");
    }
    await refusal(
      await send("POST", inProject(), { title: "n", type, parentId: root.id }),
      400,
      "invalid_request",
    );
    expect(await titles(inProject())).not.toContain("root");
    expect(
      (await since(start, "manager"))
        .map(({ id, kind }) => `${kind} ${id}`)
        .sort(),
    ).toEqual(
      [root, first, second, leaf].map(({ id }) => `delete ${id}`).sort(),
    );
    const list = await trashed();
    expect(idsOf(list)).toEqual(
      expect.arrayContaining(idsOf([root, first, second, third, leaf])),
    );
    expect(list.find(({ id }) => id === leaf.id)!.deletedWith).toBe(root.id);

    const restored = await cursorOf("manager");
    await ok(await restore(gone));
    expect(await level(root)).toEqual(["first", "second"]);
    expect(await level(first)).toEqual(["leaf"]);
    expect(await text(leaf)).toBe("bleibt\n");
    expect(await ok(await get(pageUrl(leaf.id)))).toMatchObject({
      version: 1,
      revision: 1,
    });
    expect(
      (await since(restored, "manager"))
        .map(({ id, kind }) => `${kind} ${id}`)
        .sort(),
    ).toEqual(
      [root, first, second, leaf].map(({ id }) => `upsert ${id}`).sort(),
    );
    // Deleted on its own before: not part of that deletion.
    expect(where(third)).toBe(at(root, project, true));
    await refusal(await restore(root), 404, "not_found");
    await ok(await restore(alone));
    expect(await level(root)).toEqual(["first", "second", "third"]);
  });

  it("puts a page behind the one that took its position", async () => {
    const root = await create("positions");
    await create("kept", root.id);
    const last = await create("last", root.id);
    const gone = await deleted(last);
    await create("newer", root.id);
    await ok(await restore(gone));
    expect(await level(root)).toEqual(["kept", "newer", "last"]);
  });

  it("lets a subpage come back alone, and returns it with its parent", async () => {
    const top = await create("top");
    const child = await create("child", top.id);
    const grandchild = await create("grandchild", child.id);
    const gone = await deleted(top);
    await ok(await restore(child));
    expect(where(child)).toBe(at(null));
    expect(where(grandchild)).toBe(at(child));
    expect(where(top)).toBe(at(null, project, true));
    await ok(await restore(gone));
    expect(where(child)).toBe(at(top));
    expect(where(grandchild)).toBe(at(child));
  });

  it("closes no cycle when a parent comes back", async () => {
    const above = await create("above");
    const parent = await create("parent", above.id);
    const child = await create("child2", parent.id);
    const gone = await deleted(parent);
    await ok(await restore(child));
    await ok(await position(above, child.id));
    await ok(await restore(gone));
    expect(where(parent)).toBe(at(above));
    expect(where(above)).toBe(at(child));
    expect(where(child)).toBe(at(null));
  });

  it("leaves a deleted subpage in its place when the parent moves", async () => {
    const holder = await create("holder");
    const root = await create("mover");
    const child = await create("stays", root.id);
    const gone = await deleted(child);
    await ok(await position(root, holder.id));
    expect(where(child)).toBe(at(root, project, true));
    await ok(await move(root, { teamspaceId: teamspace }));
    expect(where(child)).toBe(at(null, project, true));
    expect(idsOf(await trashed())).toContain(child.id);
    expect(idsOf(await trashed(inTeamspace()))).not.toContain(child.id);
    await ok(await restore(gone));
    expect(where(child)).toBe(at(null));
  });
});

describe("restoring in another place", () => {
  it("needs the right in both and changes nothing otherwise", async () => {
    const page = await create("locked");
    const gone = await deleted(page);
    const before = where(page);
    const preview = `${pageUrl(page.id)}/restore/preview`;
    for (const [target, status, code, who] of [
      [{ teamspaceId: teamspace }, 403, "forbidden", "editor"],
      [{ teamspaceId: hidden }, 404, "not_found", "editor"],
      [{ projectId: foreign }, 404, "not_found", "manager"],
      [{ projectId: archived }, 409, "conflict", "manager"],
    ] as const) {
      await refusal(await restore(gone, target, who), status, code);
      await refusal(
        await get(`${preview}?${new URLSearchParams(target)}`, who),
        status,
        code,
      );
    }
    await refusal(
      await restore({ ...gone, version: 9 }),
      409,
      "version_conflict",
    );
    expect(where(page)).toBe(before);
  });

  it("tells who would see it and moves the subtree there", async () => {
    const root = await create("away");
    const child = await create("away child", root.id);
    const earlier = await create("away earlier", root.id);
    await deleted(earlier);
    const gone = await deleted(root);
    const answer = await ok<{ pages: number; newReaders: Doc[] }>(
      await get(`${pageUrl(root.id)}/restore/preview?teamspaceId=${teamspace}`),
    );
    expect(answer.pages).toBe(2);
    expect(idsOf(answer.newReaders)).toEqual([ids.guest]);
    expect(
      await ok(await restore(gone, { teamspaceId: teamspace })),
    ).toMatchObject({
      teamspaceId: teamspace,
      projectId: null,
      parentId: null,
    });
    expect(where(child)).toBe(at(root, teamspace));
    expect(where(earlier)).toBe(at(null, project, true));
    await refusal(await get(pageUrl(child.id), "old"), 404, "not_found");
  });
});

describe("access to the trash", () => {
  it("is for those who edit in the place", async () => {
    const page = await create("guarded");
    for (const who of ["old", "outsider", "stranger", "guest"] as const) {
      const [status, code] =
        who === "old" ? [403, "forbidden"] : [404, "not_found"];
      await refusal(await remove(page, who), status as number, code as string);
      await refusal(
        await get(`${pageUrl(page.id)}/deletion-preview`, who),
        status as number,
        code as string,
      );
    }
    const gone = await deleted(page);
    for (const who of ["old", "outsider", "stranger", "guest"] as const) {
      await refusal(await restore(gone, {}, who), 404, "not_found");
      if (who === "old") {
        await refusal(await get(trashOf(), who), 403, "forbidden");
      } else {
        await refusal(await get(trashOf(), who), 404, "not_found");
      }
    }
    // The editor of the project only reads the teamspace.
    await refusal(
      await get(trashOf(inTeamspace()), "editor"),
      403,
      "forbidden",
    );
    expect(idsOf(await trashed(inProject(), "editor"))).toContain(page.id);
    expect(where(page)).toBe(at(null, project, true));
  });

  it("is closed to the runtime role outside the operations", async () => {
    const page = await create("unseen");
    await ok(await write(page, "x"));
    await deleted(page);
    const as = (who: Name | null, statement: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; ${who ? `SELECT set_config('buketz.acting_account', '${ids[who]}', true) <> '';` : ""}
${statement} ROLLBACK;`,
      )
        .split("\n")
        .at(-1);
    const count = `SELECT (SELECT count(*) FROM page WHERE id = '${page.id}')
      + (SELECT count(*) FROM page_content WHERE page_id = '${page.id}')
      + (SELECT count(*) FROM page_head WHERE page_id = '${page.id}')
      + (SELECT count(*) FROM page_version WHERE page_id = '${page.id}');`;
    for (const who of ["manager", "old", null] as const) {
      expect(as(who, count)).toBe("0");
    }
    const open = "SELECT set_config('buketz.page_trash', 'on', true) = 'on';";
    const inTrash = `${open} SELECT count(*) FROM page WHERE id = '${page.id}';`;
    expect(as("editor", inTrash)).toBe("1");
    for (const who of ["old", "outsider", "guest", null] as const) {
      expect(as(who, inTrash)).toBe("0");
    }
    const purge = `WITH gone AS (DELETE FROM page WHERE id = '${page.id}' RETURNING 1) SELECT count(*) FROM gone;`;
    expect(as("manager", `${open} ${purge}`)).toBe("0");
    expect(as(null, purge)).toBe("0");
  });
});

describe("the end of the 30 days", () => {
  it("deletes for good with everything of the page, and nothing below it", async () => {
    const root = await create("expired");
    const child = await create("younger", root.id);
    await ok(await write(root, "weg"));
    const kept = await deleted(child);
    const gone = await deleted(root);
    backdate(root, "30 days 1 minute");
    backdate(child, "29 days 23 hours");
    expect(idsOf(await trashed())).not.toContain(root.id);
    await refusal(await restore(gone), 404, "not_found");

    psql("buketz_app", "INSERT INTO job (type) VALUES ('pages.purge')");
    const rows = () =>
      sql(
        `SELECT ${[
          "page_version",
          "page_version_actor",
          "page_head",
          "page_state",
          "page_change",
          "page_content",
        ]
          .map(
            (table) =>
              `(SELECT count(*) FROM app.${table} WHERE page_id = '${root.id}')`,
          )
          .join(
            " + ",
          )} + (SELECT count(*) FROM app.page WHERE id = '${root.id}')`,
      );
    expect(
      await waitFor(
        async () => rows(),
        (count) => count === "0",
        30_000,
        500,
      ),
    ).toBe("0");
    expect(where(child)).toBe(at(null, project, true));
    await ok(await restore(kept));
    expect(where(child)).toBe(at(null));
  });
});
