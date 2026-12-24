import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The files of pages that go to another place, by a move or out of the trash. Most of what is
// written here moves before the worker has followed it, so what counts is the content itself.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages every place of the workspace under test
  "editor", // edits both places, does not see the hidden one
  "writer", // edits the project alone
  "old", // reads the project alone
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
const hidden = randomUUID();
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
type Moved = Doc & { files: Files };
const NONE: Files = { taken: 0, left: [], leftHidden: 0 };
const inTeamspace = { teamspaceId: teamspace };

const call = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  who: Name = "editor",
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T = Doc>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}

const key = () => {
  const k = randomBytes(16).toString("hex");
  return `${k.slice(0, 2)}/${k.slice(2, 4)}/${k}`;
};
/** A released file without content, or one that only `onlyFor` sees. */
function file(
  name: string,
  { place = project, versions = 1, onlyFor = null as Name | null } = {},
): string {
  const id = randomUUID();
  const column = place === teamspace ? "teamspace_id" : "project_id";
  const state = onlyFor ? "pending" : "unscanned";
  const by = onlyFor ? `'${ids[onlyFor]}'` : "NULL";
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.file (id, workspace_id, ${column}, name, version, only_for, created_by)
  VALUES ('${id}', '${ws.own}', '${place}', '${name}', ${versions}, ${by}, ${by});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, created_by, scan_tried_at)
  VALUES ${Array.from({ length: versions }, (_, i) => `('${id}', '${ws.own}', ${i + 1}, '${name}', 'application/octet-stream', 0, repeat('0', 64), '${key()}', '${state}', ${by}, clock_timestamp())`).join(",")};
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const placeOf = (fileId: string) =>
  sql(
    `SELECT COALESCE(project_id, teamspace_id) FROM app.file WHERE id = '${fileId}'`,
  );
const show = (...files: string[]) =>
  files.map((id) => `::file[x]{file="${id}"}`).join("\n\n");

const page = (
  title: string,
  content = "",
  { place = project, parentId = undefined as string | undefined } = {},
) =>
  ok(
    call("POST", `projects/${place}/pages`, "manager", {
      title,
      type,
      content,
      parentId,
    }),
    201,
  );
/** Replaces the content, whatever goes. */
async function rewrite(id: string, content: string, who: Name = "manager") {
  const revision = Number(
    sql(`SELECT revision FROM app.page_head WHERE page_id = '${id}'`),
  );
  const write = (allowed?: object[]) =>
    call("PUT", `pages/${id}/content`, who, {
      content,
      revision,
      allow_loss: allowed,
    });
  const first = await write();
  if (first.status !== 409) return first;
  return write((await first.json()).error.losses);
}
/** Until the worker has followed the content of the page. */
async function followed(...pages: Doc[]) {
  const list = pages.map(({ id }) => `'${id}'`).join(",");
  sql(
    `UPDATE app.job SET run_at = now() WHERE status = 'queued' AND type = 'page_content' AND key IN (${list})`,
  );
  const open = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.page_head h WHERE h.page_id IN (${list})
        AND NOT EXISTS (SELECT 1 FROM app.page_content c WHERE c.page_id = h.page_id AND c.revision >= h.revision)`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(open).toBe("0");
}
/** Keeps the worker from following the content of the page. */
const unfollowed = (...pages: Doc[]) =>
  sql(
    `UPDATE app.job SET run_at = now() + interval '1 hour', created_at = now()
      WHERE status = 'queued' AND type = 'page_content' AND key IN (${pages.map(({ id }) => `'${id}'`).join(",")})`,
  );
const preview = async (it: Doc, who?: Name) =>
  (
    await ok<{ files: Files }>(
      call(
        "GET",
        `pages/${it.id}/place/preview?${new URLSearchParams(inTeamspace)}`,
        who,
      ),
    )
  ).files;
const move = (it: Doc, target: object = inTeamspace, who?: Name) =>
  ok<Moved>(
    call("PUT", `pages/${it.id}/place`, who, {
      version: it.version,
      ...target,
    }),
  );
const trash = (it: Doc) =>
  ok(
    call("DELETE", `pages/${it.id}`, "manager", undefined, {
      "If-Match": `"${it.version}"`,
    }),
  );
const task = (title: string, more: object = {}) =>
  ok(
    call("POST", `projects/${project}/tasks`, "manager", { title, ...more }),
    201,
  );
const seesFile = async (who: Name, fileId: string) =>
  (await call("GET", `files/${fileId}`, who)).status;

type Change = {
  type: string;
  id: string;
  kind: string;
  projectId: string | null;
  teamspaceId?: string;
};
const cursorOf = async (who: Name) =>
  (
    await ok<{ nextCursor: string }>(
      call("GET", `workspaces/${ws.own}/changes`, who),
    )
  ).nextCursor;
const since = async (cursor: string, who: Name) =>
  (
    await ok<{ data: Change[] }>(
      call(
        "GET",
        `workspaces/${ws.own}/changes?limit=100&after=${cursor}`,
        who,
      ),
    )
  ).data;
const ofFiles = (list: Change[]) =>
  list
    .filter((change) => change.type === "file")
    .map(
      ({ kind, id, projectId, teamspaceId }) =>
        `${kind} ${id} ${projectId ?? teamspaceId}`,
    )
    .sort();

/** Statements of the runtime role for an account, without any effect. */
const as = (who: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${statement};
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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-umzug-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Umzug 1 ${run}'), ('${ws.other}', 'Umzug 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger" && n !== "outsider")
    .map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`)
    .join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${hidden}', '${ws.own}', 'Verborgen'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project, "project", "manager", "project_manager"),
    at(teamspace, "teamspace", "manager", "project_manager"),
    at(hidden, "project", "manager", "project_manager"),
    at(project, "project", "editor", "project_editor"),
    at(teamspace, "teamspace", "editor", "project_editor"),
    at(project, "project", "writer", "project_editor"),
    at(project, "project", "old", "project_viewer"),
    at(teamspace, "teamspace", "reader", "project_viewer"),
    at(foreign, "project", "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws.own}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'umzug ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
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

describe("moving a page", () => {
  it("takes the files along that only its pages show, with all versions", async () => {
    const own = file("eigen.txt", { versions: 2 });
    const twice = file("doppelt.txt");
    const root = await page("root", show(twice));
    const child = await page(
      "child",
      `${show(own)}\n\n:ref[x]{file="${twice}"}`,
      {
        parentId: root.id,
      },
    );
    await followed(root, child);
    // An upload of a new version that is still arriving.
    const pending = key();
    sql(`INSERT INTO app.file_upload (storage_key, workspace_id, project_id, created_by, file_id)
      VALUES ('${pending}', '${ws.own}', '${project}', '${ids.manager}', '${own}')`);
    expect(await seesFile("reader", own)).toBe(404);
    expect(await preview(root)).toMatchObject({ ...NONE, taken: 2 });
    expect(placeOf(own)).toBe(project);

    const [old, reader] = [await cursorOf("old"), await cursorOf("reader")];
    const moved = await move(root);
    expect(moved).toMatchObject({ teamspaceId: teamspace });
    expect(moved.files).toMatchObject({ ...NONE, taken: 2 });
    for (const id of [own, twice]) {
      expect(await seesFile("reader", id)).toBe(200);
      expect(await seesFile("old", id)).toBe(404);
    }
    const versions = (who: Name) =>
      as(who, `SELECT count(*) FROM app.file_version WHERE file_id = '${own}'`);
    expect(versions("editor")).toBe("2");
    expect(versions("reader")).toBe("1");
    expect(versions("old")).toBe("0");
    expect(
      sql(
        `SELECT teamspace_id FROM app.file_upload WHERE storage_key = '${pending}'`,
      ),
    ).toBe(teamspace);
    expect(
      sql(
        `SELECT count(*) FROM app.search_entry WHERE kind = 'file' AND object_id IN ('${own}', '${twice}') AND place_id = '${teamspace}'`,
      ),
    ).toBe("2");
    expect(
      sql(`SELECT count(*) FROM app.purged WHERE id IN ('${own}', '${twice}')`),
    ).toBe("0");

    const told = await since(old, "old");
    expect(ofFiles(told)).toEqual(
      [own, twice].map((id) => `delete ${id} ${project}`).sort(),
    );
    expect(JSON.stringify(told)).not.toContain(teamspace);
    const news = await since(reader, "reader");
    expect(ofFiles(news)).toEqual(
      [own, twice].map((id) => `upsert ${id} ${teamspace}`).sort(),
    );
    expect(JSON.stringify(news)).not.toContain(project);

    // Its own place: nothing to do.
    expect((await move(moved)).files).toMatchObject(NONE);
  });

  it("leaves what a page or task elsewhere uses, and tells no hidden place", async () => {
    const kept = {
      anhang: file("a-anhang"),
      beschreibung: file("b-beschreibung"),
      kommentar: file("c-kommentar"),
      papierkorb: file("d-papierkorb"),
      seite: file("e-seite"),
      verborgen: file("f-verborgen"),
    };
    const own = file("g-eigen");
    const elsewhere = file("h-anderswo", { place: hidden });
    const root = await page(
      "root",
      show(...Object.values(kept), own, elsewhere),
    );
    const attached = await task("attached");
    await ok(
      call("POST", `tasks/${attached.id}/attachments`, "manager", {
        file: kept.anhang,
      }),
      201,
    );
    // The trash counts, for tasks as well as for pages.
    const described = await task("described", {
      description: `:ref[x]{file="${kept.beschreibung}"}`,
    });
    await ok(
      call("DELETE", `tasks/${described.id}`, "manager", undefined, {
        "If-Match": `"${described.version}"`,
      }),
    );
    await ok(
      call("POST", `tasks/${attached.id}/comments`, "manager", {
        body: `:ref[x]{file="${kept.kommentar}"}`,
      }),
      201,
    );
    await trash(await page("gone", show(kept.papierkorb)));
    const other = await page("other", show(kept.seite));
    const secret = await page("secret", show(kept.verborgen), {
      place: hidden,
    });
    unfollowed(root, other, secret);

    const expected = {
      taken: 1,
      left: Object.values(kept).map((id) => ({
        id,
        name: sql(`SELECT name FROM app.file WHERE id = '${id}'`),
      })),
      leftHidden: 0,
    };
    const shown = await preview(root);
    expect(shown).toMatchObject(expected);
    expect(JSON.stringify(shown)).not.toMatch(
      new RegExp(`${hidden}|${secret.id}|secret|Verborgen`),
    );
    expect((await move(root)).files).toMatchObject(expected);
    expect(placeOf(own)).toBe(teamspace);
    for (const id of Object.values(kept)) {
      expect(placeOf(id)).toBe(project);
      expect(await seesFile("old", id)).toBe(200);
      expect(await seesFile("reader", id)).toBe(404);
    }
    expect(placeOf(elsewhere)).toBe(hidden);
  });

  it("goes by the content that stands, not by what the worker has followed", async () => {
    const [removed, added, taken] = [
      file("removed"),
      file("added"),
      file("taken"),
    ];
    const root = await page("root", show(removed, taken));
    const other = await page("other");
    await followed(root);
    expect((await rewrite(root.id, show(taken, added))).status).toBe(200);
    expect((await rewrite(other.id, show(taken))).status).toBe(200);
    unfollowed(root, other);
    const { files } = await move(root);
    expect(files.taken).toBe(1);
    expect(files.left.map(({ id }) => id)).toEqual([taken]);
    expect([removed, added, taken].map(placeOf)).toEqual([
      project,
      teamspace,
      project,
    ]);
  });

  it("reads pages that still hold Markdown", async () => {
    const [used, both] = [file("used"), file("both")];
    const markdown = (title: string, content: string) => {
      const id = randomUUID();
      sql(`WITH added AS (
        INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
        VALUES ('${id}', '${ws.own}', '${project}', 500, '${title}', '${type}') RETURNING id)
        INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
        SELECT id, '${ws.own}', 1, '${title}', '${type}', '${content}' FROM added`);
      return { id, version: 1 };
    };
    const root = markdown("alt", show(used, both));
    markdown("auch alt", show(both));
    const { files } = await move(root);
    expect(files).toMatchObject({
      ...NONE,
      taken: 1,
      left: [{ id: both, name: "both" }],
    });
    expect(placeOf(used)).toBe(teamspace);
  });

  it("takes files along that wait for the virus scan, and tells only who uploaded them", async () => {
    const waiting = file("geheim", { onlyFor: "manager" });
    const stays = file("bleibt", { onlyFor: "manager" });
    const root = await page("root", show(waiting, stays));
    await page("other", show(stays));
    const expected = { taken: 1, left: [], leftHidden: 1 };
    const cursors = {
      manager: await cursorOf("manager"),
      editor: await cursorOf("editor"),
    };
    expect(await preview(root)).toMatchObject(expected);
    expect((await move(root)).files).toMatchObject(expected);
    expect([waiting, stays].map(placeOf)).toEqual([teamspace, project]);
    expect(await seesFile("editor", waiting)).toBe(404);
    expect(ofFiles(await since(cursors.editor, "editor"))).toEqual([]);
    expect(ofFiles(await since(cursors.manager, "manager"))).toEqual(
      [`delete ${waiting} ${project}`, `upsert ${waiting} ${teamspace}`].sort(),
    );
  });

  it("does not take away what an import has still to write", async () => {
    const imported = file("importiert");
    const root = await page("root", show(imported));
    const id = randomUUID();
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source, status, expires_at)
  VALUES ('${id}', '${ws.own}', '${project}', '${ids.manager}', 'umzug', 'executing', NULL);
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title, step, executed)
  VALUES ('${id}', '${ws.own}', 1, 'page', 'a.md', 'a', 'content', 'created');
INSERT INTO app.page_import_origin (workspace_id, place_id, source, kind, path, file_id, title)
  VALUES ('${ws.own}', '${project}', 'umzug', 'file', 'b.txt', '${imported}', 'b.txt');`,
    );
    expect(out).not.toContain("ERROR");
    expect((await preview(root)).left.map((it) => it.id)).toEqual([imported]);
    sql(
      `UPDATE app.page_import_item SET step = 'done' WHERE import_id = '${id}'`,
    );
    expect((await move(root)).files.taken).toBe(1);
    // Where it was imported from counts within one place.
    expect(
      sql(
        `SELECT count(*) FROM app.page_import_origin WHERE file_id = '${imported}'`,
      ),
    ).toBe("0");
  });

  it("never takes a file from a page that names it at the same time", async () => {
    for (let round = 0; round < 3; round++) {
      const used = file("gleichzeitig");
      const root = await page("root", show(used));
      const other = await page("other");
      const [written] = await Promise.all([
        rewrite(other.id, show(used), "writer"),
        move(root),
      ]);
      // Who does not see the file at its new place may not name it any more.
      expect([200, 400]).toContain(written.status);
      expect(placeOf(used)).toBe(written.status === 200 ? project : teamspace);
    }
  });
});

describe("restoring a page in another place", () => {
  const restore = (it: Doc, target: object = {}) =>
    ok<Moved>(
      call("POST", `pages/${it.id}/restore`, "editor", {
        version: it.version,
        ...target,
      }),
    );
  const previewOf = async (it: Doc, target: Record<string, string>) =>
    (
      await ok<{ files: Files }>(
        call(
          "GET",
          `pages/${it.id}/restore/preview?${new URLSearchParams(target)}`,
        ),
      )
    ).files;

  it("takes the files along, and leaves those that others use", async () => {
    const [own, shared] = [file("own"), file("shared")];
    const root = await page("root");
    const child = await page("child", show(own, shared), {
      parentId: root.id,
    });
    await page("other", show(shared));
    unfollowed(child);
    const gone = await trash(root);
    const expected = {
      taken: 1,
      left: [{ id: shared, name: "shared" }],
      leftHidden: 0,
    };
    expect(await previewOf(gone, { projectId: project })).toMatchObject(NONE);
    expect(await previewOf(gone, inTeamspace)).toMatchObject(expected);
    expect((await restore(gone, inTeamspace)).files).toMatchObject(expected);
    expect([own, shared].map(placeOf)).toEqual([teamspace, project]);
    expect(await seesFile("reader", own)).toBe(200);
  });

  it("changes no file where the page was", async () => {
    const own = file("own");
    const gone = await trash(await page("root", show(own)));
    expect((await restore(gone)).files).toMatchObject(NONE);
    expect(placeOf(own)).toBe(project);
  });

  it("leaves a file to a subpage that was deleted before", async () => {
    const used = file("used");
    const root = await page("root", show(used));
    await trash(await page("earlier", show(used), { parentId: root.id }));
    const { files } = await move(root);
    expect(files.left.map(({ id }) => id)).toEqual([used]);
  });
});

describe("access", () => {
  const args = (it: Doc) => `ARRAY['${it.id}']::uuid[], '${project}'::uuid`;

  it("keeps the functions of the database to those who edit in both places", async () => {
    const used = file("used");
    const root = await page("root", show(used));
    await followed(root);
    const files = `ARRAY['${used}']::uuid[]`;
    const select = `SELECT moves FROM app.page_files(${args(root)}, '[]')`;
    const change = `SELECT moves FROM app.move_page_files(${args(root)}, '${teamspace}', '[]', NULL)`;
    const record = `SELECT app.record_moved_files(${files}, '${project}', '${teamspace}')`;
    for (const who of ["manager", "editor"] as const) {
      expect(as(who, select), who).toBe("t");
      expect(as(who, change), who).toBe("t");
      expect(as(who, record), who).toBe("");
    }
    // The project alone is not enough for a move.
    expect(as("writer", select)).toBe("t");
    for (const who of [
      "writer",
      "old",
      "reader",
      "outsider",
      "stranger",
    ] as const) {
      expect(as(who, change), who).toContain("may not move the pages");
      expect(as(who, record), who).toContain("may not move the files");
      if (who === "writer") continue;
      expect(as(who, select), who).toContain("may not move the pages");
    }
    // A page of another place cannot be slipped in, nor a place of another workspace.
    const secret = await page("secret", show(used), { place: hidden });
    expect(
      as("editor", `SELECT * FROM app.page_files(${args(secret)}, '[]')`),
    ).toContain("may not move the pages");
    expect(
      as(
        "outsider",
        `SELECT * FROM app.move_page_files('{}', '${project}', '${foreign}', '[]', NULL)`,
      ),
    ).toContain("may not move the pages");
    // Nothing but the functions changes the place of a file.
    expect(
      as(
        "manager",
        `UPDATE app.file SET project_id = NULL, teamspace_id = '${teamspace}' WHERE id = '${used}'`,
      ),
    ).toContain("permission denied");
    for (const internal of ["files_shown", "files_of_pages"]) {
      expect(
        as("manager", `SELECT app.${internal}(${args(root)}, '[]')`),
      ).toContain("permission denied");
    }
    expect(placeOf(used)).toBe(project);
  });

  it("tells who may not edit the page nothing about its content", async () => {
    const root = await page("root", show(file("used")));
    unfollowed(root);
    const read = `SELECT count(*) FROM app.pages_to_read(ARRAY['${root.id}']::uuid[], '[]')`;
    expect(as("editor", read)).toBe("1");
    for (const who of ["old", "reader", "outsider", "stranger"] as const) {
      expect(as(who, read), who).toBe("0");
    }
  });

  it("refuses previews and moves as before", async () => {
    const used = file("used");
    const root = await page("root", show(used));
    for (const [who, status] of [
      ["writer", 404],
      ["old", 403],
      ["reader", 404],
      ["outsider", 404],
      ["stranger", 404],
    ] as const) {
      const answers = [
        await call(
          "GET",
          `pages/${root.id}/place/preview?${new URLSearchParams(inTeamspace)}`,
          who,
        ),
        await call("PUT", `pages/${root.id}/place`, who, {
          version: root.version,
          ...inTeamspace,
        }),
      ];
      for (const answer of answers) {
        expect(answer.status, who).toBe(status);
        expect(await answer.text()).not.toContain(used);
      }
    }
    expect(placeOf(used)).toBe(project);
  });
});
