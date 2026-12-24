import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Copies of the files that stay when pages go to another place, made on request. What goes along
// without one is in wissen-umzug-dateien.test.ts.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both places
  "editor", // edits both places
  "writer", // edits the project alone
  "reader", // reads the teamspace alone
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const teamspace = randomUUID();
const foreign = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

type Doc = { id: string; version: number; [key: string]: unknown };
type Files = {
  taken: number;
  left: { id: string; name: string }[];
  leftHidden: number;
};
type Moved = Doc & { files: Files & { copied: number } };
const inTeamspace = { teamspaceId: teamspace };

const call = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  who: Name = "editor",
  body?: object | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(typeof body === "object" && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
async function ok<T = Doc>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}
async function refusal(answer: Promise<Response>, status: number) {
  const { error } = await ok<{ error: { code: string; message: string } }>(
    answer,
    status,
  );
  return error;
}

const key = () => {
  const k = randomBytes(16).toString("hex");
  return `${k.slice(0, 2)}/${k.slice(2, 4)}/${k}`;
};
/** A file through the API, released by the virus scan. */
async function upload(name: string, content: string): Promise<string> {
  const { id } = await ok(
    call("POST", `projects/${project}/files?name=${name}`, "manager", content),
    201,
  );
  // Only this one: others stay pending on purpose.
  const state = await waitFor(
    async () =>
      sql(`SELECT scan_state FROM app.file_version WHERE file_id = '${id}'`),
    (it) => it !== "pending",
    60_000,
    200,
  );
  expect(state).not.toBe("pending");
  return id;
}
/** A file whose content is missing in the storage; released, or only seen by `onlyFor`. */
function missing(
  name: string,
  { size = 0, onlyFor = null as Name | null } = {},
): string {
  const id = randomUUID();
  const by = onlyFor ? `'${ids[onlyFor]}'` : "NULL";
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.file (id, workspace_id, project_id, name, only_for, created_by)
  VALUES ('${id}', '${ws.own}', '${project}', '${name}', ${by}, ${by});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, created_by, scan_tried_at)
  VALUES ('${id}', '${ws.own}', 1, '${name}', 'text/plain', ${size}, repeat('0', 64), '${key()}', '${onlyFor ? "pending" : "unscanned"}', ${by}, clock_timestamp());
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const page = (title: string, content = "", parentId?: string) =>
  ok(
    call("POST", `projects/${project}/pages`, "manager", {
      title,
      type,
      content,
      parentId,
    }),
    201,
  );
const show = (...files: string[]) =>
  files.map((id) => `::file[x]{file="${id}"}`).join("\n\n");
const contentOf = async (it: { id: string }, who: Name = "editor") =>
  (await call("GET", `pages/${it.id}/content?format=json`, who)).text();
const moving = (it: Doc, more: object = {}) =>
  call("PUT", `pages/${it.id}/place`, "editor", {
    version: it.version,
    ...inTeamspace,
    ...more,
  });
const copying = { copyLeft: true };
const preview = async (it: Doc) =>
  (
    await ok<{
      files: Files & { copyable: number; isTooMuchToCopy: boolean };
    }>(
      call(
        "GET",
        `pages/${it.id}/place/preview?${new URLSearchParams(inTeamspace)}`,
      ),
    )
  ).files;
/** What is in the teamspace under the name. */
const copyOf = (name: string) =>
  sql(
    `SELECT id FROM app.file WHERE teamspace_id = '${teamspace}' AND name = '${name}'`,
  );
const placeOf = (table: "page" | "file", id: string) =>
  sql(
    `SELECT ${table === "page" ? "place_id" : "COALESCE(project_id, teamspace_id)"} FROM app.${table} WHERE id = '${id}'`,
  );
/** Everything that a move with copies writes, without what the worker does with files. */
const state = () =>
  sql(
    `SELECT ${[
      "page",
      "page_change",
      "page_version",
      "file",
      "file_version",
      "file_upload",
    ]
      .map(
        (table) =>
          `(SELECT md5(coalesce(string_agg(r, ';' ORDER BY r), '')) FROM (SELECT (to_jsonb(t) - '{scan_state,scanned_at,scan_tried_at}'::text[])::text AS r, workspace_id FROM app.${table} t) x WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );
/** Statements of the runtime role for an account, without any effect. */
const as = (who: Name, ...statements: string[]) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${statements.join(";\n")};
ROLLBACK;`,
  );

beforeAll(() => {
  const role = (name: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${name}')`;
  const at = (
    place: string,
    kind: string,
    n: Name,
    name: string,
    workspace = ws.own,
  ) => `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(name)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-kopien-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Kopien 1 ${run}'), ('${ws.other}', 'Kopien 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger" && n !== "outsider")
    .map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`)
    .join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project, "project", "manager", "project_manager"),
    at(teamspace, "teamspace", "manager", "project_manager"),
    at(project, "project", "editor", "project_editor"),
    at(teamspace, "teamspace", "editor", "project_editor"),
    at(project, "project", "writer", "project_editor"),
    at(teamspace, "teamspace", "reader", "project_viewer"),
    at(foreign, "project", "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws.own}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'kopien ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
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
SELECT 'left ' || count(*) FROM app.file WHERE workspace_id = '${ws.own}';`,
  );
  expect(out).toContain("left 0");
});

describe("copying what stays", () => {
  it("shows the copy on the moved pages and leaves the other places as they were", async () => {
    const name = "geteilt.txt";
    const shared = await upload(name, "Inhalt von allen");
    const root = await page("root", `Davor\n\n${show(shared)}`);
    const child = await page(
      "child",
      `Siehe :ref[x]{file="${shared}"} hier`,
      root.id,
    );
    const other = await page("other", show(shared));
    const task = await ok(
      call("POST", `projects/${project}/tasks`, "manager", { title: "t" }),
      201,
    );
    await ok(
      call("POST", `tasks/${task.id}/attachments`, "manager", { file: shared }),
      201,
    );
    const otherBefore = await contentOf(other);
    const contents = [await contentOf(root), await contentOf(child)];
    expect(await preview(root)).toEqual({
      taken: 0,
      left: [{ id: shared, name }],
      leftHidden: 0,
      copyable: 1,
      isTooMuchToCopy: false,
    });

    const { nextCursor } = await ok<{ nextCursor: string }>(
      call("GET", `workspaces/${ws.own}/changes`, "reader"),
    );
    const moved = await ok<Moved>(moving(root, copying));
    expect(moved.files).toEqual({
      taken: 0,
      left: [{ id: shared, name }],
      leftHidden: 0,
      copied: 1,
    });
    const copy = copyOf(name);
    expect(copy).toMatch(/^[0-9a-f-]{36}$/);
    // Blocks, ids and texts are the same but for the file.
    expect([await contentOf(root), await contentOf(child)]).toEqual(
      contents.map((it) => it.replaceAll(shared, copy)),
    );
    const read = await call("GET", `files/${copy}/content`, "reader");
    expect(await read.text()).toBe("Inhalt von allen");
    expect((await call("GET", `files/${shared}`, "reader")).status).toBe(404);

    expect(await contentOf(other)).toBe(otherBefore);
    expect(placeOf("file", shared)).toBe(project);
    expect(
      sql(
        `SELECT count(*) FROM app.task_attachment WHERE file_id = '${shared}'`,
      ),
    ).toBe("1");
    // A content of its own with the result of the same scan, and no trace of the upload.
    const versions =
      sql(`SELECT count(*) || ' ' || count(DISTINCT storage_key) || ' '
        || count(DISTINCT (sha256, size, content_type, scan_state, scanned_at))
      FROM app.file_version WHERE file_id IN ('${shared}', '${copy}')`);
    expect(versions).toBe("2 2 1");
    expect(
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");

    // The change belongs to who moved the page, with a version of its own for an agent.
    expect(
      sql(`SELECT created_by || ' ' || (created_by_token IS NOT NULL) FROM app.page_change
            WHERE page_id = '${root.id}' ORDER BY revision DESC LIMIT 1`),
    ).toBe(`${ids.editor} true`);
    expect(
      sql(`SELECT reason || ' ' || created_by FROM app.page_version
            WHERE page_id = '${root.id}' ORDER BY number DESC LIMIT 1`),
    ).toBe(`agent ${ids.editor}`);
    const { data } = await ok<{ data: { type: string; id: string }[] }>(
      call(
        "GET",
        `workspaces/${ws.own}/changes?limit=100&after=${nextCursor}`,
        "reader",
      ),
    );
    expect(data.filter((it) => it.type === "file")).toMatchObject([
      { id: copy, kind: "upsert", teamspaceId: teamspace },
    ]);
    expect(JSON.stringify(data)).not.toContain(shared);

    // On the way back the pages take their copy along, so whoever reads them sees it.
    const back = await ok<Moved>(
      call("PUT", `pages/${root.id}/place`, "editor", {
        version: moved.version,
        projectId: project,
      }),
    );
    expect(back.files).toMatchObject({ taken: 1, left: [], copied: 0 });
    expect((await call("GET", `files/${copy}`, "writer")).status).toBe(200);
  });

  it("copies the released version for a page that comes out of the trash", async () => {
    const name = "papierkorb.txt";
    const shared = await upload(name, "eins");
    const root = await page("root", show(shared));
    await page("other", show(shared));
    // Uploaded, but not released.
    sql(`INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scan_tried_at)
      VALUES ('${shared}', '${ws.own}', 2, 'neu', 'text/plain', 1, repeat('0', 64), '${key()}', 'pending', clock_timestamp())`);
    const gone = await ok(
      call("DELETE", `pages/${root.id}`, "manager", undefined, {
        "If-Match": `"${root.version}"`,
      }),
    );
    const restored = await ok<Moved>(
      call("POST", `pages/${root.id}/restore`, "editor", {
        version: gone.version,
        ...inTeamspace,
        ...copying,
      }),
    );
    expect(restored.files.copied).toBe(1);
    const copy = copyOf(name);
    expect(await contentOf(root, "reader")).toContain(copy);
    const read = await call("GET", `files/${copy}/content`, "reader");
    expect(await read.text()).toBe("eins");
  });

  it("copies for a page that still holds Markdown", async () => {
    const name = "markdown.txt";
    const shared = await upload(name, "alt");
    await page("other", show(shared));
    const id = randomUUID();
    sql(`WITH added AS (
      INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
      VALUES ('${id}', '${ws.own}', '${project}', 500, 'alt', '${type}') RETURNING id)
      INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
      SELECT id, '${ws.own}', 1, 'alt', '${type}', '${show(shared)}' FROM added`);
    const { files } = await ok<Moved>(moving({ id, version: 1 }, copying));
    expect(files.copied).toBe(1);
    const content = await contentOf({ id });
    expect(content).toContain(copyOf(name));
    expect(content).not.toContain(shared);
  });

  it("leaves out what is not released or hidden", async () => {
    const own = missing("eigen-wartend", { onlyFor: "editor" });
    const secret = missing("fremd-wartend", { onlyFor: "manager" });
    // Nobody sees both, so the pages are written in the database.
    const content = show(own, secret);
    const [root, other] = [randomUUID(), randomUUID()];
    for (const id of [root, other]) {
      sql(`WITH added AS (
        INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
        VALUES ('${id}', '${ws.own}', '${project}', 600, 'wartet', '${type}') RETURNING id)
        INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
        SELECT id, '${ws.own}', 1, 'wartet', '${type}', '${content}' FROM added`);
    }
    const it = { id: root, version: 1 };
    const expected = {
      taken: 0,
      left: [{ id: own, name: "eigen-wartend" }],
      leftHidden: 1,
    };
    const shown = await preview(it);
    expect(shown).toMatchObject({ ...expected, copyable: 0 });
    expect(JSON.stringify(shown)).not.toContain("fremd-wartend");
    const { files } = await ok<Moved>(moving(it, copying));
    expect(files).toEqual({ ...expected, copied: 0 });
    expect(copyOf("eigen-wartend") + copyOf("fremd-wartend")).toBe("");
    expect(await contentOf(it)).toContain(own);
  });

  it("moves nothing when the storage fails", async () => {
    const good = await upload("gut.txt", "da");
    const lost = missing("verloren.txt");
    const root = await page("root", show(good, lost));
    await page("other", show(good, lost));
    const before = state();
    const error = await refusal(moving(root, copying), 503);
    expect(error).toMatchObject({ code: "unavailable" });
    expect(error.message).toContain("could not be copied");
    // Not even an upload is left, whose content the cleanup would have to find.
    expect(state()).toBe(before);
    expect(placeOf("page", root.id)).toBe(project);

    expect((await ok<Moved>(moving(root))).files.copied).toBe(0);
    expect(placeOf("page", root.id)).toBe(teamspace);
  });

  it("refuses more than its limit and still moves without copies", async () => {
    const large = missing("riesig.bin", { size: 600 * 1024 * 1024 });
    const root = await page("root", show(large));
    await page("other", show(large));
    expect(await preview(root)).toMatchObject({
      copyable: 1,
      isTooMuchToCopy: true,
    });
    const before = state();
    const error = await refusal(moving(root, copying), 409);
    expect(error.message).toContain("copies at most");
    expect(state()).toBe(before);
    expect((await ok<Moved>(moving(root))).files).toMatchObject({
      left: [{ id: large }],
      copied: 0,
    });
  });

  it("moves nothing when a file gets a new version after its content was copied", async () => {
    const shared = await upload("neuer.txt", "eins");
    const root = await page("root", show(shared));
    await page("other", show(shared));
    const content = await contentOf(root);
    // Holds the move at its first lock of the file, when the copy is written already.
    const holder = psqlConnection("postgres");
    try {
      const held = new Promise((resolve) =>
        holder.stdout!.once("data", resolve),
      );
      holder.stdin!.write(
        `BEGIN;\nSELECT 1 FROM app.file WHERE id = '${shared}' FOR UPDATE;\n`,
      );
      await held;
      const answer = moving(root, copying);
      const blocked = await waitFor(
        async () =>
          sql(`SELECT count(*) FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%app.move_page_files%'`),
        (count) => count !== "0",
        30_000,
        100,
      );
      holder.stdin!.write(
        `INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  VALUES ('${shared}', '${ws.own}', 2, 'neuer.txt', 'text/plain', 4, repeat('2', 64), '${key()}', 'unscanned');
UPDATE app.file SET version = 2 WHERE id = '${shared}';
COMMIT;\n`,
      );
      expect(blocked).not.toBe("0");
      await refusal(answer, 503);
    } finally {
      holder.stdin!.end();
    }
    expect(placeOf("page", root.id)).toBe(project);
    expect(await contentOf(root)).toBe(content);
    expect(copyOf("neuer.txt")).toBe("");
  });

  it("copies nothing for a move that is refused", async () => {
    const shared = await upload("bleibt.txt", "bleibt");
    const root = await page("root", show(shared));
    await page("other", show(shared));
    const before = state();
    await refusal(moving({ ...root, version: 9 }, copying), 409);
    for (const [who, status] of [
      ["writer", 404],
      ["reader", 404],
      ["outsider", 404],
      ["stranger", 404],
    ] as const) {
      await refusal(
        call("PUT", `pages/${root.id}/place`, who, {
          version: root.version,
          ...inTeamspace,
          ...copying,
        }),
        status,
      );
    }
    expect(state()).toBe(before);
  });
});

describe("the functions of the database", () => {
  it("copy only what the account sees, to where it edits, from its own upload", async () => {
    const source = missing("quelle.txt");
    const waiting = missing("wartet.txt", { onlyFor: "editor" });
    const copy = (
      who: Name,
      {
        from = source,
        version = 1,
        to = teamspace,
        checksum = "0".repeat(64),
        place = `NULL, '${teamspace}'`,
      } = {},
    ) => {
      const content = key();
      return as(
        who,
        `INSERT INTO app.file_upload (storage_key, workspace_id, project_id, teamspace_id, created_by)
           VALUES ('${content}', '${ws.own}', ${place}, '${ids[who]}')`,
        `SELECT app.copy_file('${from}', ${version}, gen_random_uuid(), '${to}', '${content}', '${checksum}')`,
        `SELECT 'made ' || count(*) FROM app.file WHERE teamspace_id = '${teamspace}' AND name = 'quelle.txt'`,
      );
    };
    expect(copy("manager")).toBe("made 1");
    expect(copy("editor")).toBe("made 1");
    // Registered in the project, where the writer may do that.
    const inProject = `'${project}', NULL`;
    expect(copy("writer", { place: inProject })).toContain("may not copy");
    for (const who of ["reader", "outsider", "stranger"] as const) {
      const denied = as(
        who,
        `SELECT app.copy_file('${source}', 1, gen_random_uuid(), '${teamspace}', '${key()}', repeat('0', 64))`,
      );
      expect(denied, who).toContain("may not copy the file");
    }
    expect(copy("editor", { to: foreign })).toContain("may not copy");
    expect(copy("editor", { from: randomUUID() })).toContain("may not copy");
    for (const wrong of [
      { from: waiting },
      { version: 2 },
      { checksum: "1".repeat(64) },
    ]) {
      expect(copy("editor", wrong)).toMatch(/may not copy|not the released/);
    }
    expect(
      as(
        "editor",
        `SELECT app.copy_file('${source}', 1, gen_random_uuid(), '${teamspace}', '${key()}', repeat('0', 64))`,
      ),
    ).toContain("no longer pending");
  });

  it("tell which pages show a file only to those who edit them", async () => {
    const used = missing("gezeigt.txt");
    const it = await page("shown", show(used));
    const read = JSON.stringify([{ page: it.id, revision: 1, files: [used] }]);
    const count = `SELECT count(*) FROM app.pages_showing(ARRAY['${it.id}']::uuid[], ARRAY['${used}']::uuid[], '${read}')`;
    for (const who of ["manager", "editor", "writer"] as const) {
      expect(as(who, count), who).toBe("1");
    }
    for (const who of ["reader", "outsider", "stranger"] as const) {
      expect(as(who, count), who).toBe("0");
    }
  });
});
