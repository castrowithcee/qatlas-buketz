import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, filesScanned, psql, psqlSession, waitFor } from "./stack";

// Files and folders of a base against the running stack: the same as in the other places, except that
// an archived base is only read and that a base holds no pages.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the base and both projects
  "editor", // edits the base and the project
  "viewer", // reads the base
  "plain", // edits the project, does not see the base
  "outsider", // manages a base of another workspace
  "stranger", // of no workspace
] as const;
type Name = (typeof names)[number];
/** A token of the editor that reaches the project alone. */
type Who = Name | "narrow";
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = {
  ...byName(() => createApiTokenValue()),
  narrow: createApiTokenValue(),
};
const ws = { own: randomUUID(), other: randomUUID() };
const base = randomUUID();
const project = randomUUID();
const foreign = randomUUID();
const task = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
/** Everybody for whom nothing of the base exists. */
const nobody = ["plain", "outsider", "stranger", "narrow"] as const;

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");

const sql = (text: string) => psql("postgres", text);
const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toContain("ERROR");
  return out;
};
/** Statements of the runtime role for an account, without any effect. */
const as = (who: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${statement};
ROLLBACK;`,
  );

type Json = Record<string, unknown>;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (
  who: Who,
  method: Method,
  path: string,
  body?: object | string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) => {
  const isRaw = typeof body === "string" || body instanceof Uint8Array;
  return fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body && !isRaw && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: isRaw ? body : body && JSON.stringify(body),
  });
};
async function ok<T = Json>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}
const statusOf = async (answer: Promise<Response>) => (await answer).status;

type FileInfo = Json & { id: string; name: string; version: number };
type Folder = Json & { id: string; name: string; version: number };
type List<T> = { data: T[]; nextCursor: string | null };

const at = `bases/${base}`;
const upload = async (name: string, content = "Inhalt", more = "") => {
  const file = await ok<FileInfo>(
    call("editor", "POST", `${at}/files?name=${name}${more}`, content),
    201,
  );
  await filesScanned(ws.own);
  return file;
};
const folder = (name: string, parentId?: string) =>
  ok<Folder>(
    call("editor", "POST", `${at}/file-folders`, { name, parentId }),
    201,
  );
const listed = async (who: Who = "viewer", place = at) =>
  (
    await ok<List<FileInfo>>(call(who, "GET", `${place}/files?limit=100`))
  ).data.map(({ id }) => id);
const found = async (text: string, who: Who = "viewer", more = "") =>
  (
    await ok<List<{ id: string; place: { id: string } }>>(
      call(
        who,
        "GET",
        `search?q=${text}&kind=file&workspace=${ws.own}&limit=50${more}`,
      ),
    )
  ).data.map(({ id }) => id);
const cursor = async () =>
  (await ok<List<Json>>(call("viewer", "GET", `workspaces/${ws.own}/changes`)))
    .nextCursor!;
const since = async (start: string, who: Who = "viewer") =>
  (
    await ok<List<{ type: string; id: string; kind: string; baseId?: string }>>(
      call(who, "GET", `workspaces/${ws.own}/changes?limit=100&after=${start}`),
    )
  ).data
    .filter(({ type }) => type.startsWith("file"))
    .map(({ type, id, kind, baseId }) => `${kind} ${type} ${id} ${baseId}`);
const whereIs = (id: string) =>
  sql(
    `SELECT place_id || ' ' || COALESCE(folder_id::text, 'top') FROM app.file WHERE id = '${id}'`,
  );
/** The files and folders of the base as they lie there, to show that a refusal changed nothing. */
const state = () =>
  sql(`SELECT md5((SELECT string_agg(f::text, ';' ORDER BY f.id) FROM app.file f WHERE f.base_id = '${base}')
  || (SELECT string_agg(d::text, ';' ORDER BY d.id) FROM app.file_folder d WHERE d.place_id = '${base}'))`);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (n: Name, place: string, kind: string, key: string) =>
    `('${place}', '${n === "outsider" ? ws.other : ws.own}', '${kind}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-basisdatei-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'basisdatei', '${tokens[n].hash}', 'p')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.editor}', 'eng', '${tokens.narrow.hash}', 'p', '{}', ARRAY['${project}']::uuid[]);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Basisdateien ${run}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["manager", "editor", "viewer", "plain"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Geräte'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ${[
    member("manager", base, "base", "project_manager"),
    member("editor", base, "base", "project_editor"),
    member("viewer", base, "base", "project_viewer"),
    member("outsider", foreign, "base", "project_manager"),
    member("manager", project, "project", "project_manager"),
    member("editor", project, "project", "project_editor"),
    member("plain", project, "project", "project_editor"),
  ].join(",")};
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', 'T', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1) FROM assigned;`);
});

afterAll(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
DELETE FROM app.file_finding WHERE workspace_id = '${ws.own}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
});

describe("files of a base", () => {
  it("are uploaded, read, versioned and found by everybody who may", async () => {
    const start = await cursor();
    const word = `Rechnung${run}`;
    const file = await upload("Beleg.txt", word);
    expect(file).toMatchObject({
      projectId: null,
      teamspaceId: null,
      personalId: null,
      baseId: base,
      folderId: null,
    });
    expect(await listed()).toEqual([file.id]);
    expect(await since(start)).toEqual([`upsert file ${file.id} ${base}`]);
    const content = await call("viewer", "GET", `files/${file.id}/content`);
    expect(await content.text()).toBe(word);

    // Its text is read by the worker after the scan.
    const hits = await waitFor(
      () => found(word),
      (all) => all.length > 0,
      60_000,
      500,
    );
    expect(hits).toEqual([file.id]);
    const byName = await ok<List<FileInfo>>(
      call("viewer", "GET", `${at}/files/search?name=leg.t`),
    );
    expect(byName.data.map(({ id }) => id)).toEqual([file.id]);

    const next = await ok<FileInfo>(
      call("editor", "POST", `files/${file.id}/versions`, "Neu", {
        "If-Match": "1",
      }),
      201,
    );
    await filesScanned(ws.own);
    expect(next).toMatchObject({ baseId: base, version: 2 });
    const renamed = await ok<FileInfo>(
      call("editor", "PATCH", `files/${file.id}`, {
        name: "Quittung.txt",
        currentName: "Beleg.txt",
      }),
    );
    expect(renamed).toMatchObject({ name: "Quittung.txt", baseId: base });

    const entries = await ok<List<Json>>(
      call(
        "viewer",
        "GET",
        `workspaces/${ws.own}/file-entries?place=${base}&fields=id,baseId,placeName`,
      ),
    );
    expect(entries.data).toEqual([
      { id: file.id, baseId: base, placeName: "Geräte" },
    ]);
  });

  it("arrive whole beyond 10 MB, and only once with the same key", async () => {
    const content = new Uint8Array(randomBytes(11 * 1024 * 1024));
    const headers = { "Idempotency-Key": randomUUID() };
    const send = () =>
      ok<FileInfo>(
        call("editor", "POST", `${at}/files?name=gross.bin`, content, headers),
        201,
      );
    const first = await send();
    expect(first.size).toBe(content.byteLength);
    expect((await send()).id).toBe(first.id);
    await filesScanned(ws.own);
  });

  it("stay with whoever uploaded them when something is found", async () => {
    const before = await listed();
    const file = await upload("Fund.txt", EICAR);
    expect(await listed()).toEqual(before);
    expect(await listed("editor")).toContain(file.id);
    for (const [who, status] of [
      ["viewer", 404],
      ["editor", 403],
    ] as const) {
      expect(await statusOf(call(who, "GET", `files/${file.id}/content`))).toBe(
        status,
      );
    }
  });

  it("lie in folders", async () => {
    const start = await cursor();
    const outer = await folder("Belege");
    expect(outer).toMatchObject({ baseId: base, projectId: null, path: [] });
    const inner = await folder("2026", outer.id);
    const file = await upload("Innen.txt", "x", `&folder=${inner.id}`);
    expect(whereIs(file.id)).toBe(`${base} ${inner.id}`);
    expect(await since(start)).toEqual([
      `upsert file_folder ${outer.id} ${base}`,
      `upsert file_folder ${inner.id} ${base}`,
      `upsert file ${file.id} ${base}`,
    ]);
    const renamed = await ok<Folder>(
      call("editor", "PATCH", `file-folders/${inner.id}`, {
        version: 1,
        name: "2027",
      }),
    );
    expect(renamed).toMatchObject({ name: "2027", baseId: base });
    expect(
      await statusOf(call("editor", "DELETE", `file-folders/${inner.id}`)),
    ).toBe(409);
    await ok(
      call("editor", "POST", "files/move", { files: [file.id], baseId: base }),
    );
    expect(whereIs(file.id)).toBe(`${base} top`);
    await ok(call("editor", "DELETE", `file-folders/${inner.id}`));
  });

  it("do not exist for anybody else, whichever way they ask", async () => {
    const start = await cursor();
    const file = await upload("Geheim.txt", `Geheim${run}`);
    const box = await folder("Geheim");
    expect(await since(start)).toHaveLength(2);
    const before = state();
    for (const who of nobody) {
      for (const [method, path, body] of [
        ["GET", `${at}/files`],
        ["GET", `${at}/files/search?name=e`],
        ["GET", `${at}/trash/files`],
        ["POST", `${at}/files?name=x.txt`, "x"],
        ["POST", `${at}/file-folders`, { name: "x" }],
        ["GET", `files/${file.id}`],
        ["GET", `files/${file.id}/content`],
        ["GET", `files/${file.id}/usages`],
        ["PATCH", `files/${file.id}`, { name: "x", currentName: "Geheim.txt" }],
        ["GET", `file-folders/${box.id}`],
        ["PATCH", `file-folders/${box.id}`, { version: 1, name: "x" }],
        ["DELETE", `file-folders/${box.id}`],
        ["POST", "files/move", { files: [file.id], projectId: project }],
        [
          "POST",
          "files/move/preview",
          { folders: [box.id], projectId: project },
        ],
        ["POST", "files/delete", { files: [file.id] }],
        ["POST", "files/delete/preview", { files: [file.id] }],
        ["POST", "files/restore", { files: [file.id] }],
      ] as [Method, string, (object | string)?][]) {
        expect(
          await statusOf(call(who, method, path, body)),
          `${who} ${method} ${path}`,
        ).toBe(404);
      }
      expect(await found(`Geheim${run}`, who), who).toEqual([]);
    }
    // Members of the workspace, whose lists just lack it.
    for (const who of ["plain", "narrow"] as const) {
      const entries = await ok<List<Json>>(
        call(
          who,
          "GET",
          `workspaces/${ws.own}/file-entries?place=${base},${project}`,
        ),
      );
      expect(entries.data, who).toEqual([]);
      expect(await since(start, who), who).toEqual([]);
    }
    expect(state()).toBe(before);
  });

  it("are only read by whoever may not edit there", async () => {
    const file = (await listed())[0]!;
    const box = await folder("Nur lesen");
    const before = state();
    for (const [method, path, body] of [
      ["GET", `${at}/trash/files`],
      ["POST", `${at}/files?name=x.txt`, "x"],
      ["POST", `${at}/file-folders`, { name: "x" }],
      ["PATCH", `files/${file}`, { name: "x", currentName: "x" }],
      ["PATCH", `file-folders/${box.id}`, { version: 1, name: "x" }],
      ["DELETE", `file-folders/${box.id}`],
      ["POST", "files/move", { files: [file], baseId: base }],
      ["POST", "files/delete", { files: [file] }],
    ] as [Method, string, (object | string)?][]) {
      expect(
        await statusOf(call("viewer", method, path, body)),
        `${method} ${path}`,
      ).toBe(403);
    }
    expect(state()).toBe(before);
  });

  it("are kept from others by the database itself", async () => {
    const file = (await listed())[0]!;
    const seen = `SELECT (SELECT count(*) FROM app.file WHERE base_id = '${base}') > 0,
      (SELECT count(*) FROM app.file_version WHERE file_id = '${file}') > 0,
      (SELECT count(*) FROM app.file_folder WHERE place_id = '${base}') > 0`;
    expect(as("viewer", seen)).toBe("t|t|t");
    for (const who of ["plain", "outsider", "stranger"] as const) {
      expect(as(who, seen), who).toBe("f|f|f");
    }
    for (const who of ["viewer", "plain", "outsider", "stranger"] as const) {
      for (const statement of [
        `INSERT INTO app.file (workspace_id, base_id, name, created_by, only_for)
          VALUES ('${ws.own}', '${base}', 'x', '${ids[who]}', '${ids[who]}')`,
        `INSERT INTO app.file_upload (storage_key, workspace_id, base_id, created_by)
          VALUES ('x', '${ws.own}', '${base}', '${ids[who]}')`,
        `INSERT INTO app.file_folder (workspace_id, place_id, name, created_by)
          VALUES ('${ws.own}', '${base}', 'x', '${ids[who]}')`,
        `SELECT app.move_files(ARRAY['${file}']::uuid[], '{}', '${project}', NULL)`,
        `SELECT app.rename_file('${file}', 'x')`,
        `SELECT app.record_file_change('${file}', 1, NULL, 'upsert')`,
      ]) {
        expect(as(who, statement), `${who} ${statement}`).toContain("ERROR");
      }
    }
  });
});

describe("a move", () => {
  it("leads from a project into a base and back, for whoever edits in both", async () => {
    const made = await ok<FileInfo>(
      call("editor", "POST", `projects/${project}/files?name=Weg.txt`, "Weg"),
      201,
    );
    await filesScanned(ws.own);
    const box = await ok<Folder>(
      call("editor", "POST", `projects/${project}/file-folders`, {
        name: "Kiste",
      }),
      201,
    );
    await ok(
      call("editor", "POST", "files/move", {
        files: [made.id],
        projectId: project,
        folderId: box.id,
      }),
    );

    // The base and one that does not exist are the same for somebody who does not see it.
    for (const who of ["plain", "narrow"] as const) {
      for (const baseId of [base, randomUUID()]) {
        const body = { folders: [box.id], baseId };
        for (const path of ["files/move", "files/move/preview"]) {
          expect(await statusOf(call(who, "POST", path, body)), who).toBe(404);
        }
      }
    }
    const there = { folders: [box.id], baseId: base };
    const preview = await ok<Json & { newReaders: { id: string }[] }>(
      call("editor", "POST", "files/move/preview", there),
    );
    expect(preview).toMatchObject({ files: 1, folders: 1, losesAccess: true });
    expect(preview.newReaders.map(({ id }) => id)).toEqual([ids.viewer]);
    const start = await cursor();
    const moved = await ok<{ moved: { from: Json }[] }>(
      call("editor", "POST", "files/move", there),
    );
    expect(moved.moved[0]!.from).toEqual({
      projectId: project,
      teamspaceId: null,
      personalId: null,
      baseId: null,
      folderId: null,
    });
    expect(whereIs(made.id)).toBe(`${base} ${box.id}`);
    expect((await since(start)).sort()).toEqual([
      `upsert file ${made.id} ${base}`,
      `upsert file_folder ${box.id} ${base}`,
    ]);
    expect(await statusOf(call("plain", "GET", `files/${made.id}`))).toBe(404);
    const content = await call("viewer", "GET", `files/${made.id}/content`);
    expect(await content.text()).toBe("Weg");

    const back = await ok<{ moved: { from: Json }[] }>(
      call("editor", "POST", "files/move", {
        folders: [box.id],
        projectId: project,
        from: { baseId: base },
      }),
    );
    expect(back.moved[0]!.from).toMatchObject({
      baseId: base,
      projectId: null,
    });
    expect(whereIs(made.id)).toBe(`${project} ${box.id}`);
    expect(await statusOf(call("viewer", "GET", `files/${made.id}`))).toBe(404);
    expect(await statusOf(call("plain", "GET", `files/${made.id}`))).toBe(200);
  });

  it("is refused for what a task holds, and never crosses the workspace", async () => {
    const made = await ok<FileInfo>(
      call(
        "editor",
        "POST",
        `projects/${project}/files?name=Anhang.txt`,
        "Anhang",
      ),
      201,
    );
    await filesScanned(ws.own);
    const own = await upload("Bleibt.txt");
    expect(
      await statusOf(
        call("editor", "POST", `tasks/${task}/attachments`, { file: own.id }),
      ),
    ).toBe(400);
    await ok(
      call("editor", "POST", `tasks/${task}/attachments`, { file: made.id }),
      201,
    );
    const refused = await ok<{ error: { code: string } }>(
      call("editor", "POST", "files/move", { files: [made.id], baseId: base }),
      409,
    );
    expect(refused.error.code).toBe("file_attached");
    expect(whereIs(made.id)).toBe(`${project} top`);
    expect(
      await statusOf(
        call("editor", "POST", "files/move", {
          files: [own.id],
          baseId: foreign,
        }),
      ),
    ).toBe(404);
  });
});

describe("the trash", () => {
  it("takes files of a base and gives them back, also into a project", async () => {
    const box = await folder("Papier");
    const word = `Altpapier${run}`;
    const file = await upload(word, "x", `&folder=${box.id}`);
    const gone = await ok<List<Json>>(
      call("editor", "POST", "files/delete", { files: [file.id] }),
    );
    expect(gone.data[0]).toMatchObject({ id: file.id, folderId: box.id });
    expect(await listed()).not.toContain(file.id);
    expect(await statusOf(call("viewer", "GET", `files/${file.id}`))).toBe(404);
    const trash = async () =>
      (
        await ok<List<Json>>(call("editor", "GET", `${at}/trash/files`))
      ).data.map(({ id }) => id);
    expect(await trash()).toEqual([file.id]);
    expect(await found(word, "editor", "&state=deleted")).toEqual([file.id]);
    for (const who of ["viewer", "plain", "narrow"] as const) {
      expect(await found(word, who, "&state=deleted"), who).toEqual([]);
      expect(
        await statusOf(
          call(who, "POST", "files/restore", { files: [file.id] }),
        ),
        who,
      ).toBe(404);
    }

    const back = await ok<List<Json>>(
      call("editor", "POST", "files/restore", { files: [file.id] }),
    );
    expect(back.data[0]).toMatchObject({ baseId: base, folderId: box.id });
    expect(whereIs(file.id)).toBe(`${base} ${box.id}`);

    await ok(call("editor", "POST", "files/delete", { files: [file.id] }));
    const elsewhere = await ok<List<Json>>(
      call("editor", "POST", "files/restore", {
        files: [file.id],
        projectId: project,
      }),
    );
    expect(elsewhere.data[0]).toMatchObject({
      baseId: null,
      projectId: project,
    });
    await ok(call("editor", "POST", "files/delete", { files: [file.id] }));
    await ok(
      call("editor", "POST", "files/restore", {
        files: [file.id],
        baseId: base,
      }),
    );
    expect(whereIs(file.id)).toBe(`${base} top`);
  });

  it("deletes for good when its time is over", async () => {
    const file = await upload("Weg.txt");
    const key = sql(
      `SELECT storage_key FROM app.file_version WHERE file_id = '${file.id}'`,
    );
    await ok(call("editor", "POST", "files/delete", { files: [file.id] }));
    admin(`UPDATE app.file SET deleted_at = now() - interval '31 days' WHERE id = '${file.id}';
INSERT INTO app.job (type) VALUES ('files.purge');`);
    const left = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.file_version WHERE storage_key = '${key}'`,
        ),
      (count) => count === "0",
      60_000,
      200,
    );
    expect(left).toBe("0");
  });
});

describe("a base", () => {
  it("holds no pages", async () => {
    const file = await upload("Notiz.md", "# Titel");
    expect(
      await statusOf(call("editor", "POST", `files/${file.id}/page`, {})),
    ).toBe(400);
    expect(
      as(
        "editor",
        `INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by)
          SELECT gen_random_uuid(), '${ws.own}', '${base}', 1, 'x', id, '${ids.editor}' FROM app.page_type
           WHERE workspace_id = '${ws.own}' LIMIT 1`,
      ),
    ).toContain("ERROR");
  });

  it("is in the export of the workspace with its files, for who sees it", async () => {
    type InBase = { id: string; baseId: string | null };
    type Exported = Json & {
      bases: { id: string }[];
      files: InBase[];
      fileFolders: InBase[];
      notIncluded: { bases: number };
    };
    const exported = (who: Who) =>
      ok<Exported>(call(who, "GET", `workspaces/${ws.own}/export`));
    const idsOf = (query: string) =>
      sql(`SELECT string_agg(id::text, ' ' ORDER BY id) FROM ${query}`).split(
        " ",
      );
    const files = idsOf(
      `app.file WHERE base_id = '${base}' AND deleted_at IS NULL AND only_for IS NULL`,
    );
    const folders = idsOf(`app.file_folder WHERE place_id = '${base}'`);
    expect(files.length + folders.length).toBeGreaterThan(2);
    const inBase = (all: InBase[]) =>
      all.flatMap(({ id, baseId }) => (baseId === base ? id : []));
    const seen = await exported("viewer");
    expect(seen.bases).toMatchObject([{ id: base }]);
    expect(seen.notIncluded.bases).toBe(0);
    expect(inBase(seen.files)).toEqual(files);
    expect(inBase(seen.fileFolders)).toEqual(folders);

    const without = await exported("plain");
    expect(without.notIncluded.bases).toBe(1);
    const text = JSON.stringify(without);
    for (const id of [base, ...files, ...folders]) {
      expect(text).not.toContain(id);
    }
  });

  it("only lets its files be read while it is archived", async () => {
    const file = await upload("Fest.txt", "Fest");
    const trashed = await upload("Weggelegt.txt");
    const box = await folder("Fest");
    const inProject = await ok<FileInfo>(
      call("editor", "POST", `projects/${project}/files?name=Neu.txt`, "x"),
      201,
    );
    await filesScanned(ws.own);
    await ok(call("editor", "POST", "files/delete", { files: [trashed.id] }));
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base}';`);
    const before = state();
    for (const [method, path, body, headers] of [
      ["POST", `${at}/files?name=x.txt`, "x"],
      ["POST", `files/${file.id}/versions`, "x", { "If-Match": "1" }],
      [
        "POST",
        `files/${file.id}/versions/1/restore`,
        undefined,
        { "If-Match": "1" },
      ],
      ["PATCH", `files/${file.id}`, { name: "x", currentName: "Fest.txt" }],
      ["POST", `${at}/file-folders`, { name: "x" }],
      ["PATCH", `file-folders/${box.id}`, { version: 1, name: "x" }],
      ["DELETE", `file-folders/${box.id}`],
      ["POST", "files/move", { files: [file.id], projectId: project }],
      [
        "POST",
        "files/move/preview",
        { files: [file.id], baseId: base, folderId: box.id },
      ],
      ["POST", "files/move", { files: [inProject.id], baseId: base }],
      ["POST", "files/delete", { files: [file.id] }],
      ["POST", "files/delete/preview", { files: [file.id] }],
      ["POST", "files/restore", { files: [trashed.id] }],
      [
        "POST",
        "files/restore/preview",
        { files: [trashed.id], projectId: project },
      ],
    ] as [Method, string, (object | string)?, Record<string, string>?][]) {
      expect(
        await statusOf(call("editor", method, path, body, headers)),
        `${method} ${path}`,
      ).toBe(409);
    }
    expect(state()).toBe(before);
    expect(await listed()).toContain(file.id);
    const content = await call("viewer", "GET", `files/${file.id}/content`);
    expect(await content.text()).toBe("Fest");
    // The database refuses what would go around the operations.
    for (const statement of [
      `SELECT app.move_files(ARRAY['${file.id}']::uuid[], '{}', '${project}', NULL)`,
      `SELECT app.move_files(ARRAY['${inProject.id}']::uuid[], '{}', '${base}', NULL)`,
      `INSERT INTO app.file_folder (workspace_id, place_id, name, created_by)
        VALUES ('${ws.own}', '${base}', 'x', '${ids.editor}')`,
    ]) {
      expect(as("editor", statement), statement).toContain("archived");
    }

    admin(`UPDATE app.base SET archived_at = NULL WHERE id = '${base}';`);
    await ok(call("editor", "POST", "files/restore", { files: [trashed.id] }));
    expect(whereIs(trashed.id)).toBe(`${base} top`);
  });

  it("takes its files along into the trash and brings them back", async () => {
    const all = await listed();
    const [file] = all;
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${base}', '${ws.own}', 'base');`,
    );
    for (const path of [
      `${at}/files`,
      `${at}/trash/files`,
      `files/${file}`,
      `files/${file}/content`,
    ]) {
      expect(await statusOf(call("manager", "GET", path)), path).toBe(404);
    }
    expect(
      await statusOf(call("manager", "POST", `${at}/files?name=x.txt`, "x")),
    ).toBe(404);
    const entries = await ok<List<Json>>(
      call("manager", "GET", `workspaces/${ws.own}/file-entries?place=${base}`),
    );
    expect(entries.data).toEqual([]);
    admin(`DELETE FROM app.trashed_place WHERE place_id = '${base}';`);
    expect(await listed()).toEqual(all);
  });
});
