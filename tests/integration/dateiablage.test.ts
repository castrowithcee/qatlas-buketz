import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Folders for files and what is done with both, against the running stack. Most files are rows
// without a content, only the uploads are real.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages every place of the workspace under test
  "editor", // edits both projects and the teamspace, does not see the hidden one
  "writer", // edits the first project alone
  "viewer", // reads the first project alone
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
const second = randomUUID();
const teamspace = randomUUID();
const hidden = randomUUID();
const archived = randomUUID();
const foreign = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

type Folder = {
  id: string;
  name: string;
  version: number;
  parentId: string | null;
  projectId: string | null;
  teamspaceId: string | null;
  path: { id: string; name: string }[];
};
type Entry = { kind: string; id: string; name: string; [key: string]: unknown };
type Page<T> = { data: T[]; nextCursor: string | null };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const call = (
  method: Method,
  path: string,
  who: Name = "editor",
  body?: object | string | ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
) => {
  const isRaw = typeof body === "string" || body instanceof ReadableStream;
  return fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body && !isRaw && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: isRaw ? body : body && JSON.stringify(body),
    ...(body instanceof ReadableStream && { duplex: "half" }),
  } as RequestInit);
};
async function ok<T>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}
async function refused(
  answer: Promise<Response>,
  status: number,
  code?: string,
) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  if (code) expect(body.error.code).toBe(code);
  return body.error as Record<string, unknown>;
}

const key = () => {
  const k = randomBytes(16).toString("hex");
  return `${k.slice(0, 2)}/${k.slice(2, 4)}/${k}`;
};
/** A released file without content, or one that only `onlyFor` sees. */
function file(
  name: string,
  {
    place = project,
    folder = null as string | null,
    versions = 1,
    onlyFor = null as Name | null,
    state = "",
  } = {},
): string {
  const id = randomUUID();
  const column = place === teamspace ? "teamspace_id" : "project_id";
  const by = `'${ids[onlyFor ?? "manager"]}'`;
  const found = state === "blocked" ? "now(), 'Eicar'" : "NULL, NULL";
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.file (id, workspace_id, ${column}, folder_id, name, version, only_for, created_by)
  VALUES ('${id}', '${ws.own}', '${place}', ${folder ? `'${folder}'` : "NULL"}, '${name}', ${versions}, ${onlyFor ? by : "NULL"}, ${by});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, created_by, scan_tried_at, scanned_at, threat)
  VALUES ${Array.from({ length: versions }, (_, i) => `('${id}', '${ws.own}', ${i + 1}, '${name}', 'application/octet-stream', 5, repeat('0', 64), '${key()}', '${state || (onlyFor ? "pending" : "unscanned")}', ${by}, clock_timestamp(), ${found})`).join(",")};
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const placePath = (place: string) =>
  place === teamspace ? `teamspaces/${place}` : `projects/${place}`;
const folder = (
  name: string,
  {
    place = project,
    parentId = undefined as string | undefined,
    who = undefined as Name | undefined,
  } = {},
) =>
  ok<Folder>(
    call("POST", `${placePath(place)}/file-folders`, who, { name, parentId }),
    201,
  );
/** Where a file is: its place and folder. */
const whereIs = (fileId: string) =>
  sql(
    `SELECT place_id || ' ' || COALESCE(folder_id::text, 'top') FROM app.file WHERE id = '${fileId}'`,
  );
const folderIs = (folderId: string) =>
  sql(
    `SELECT place_id || ' ' || COALESCE(parent_id::text, 'top') FROM app.file_folder WHERE id = '${folderId}'`,
  );
const at = (place: string, folderId = "top") => `${place} ${folderId}`;
/** Others wait for ever here, so that filesScanned() would not end. */
async function scanned(fileId: string) {
  const pending = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.file_version WHERE file_id = '${fileId}' AND scan_state = 'pending'`,
      ),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(pending).toBe("0");
}

const entries = async (query: Record<string, string> = {}, who?: Name) =>
  ok<Page<Entry>>(
    call(
      "GET",
      `workspaces/${ws.own}/file-entries?${new URLSearchParams({ limit: "100", ...query })}`,
      who,
    ),
  );
const listed = async (query?: Record<string, string>, who?: Name) =>
  (await entries(query, who)).data.map(({ id }) => id);

type Moved = {
  files: number;
  folders: number;
  moved: {
    kind: string;
    id: string;
    from: {
      projectId: string | null;
      teamspaceId: string | null;
      folderId: string | null;
    };
  }[];
};
const move = (body: object, who?: Name) =>
  call("POST", "files/move", who, body);
type Preview = {
  files: number;
  folders: number;
  newReaders: { id: string }[];
  losesAccess: boolean;
  usages: { items: { id: string }[]; total: number; hidden: number };
};
const preview = (body: object, who?: Name) =>
  call("POST", "files/move/preview", who, body);

type Task = { id: string; version: number };
const task = async (...projects: string[]) => {
  let made = await ok<Task>(
    call("POST", `projects/${projects[0]}/tasks`, "manager", {
      title: `Aufgabe ${run}`,
    }),
    201,
  );
  for (const other of projects.slice(1)) {
    made = await ok<Task>(
      call("PUT", `tasks/${made.id}/projects/${other}`, "manager", {
        version: made.version,
      }),
    );
  }
  return made;
};
const attach = (to: Task, fileId: string, who: Name = "manager") =>
  ok<{ id: string }>(
    call("POST", `tasks/${to.id}/attachments`, who, { file: fileId }),
    201,
  );

type Change = {
  type: string;
  id: string;
  kind: string;
  projectId: string | null;
  teamspaceId?: string;
};
const cursorOf = async (who: Name) =>
  (await ok<Page<Change>>(call("GET", `workspaces/${ws.own}/changes`, who)))
    .nextCursor!;
const since = async (cursor: string, who: Name) =>
  (
    await ok<Page<Change>>(
      call(
        "GET",
        `workspaces/${ws.own}/changes?limit=100&after=${cursor}`,
        who,
      ),
    )
  ).data
    .map(
      ({ type, kind, id, projectId, teamspaceId }) =>
        `${kind} ${type} ${id} ${projectId ?? teamspaceId}`,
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
  const member = (
    place: string,
    kind: string,
    n: Name,
    name: string,
    workspace = ws.own,
  ) => `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(name)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-ablage-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ablage 1 ${run}'), ('${ws.other}', 'Ablage 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger" && n !== "outsider")
    .map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`)
    .join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${second}', '${ws.own}', 'B'), ('${hidden}', '${ws.own}', 'Verborgen'),
  ('${archived}', '${ws.own}', 'Alt'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[project, second, hidden, archived].map((it) =>
      member(it, "project", "manager", "project_manager"),
    ),
    member(teamspace, "teamspace", "manager", "project_manager"),
    ...[project, second, archived].map((it) =>
      member(it, "project", "editor", "project_editor"),
    ),
    member(teamspace, "teamspace", "editor", "project_editor"),
    member(project, "project", "writer", "project_editor"),
    member(project, "project", "viewer", "project_viewer"),
    member(teamspace, "teamspace", "reader", "project_viewer"),
    member(foreign, "project", "outsider", "project_manager", ws.other),
  ].join(",")};
UPDATE app.project SET archived_at = now() WHERE id = '${archived}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'ablage ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.project WHERE id = '${project}';
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}')
  || (SELECT count(*) FROM app.file_folder WHERE workspace_id = '${ws.own}');`,
  );
  // Also a project alone goes with its folders and the files in them.
  expect(out).not.toContain("ERROR");
  expect(out).toContain("left 00");
});

describe("folders", () => {
  it("are created, renamed and deleted, and everybody at the place is told", async () => {
    const [viewer, reader] = [
      await cursorOf("viewer"),
      await cursorOf("reader"),
    ];
    const outer = await folder("  Pläne ");
    expect(outer).toEqual({
      id: outer.id,
      projectId: project,
      teamspaceId: null,
      parentId: null,
      name: "Pläne",
      version: 1,
      path: [],
    });
    // Equal names are no conflict.
    const inner = await folder("Pläne", { parentId: outer.id });
    expect(inner).toMatchObject({
      parentId: outer.id,
      path: [{ id: outer.id, name: "Pläne" }],
    });
    const renamed = await ok<Folder & { before: object }>(
      call("PATCH", `file-folders/${inner.id}`, "writer", {
        version: 1,
        name: "2026",
      }),
    );
    expect(renamed).toMatchObject({
      name: "2026",
      version: 2,
      before: { name: "Pläne" },
    });
    await refused(
      call("PATCH", `file-folders/${inner.id}`, "editor", {
        version: 1,
        name: "x",
      }),
      409,
      "version_conflict",
    );
    expect(
      await ok(call("GET", `file-folders/${inner.id}`, "viewer")),
    ).toMatchObject({ name: "2026" });

    await refused(call("DELETE", `file-folders/${outer.id}`), 409, "conflict");
    expect(await ok(call("DELETE", `file-folders/${inner.id}`))).toMatchObject({
      name: "2026",
      parentId: outer.id,
    });
    await ok(call("DELETE", `file-folders/${outer.id}`));
    await refused(call("GET", `file-folders/${outer.id}`), 404);
    expect(await since(viewer, "viewer")).toEqual(
      [
        `delete file_folder ${inner.id} ${project}`,
        `delete file_folder ${outer.id} ${project}`,
        `upsert file_folder ${inner.id} ${project}`,
        `upsert file_folder ${inner.id} ${project}`,
        `upsert file_folder ${outer.id} ${project}`,
      ].sort(),
    );
    expect(await since(reader, "reader")).toEqual([]);
  });

  it("take no other names and parents, and nothing in an archived place", async () => {
    for (const name of ["", " ", "a/b", "..", "x".repeat(256)]) {
      await refused(
        call("POST", `projects/${project}/file-folders`, "editor", { name }),
        400,
      );
    }
    const other = await folder("anderswo", { place: teamspace });
    for (const parentId of [other.id, randomUUID()]) {
      const error = await refused(
        call("POST", `projects/${project}/file-folders`, "editor", {
          name: "x",
          parentId,
        }),
        400,
      );
      expect(error.field).toBe("parentId");
    }
    await refused(
      call("POST", `projects/${archived}/file-folders`, "editor", {
        name: "x",
      }),
      409,
    );
    // The database holds that as well.
    const insert = (place: string, parent: string) =>
      psqlSession(
        "postgres",
        `INSERT INTO app.file_folder (workspace_id, place_id, parent_id, name) VALUES ('${ws.own}', '${place}', ${parent}, 'x');`,
      );
    expect(insert(project, `'${other.id}'`)).toContain("ERROR");
    expect(insert(archived, "NULL")).toContain("archived");
    const lost = file("x");
    expect(
      psqlSession(
        "postgres",
        `UPDATE app.file SET folder_id = '${other.id}' WHERE id = '${lost}';`,
      ),
    ).toContain("ERROR");
  });

  it("never lie in themselves, and not too deep", async () => {
    const chain = [await folder("1")];
    for (let depth = 2; depth <= 20; depth++) {
      chain.push(await folder(String(depth), { parentId: chain.at(-1)!.id }));
    }
    const [first, inner, last] = [chain[0]!, chain[1]!, chain.at(-1)!];
    await refused(
      call("POST", `projects/${project}/file-folders`, "editor", {
        name: "21",
        parentId: last.id,
      }),
      409,
    );
    for (const folderId of [first.id, inner.id, last.id]) {
      const into = { folders: [first.id], projectId: project, folderId };
      expect((await refused(move(into), 409)).message).toContain("itself");
      expect((await refused(preview(into), 409)).message).toContain("itself");
    }
    const beside = await folder("daneben");
    const error = await refused(
      move({ folders: [first.id], projectId: project, folderId: beside.id }),
      409,
    );
    expect(error.message).toContain("deep");
    expect(folderIs(first.id)).toBe(at(project));

    // Two moves that would close a circle together.
    const [a, b] = [await folder("a"), await folder("b")];
    const into = (one: Folder, other: Folder) =>
      move({ folders: [one.id], projectId: project, folderId: other.id });
    const answers = await Promise.all([into(a, b), into(b, a)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it("are deleted although somebody else has a hidden file there", async () => {
    const it = await folder("scheinbar leer");
    const waiting = file("geheim", { folder: it.id, onlyFor: "manager" });
    const [manager, editor] = [
      await cursorOf("manager"),
      await cursorOf("editor"),
    ];
    // Whoever sees the file may not delete the folder.
    await refused(call("DELETE", `file-folders/${it.id}`, "manager"), 409);
    const answer = await ok(call("DELETE", `file-folders/${it.id}`));
    expect(JSON.stringify(answer)).not.toContain(waiting);
    expect(whereIs(waiting)).toBe(at(project));
    const gone = `delete file_folder ${it.id} ${project}`;
    expect(await since(editor, "editor")).toEqual([gone]);
    expect(await since(manager, "manager")).toEqual(
      [gone, `upsert file ${waiting} ${project}`].sort(),
    );
  });
});

describe("the list", () => {
  it("shows folders before files, of all places or one of them, page by page", async () => {
    const mine = await folder(`b-${run}`, { place: second });
    const deep = await folder("tief", { place: second, parentId: mine.id });
    const theirs = await folder(`A-${run}`, { place: teamspace });
    const files = [
      file(`a-${run}`, { place: second }),
      file(`B-${run}`, { place: teamspace }),
      file(`c-${run}`, { place: second }),
    ];
    const inside = file("innen", { place: second, folder: mine.id });
    const secret = file("verborgen", { place: hidden });

    const place = `${second},${teamspace}`;
    const all = (await listed({ place })).filter((id) =>
      [mine.id, theirs.id, ...files].includes(id),
    );
    expect(all).toEqual([theirs.id, mine.id, ...files]);
    expect(await listed({ place: second })).toEqual([
      mine.id,
      files[0],
      files[2],
    ]);
    expect(await listed({ folder: mine.id })).toEqual([deep.id, inside]);
    expect(await listed({ place: second, kind: "folder" })).toEqual([mine.id]);
    expect(await listed({ folder: mine.id, kind: "file" })).toEqual([inside]);
    const everything = await listed();
    expect(everything).toEqual(expect.arrayContaining(all));
    expect(everything).not.toContain(inside);
    // A place that is hidden is like one that does not exist.
    expect(everything).not.toContain(secret);
    for (const unknown of [hidden, foreign, randomUUID()]) {
      expect(await listed({ place: unknown })).toEqual([]);
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<Entry> = await entries({
        place,
        limit: "1",
        ...(cursor && { cursor }),
      });
      seen.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(await listed({ place }));

    const fields = Object.keys(
      (await entries({ folder: mine.id })).data[0]!,
    ).join();
    expect(fields).toBe(
      "kind,id,name,projectId,teamspaceId,entries,size,scanStatus",
    );
    const detailed = (who?: Name) =>
      entries(
        {
          place: teamspace,
          fields:
            "id,kind,entries,size,version,placeName,folderId,contentType,addedBy,addedOn,addedAt",
        },
        who,
      );
    const rowOf = async (id: string, who?: Name) =>
      (await detailed(who)).data.find((entry) => entry.id === id);
    expect(await rowOf(theirs.id)).toMatchObject({
      kind: "folder",
      entries: 0,
      size: null,
      placeName: "T",
      folderId: null,
      addedBy: { id: ids.editor, name: "editor" },
      addedAt: expect.stringMatching(/Z$/),
    });
    expect(await rowOf(files[1]!)).toMatchObject({
      kind: "file",
      entries: null,
      size: 5,
      version: 1,
      contentType: "application/octet-stream",
      addedBy: { id: ids.manager, name: "manager" },
    });
    // Who worked when stays with those who may see the history.
    expect(await rowOf(files[1]!, "reader")).toMatchObject({
      addedBy: null,
      addedAt: null,
      addedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
    });
  });

  it("shows what is not released only to whoever uploaded it", async () => {
    const it = await folder("Prüfung");
    const waiting = file("wartet", { folder: it.id, onlyFor: "manager" });
    const blocked = file("gesperrt", {
      folder: it.id,
      onlyFor: "manager",
      state: "blocked",
    });
    const own = await entries(
      { folder: it.id, fields: "id,scanStatus,finding" },
      "manager",
    );
    expect(own.data).toEqual([
      {
        id: blocked,
        scanStatus: "blocked",
        finding: { version: 1, name: "gesperrt", threat: "Eicar" },
      },
      { id: waiting, scanStatus: "pending", finding: null },
    ]);
    expect(await listed({ folder: it.id })).toEqual([]);
    const countFor = async (who: Name) =>
      (await entries({ place: project }, who)).data.find(
        ({ id }) => id === it.id,
      )!.entries;
    expect(await countFor("manager")).toBe(2);
    expect(await countFor("editor")).toBe(0);
  });

  it("stays quick with thousands of files in a folder", async () => {
    const full = await folder("voll", { place: teamspace });
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.file (id, workspace_id, teamspace_id, folder_id, name, created_by)
  SELECT gen_random_uuid(), '${ws.own}', '${teamspace}', '${full.id}', 'n' || lpad(n::text, 5, '0'), '${ids.manager}'
    FROM generate_series(1, 5000) n;
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_tried_at)
  SELECT f.id, f.workspace_id, 1, f.name, 'text/plain', 1, repeat('0', 64), 'aa/bb/' || replace(f.id::text, '-', ''), clock_timestamp()
    FROM app.file f WHERE f.folder_id = '${full.id}';
COMMIT;
ANALYZE app.file;`,
    );
    expect(out).not.toContain("ERROR");
    const top = await entries({ place: teamspace, kind: "folder" }, "reader");
    expect(top.data.find(({ id }) => id === full.id)!.entries).toBe(100);
    let page = await entries({ folder: full.id }, "reader");
    for (let n = 1; n < 40; n++) {
      page = await entries(
        { folder: full.id, cursor: page.nextCursor! },
        "reader",
      );
    }
    expect(page.data[0]!.name).toBe("n03901");
    expect(page.data).toHaveLength(100);
    const error = await refused(
      move({ folders: [full.id], projectId: second }),
      409,
    );
    expect(error.message).toContain("2000");
    // Inside its place a folder may be as full as it likes.
    const into = await folder("darüber", { place: teamspace });
    const moved = await ok<Moved>(
      move({
        folders: [full.id],
        teamspaceId: teamspace,
        folderId: into.id,
      }),
    );
    expect(moved).toMatchObject({ files: 0, folders: 1 });
  });
});

describe("uploading into a folder", () => {
  const url = (folderId?: string, place = project) =>
    `${placePath(place)}/files?${new URLSearchParams({ name: "neu.txt", ...(folderId && { folder: folderId }) })}`;
  /** Sends a content whose end only comes after something else has happened. */
  async function during(
    path: string,
    what: () => Promise<unknown>,
    headers?: Record<string, string>,
  ) {
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const bytes = (text: string) => new TextEncoder().encode(text);
    const pending = () =>
      Number(
        sql(
          `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
        ),
      );
    const before = pending();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(bytes("Anfang"));
        await gate;
        controller.enqueue(bytes(" und Ende"));
        controller.close();
      },
    });
    const answer = call("POST", path, "editor", body, headers);
    try {
      const begun = await waitFor(
        async () => pending(),
        (count) => count > before,
        30_000,
        100,
      );
      expect(begun).toBeGreaterThan(before);
      await what();
    } finally {
      go();
    }
    return ok<{ id: string; folderId: string | null }>(answer, 201);
  }

  it("puts the file there, and only into a folder of the place", async () => {
    const it = await folder("Eingang", { place: teamspace });
    const added = await ok<Entry>(
      call("POST", url(it.id, teamspace), "editor", "Inhalt"),
      201,
    );
    expect(added).toMatchObject({ folderId: it.id, teamspaceId: teamspace });
    expect(await listed({ folder: it.id })).toEqual([added.id]);
    for (const wrong of [it.id, randomUUID()]) {
      const error = await refused(
        call("POST", url(wrong), "editor", "Inhalt"),
        400,
      );
      expect(error.field).toBe("folder");
    }
    await refused(call("POST", url("x"), "editor", "Inhalt"), 400);
  });

  it("loses nothing when the folder goes meanwhile", async () => {
    const gone = await folder("gleich weg");
    const first = await during(url(gone.id), () =>
      ok(call("DELETE", `file-folders/${gone.id}`)),
    );
    expect(whereIs(first.id)).toBe(at(project));

    const moving = await folder("zieht um");
    const other = await during(url(moving.id), () =>
      ok(move({ folders: [moving.id], teamspaceId: teamspace })),
    );
    expect(whereIs(other.id)).toBe(at(project));

    const deeper = await folder("wird eingeordnet");
    const parent = await folder("Oberordner");
    const third = await during(url(deeper.id), () =>
      ok(
        move({
          folders: [deeper.id],
          projectId: project,
          folderId: parent.id,
        }),
      ),
    );
    expect(whereIs(third.id)).toBe(at(project, deeper.id));
  });

  it("follows a file that goes elsewhere while its new version arrives", async () => {
    const it = file("wandert.txt");
    const target = await folder("Ziel", { place: teamspace });
    await during(
      `files/${it}/versions`,
      () =>
        ok(move({ files: [it], teamspaceId: teamspace, folderId: target.id })),
      { "If-Match": '"1"' },
    );
    expect(whereIs(it)).toBe(at(teamspace, target.id));
    await scanned(it);
    expect(await ok(call("GET", `files/${it}`, "reader"))).toMatchObject({
      version: 2,
      name: "wandert.txt",
    });
  });
});

describe("renaming a file", () => {
  const rename = (id: string, name: string, currentName: string, who?: Name) =>
    call("PATCH", `files/${id}`, who, { name, currentName });

  it("adds no version and protects the change of somebody else", async () => {
    const it = file("alt.txt", { versions: 2 });
    const cursor = await cursorOf("viewer");
    const renamed = await ok(rename(it, " neu.txt ", "alt.txt", "writer"));
    expect(renamed).toMatchObject({
      name: "neu.txt",
      version: 2,
      before: { name: "alt.txt" },
    });
    expect(await ok(call("GET", `files/${it}`, "viewer"))).toMatchObject({
      name: "neu.txt",
      version: 2,
    });
    expect(await since(cursor, "viewer")).toEqual([
      `upsert file ${it} ${project}`,
    ]);
    expect(
      sql(
        `SELECT title FROM app.search_entry WHERE kind = 'file' AND object_id = '${it}'`,
      ),
    ).toBe("neu.txt");
    const error = await refused(rename(it, "anders.txt", "alt.txt"), 409);
    expect(error.field).toBe("currentName");
    for (const name of ["", "a/b", ".."]) {
      await refused(rename(it, name, "neu.txt"), 400);
    }
    // The way back.
    await ok(rename(it, "alt.txt", "neu.txt"));
  });

  it("holds until a later version brings a name of its own", async () => {
    const it = file("erst.txt");
    const addVersion = async (version: number, name?: string) => {
      await ok(
        call(
          "POST",
          `files/${it}/versions${name ? `?name=${name}` : ""}`,
          "editor",
          "Inhalt",
          { "If-Match": `"${version}"` },
        ),
        201,
      );
    };
    await ok(rename(it, "zweit.txt", "erst.txt"));
    await addVersion(1);
    await scanned(it);
    const nameNow = async () =>
      (await ok<Entry>(call("GET", `files/${it}`, "viewer"))).name;
    expect(await nameNow()).toBe("zweit.txt");
    await addVersion(2, "dritt.txt");
    await scanned(it);
    expect(await nameNow()).toBe("dritt.txt");

    // One that still waits does not bring the former name back.
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, created_by, scan_tried_at)
  VALUES ('${it}', '${ws.own}', 9, 'dritt.txt', 'text/plain', 0, repeat('0', 64), '${key()}', 'pending', '${ids.writer}', clock_timestamp());`,
    );
    expect(out).not.toContain("ERROR");
    await ok(rename(it, "viert.txt", "dritt.txt"));
    psqlSession(
      "buketz_app",
      `SELECT app.record_file_scan('${it}', 9, 'clean', NULL);`,
    );
    expect(await ok(call("GET", `files/${it}`, "viewer"))).toMatchObject({
      name: "viert.txt",
      version: 9,
    });
  });
});

describe("moving", () => {
  it("orders inside a place at once, and back", async () => {
    const target = await folder("hinein");
    const [one, two] = [file("eins"), file("zwei")];
    const sub = await folder("Unterordner");
    const inside = file("innen", { folder: sub.id });
    const cursor = await cursorOf("viewer");
    const body = {
      files: [one, two],
      folders: [sub.id],
      projectId: project,
      folderId: target.id,
    };
    expect(await ok<Preview>(preview(body, "writer"))).toMatchObject({
      files: 2,
      folders: 1,
      newReaders: [],
      losesAccess: false,
    });
    expect(whereIs(one)).toBe(at(project));
    const moved = await ok<Moved>(move(body, "writer"));
    expect(moved).toMatchObject({ files: 2, folders: 1 });
    const top = { projectId: project, teamspaceId: null, folderId: null };
    expect(moved.moved).toHaveLength(3);
    expect(moved.moved.map(({ from }) => from)).toEqual([top, top, top]);
    expect([one, two].map(whereIs)).toEqual([
      at(project, target.id),
      at(project, target.id),
    ]);
    expect(folderIs(sub.id)).toBe(at(project, target.id));
    expect(whereIs(inside)).toBe(at(project, sub.id));
    expect(await since(cursor, "viewer")).toEqual(
      [
        `upsert file ${one} ${project}`,
        `upsert file ${two} ${project}`,
        `upsert file_folder ${sub.id} ${project}`,
      ].sort(),
    );

    // The way back, but only while they lie where the move put them.
    const back = {
      files: [one, two],
      folders: [sub.id],
      projectId: project,
      folderId: null,
      from: { projectId: project, folderId: target.id },
    };
    await ok(move({ files: [two], projectId: project }));
    await refused(move(back), 409);
    expect(whereIs(one)).toBe(at(project, target.id));
    await ok(move({ ...back, files: [one] }));
    expect(whereIs(one)).toBe(at(project));
    expect(folderIs(sub.id)).toBe(at(project));
  });

  it("takes everything in a folder to another place, all versions and the search too", async () => {
    const outer = await folder("Projektakte");
    const inner = await folder("Anlagen", { parentId: outer.id });
    const own = file("eigen", { folder: outer.id, versions: 2 });
    const deep = file("tief", { folder: inner.id });
    const waiting = file("wartet", { folder: inner.id, onlyFor: "manager" });
    const single = file("einzeln");
    const target = await folder("Archiv", { place: teamspace });
    const body = {
      files: [single],
      folders: [outer.id],
      teamspaceId: teamspace,
      folderId: target.id,
    };
    const shown = await ok<Preview>(preview(body));
    expect(shown).toMatchObject({
      files: 3,
      folders: 2,
      losesAccess: true,
      usages: { items: [], total: 0, hidden: 0 },
    });
    expect(shown.newReaders.map(({ id }) => id)).toEqual([ids.reader]);

    const cursors = {
      viewer: await cursorOf("viewer"),
      reader: await cursorOf("reader"),
      manager: await cursorOf("manager"),
    };
    expect(await ok<Moved>(move(body))).toMatchObject({
      files: 3,
      folders: 2,
      moved: [
        { kind: "file", id: single },
        { kind: "folder", id: outer.id },
      ],
    });
    expect(folderIs(outer.id)).toBe(at(teamspace, target.id));
    expect(folderIs(inner.id)).toBe(at(teamspace, outer.id));
    expect([own, deep, waiting, single].map(whereIs)).toEqual([
      at(teamspace, outer.id),
      at(teamspace, inner.id),
      at(teamspace, inner.id),
      at(teamspace, target.id),
    ]);
    const status = async (who: Name, id: string) =>
      (await call("GET", `files/${id}`, who)).status;
    expect(await status("reader", deep)).toBe(200);
    expect(await status("viewer", deep)).toBe(404);
    expect(await status("editor", waiting)).toBe(404);
    expect(
      as(
        "editor",
        `SELECT count(*) FROM app.file_version WHERE file_id = '${own}'`,
      ),
    ).toBe("2");
    expect(
      sql(
        `SELECT count(*) FROM app.search_entry WHERE kind = 'file' AND place_id = '${teamspace}' AND object_id IN ('${own}', '${deep}', '${single}')`,
      ),
    ).toBe("3");

    const lines = (kind: string, place: string) =>
      [
        ...[own, deep, single].map((id) => `${kind} file ${id} ${place}`),
        ...[outer, inner].map(({ id }) => `${kind} file_folder ${id} ${place}`),
      ].sort();
    expect(await since(cursors.viewer, "viewer")).toEqual(
      lines("delete", project),
    );
    expect(await since(cursors.reader, "reader")).toEqual(
      lines("upsert", teamspace),
    );
    expect(await since(cursors.manager, "manager")).toEqual(
      expect.arrayContaining([
        `delete file ${waiting} ${project}`,
        `upsert file ${waiting} ${teamspace}`,
      ]),
    );
  });

  it("names where the files are used, and hidden places only as a number", async () => {
    const used = file("benutzt");
    const type = sql(
      `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
    );
    const page = (place: string, title: string) =>
      ok<{ id: string }>(
        call("POST", `projects/${place}/pages`, "manager", {
          title,
          type,
          content: `::file[x]{file="${used}"}`,
        }),
        201,
      );
    const [open, secret] = [
      await page(project, "Offen"),
      await page(hidden, "Heimlich"),
    ];
    sql(
      `UPDATE app.job SET run_at = now() WHERE status = 'queued' AND type = 'page_content' AND key IN ('${open.id}', '${secret.id}')`,
    );
    const usages = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.page_file_usage WHERE file_id = '${used}'`,
        ),
      (count) => count === "2",
      60_000,
      200,
    );
    expect(usages).toBe("2");
    const shown = await ok<Preview>(
      preview({ files: [used], teamspaceId: teamspace }),
    );
    expect(shown.usages).toEqual({
      items: [{ kind: "page", id: open.id, title: "Offen" }],
      total: 1,
      hidden: 1,
    });
    expect(JSON.stringify(shown)).not.toMatch(
      new RegExp(`${hidden}|${secret.id}|Heimlich|Verborgen`),
    );
    await ok(move({ files: [used], teamspaceId: teamspace }));
    expect(
      sql(`SELECT count(*) FROM app.page_file_usage WHERE file_id = '${used}'`),
    ).toBe("2");
  });

  it("takes an attachment along, and is refused where a task would lose it", async () => {
    const shared = await task(project, second);
    const alone = await task(project);
    const both = file("Anhang");
    const attachment = await attach(shared, both);
    const kept = file("bleibt");
    await attach(alone, kept);
    const cursor = await cursorOf("viewer");

    const refusal = await refused(
      move({ files: [both, kept], projectId: second }),
      409,
      "file_attached",
    );
    expect(refusal.tasks).toEqual([{ id: alone.id, isInTrash: false }]);
    await refused(
      preview({ files: [both, kept], projectId: second }),
      409,
      "file_attached",
    );
    // No task lies in a teamspace.
    await refused(
      move({ files: [both], teamspaceId: teamspace }),
      409,
      "file_attached",
    );
    expect([both, kept].map(whereIs)).toEqual([at(project), at(project)]);

    await ok(move({ files: [both], projectId: second }));
    expect(await ok(call("GET", `attachments/${attachment.id}`))).toMatchObject(
      { project: second, file: both },
    );
    await refused(call("GET", `attachments/${attachment.id}`, "viewer"), 404);
    expect(await since(cursor, "viewer")).toEqual(
      [
        `delete file ${both} ${project}`,
        `delete task_attachment ${attachment.id} ${project}`,
      ].sort(),
    );
    const { data } = await ok<
      Page<{ field: string; oldValue: unknown; newValue: unknown }>
    >(call("GET", `tasks/${shared.id}/history?limit=100`));
    const value = { file: both, name: "Anhang" };
    expect(
      data
        .filter(({ field }) => field === "attachments")
        .map(({ oldValue, newValue }) => ({ oldValue, newValue })),
    ).toEqual([
      { oldValue: null, newValue: value },
      { oldValue: value, newValue: null },
      { oldValue: null, newValue: value },
    ]);

    // A task in the trash would come back without it.
    const version = sql(
      `SELECT version FROM app.task WHERE id = '${alone.id}'`,
    );
    await ok(
      call("DELETE", `tasks/${alone.id}`, "manager", undefined, {
        "If-Match": `"${version}"`,
      }),
    );
    const again = await refused(
      move({ files: [kept], projectId: second }),
      409,
      "file_attached",
    );
    expect(again.tasks).toEqual([{ id: alone.id, isInTrash: true }]);
  });

  it("leaves a hidden file with its attachment behind and tells nobody", async () => {
    const it = await folder("mit Verborgenem");
    const secret = file("heimlich", { folder: it.id, onlyFor: "manager" });
    await attach(await task(project), secret);
    const cursor = await cursorOf("editor");
    const body = { folders: [it.id], teamspaceId: teamspace };
    expect(await ok<Preview>(preview(body))).toMatchObject({
      files: 0,
      folders: 1,
    });
    const moved = await ok<Moved>(move(body));
    expect(moved).toMatchObject({ files: 0, folders: 1 });
    expect(whereIs(secret)).toBe(at(project));
    expect(JSON.stringify(await since(cursor, "editor"))).not.toContain(secret);
  });

  it("does not mix up with whoever attaches the file at the same time", async () => {
    for (let round = 0; round < 3; round++) {
      const it = file("gleichzeitig");
      const to = await task(project);
      const [attached, moved] = await Promise.all([
        call("POST", `tasks/${to.id}/attachments`, "writer", { file: it }),
        move({ files: [it], teamspaceId: teamspace }),
      ]);
      const outcome = `${attached.status} ${moved.status}`;
      expect(["201 409", "404 200", "400 200"]).toContain(outcome);
      expect(whereIs(it)).toBe(at(moved.status === 200 ? teamspace : project));
    }
  });

  it("happens as a whole or not at all, and not into an archived place", async () => {
    const one = file("eins");
    const elsewhere = await folder("Fremd", { place: teamspace });
    const refusals: [object, number][] = [
      [{ files: [one, randomUUID()], projectId: second }, 404],
      [{ files: [one], projectId: archived }, 409],
      [{ files: [one], projectId: hidden }, 404],
      [{ files: [one], projectId: foreign }, 404],
      [{ files: [one], projectId: second, folderId: elsewhere.id }, 400],
      [{ files: [one], projectId: second, teamspaceId: teamspace }, 400],
      [{ files: [one] }, 400],
      [{ projectId: second }, 400],
      [
        {
          files: Array.from({ length: 60 }, randomUUID),
          folders: Array.from({ length: 60 }, randomUUID),
          projectId: second,
        },
        400,
      ],
    ];
    for (const [body, status] of refusals) {
      await refused(move(body), status);
      await refused(preview(body), status);
    }
    expect(whereIs(one)).toBe(at(project));
    // Out of an archived place, and inside of it, things may go.
    const old = file("alt", { place: archived });
    await ok(move({ files: [old], projectId: second }));
    expect(whereIs(old)).toBe(at(second));
  });
});

describe("access", () => {
  const nobody = ["outsider", "stranger"] as const;

  it("refuses everything to whoever may not edit or see the place", async () => {
    const it = await folder("geschützt");
    const inside = file("geschützt.txt", { folder: it.id });
    const writes = (who: Name): [string, Promise<Response>][] => [
      [
        "create",
        call("POST", `projects/${project}/file-folders`, who, { name: "x" }),
      ],
      [
        "rename folder",
        call("PATCH", `file-folders/${it.id}`, who, { version: 1, name: "x" }),
      ],
      ["delete", call("DELETE", `file-folders/${it.id}`, who)],
      [
        "rename file",
        call("PATCH", `files/${inside}`, who, {
          name: "x",
          currentName: "geschützt.txt",
        }),
      ],
      ["move file", move({ files: [inside], projectId: project }, who)],
      ["move folder", move({ folders: [it.id], projectId: project }, who)],
      ["preview", preview({ files: [inside], projectId: project }, who)],
      [
        "upload",
        call(
          "POST",
          `projects/${project}/files?name=x&folder=${it.id}`,
          who,
          "x",
        ),
      ],
    ];
    const statuses: [Name, number][] = [
      ["viewer", 403],
      ["reader", 404],
      ["outsider", 404],
      ["stranger", 404],
    ];
    for (const [who, status] of statuses) {
      for (const [what, answer] of writes(who)) {
        const response = await answer;
        expect(response.status, `${who} ${what}`).toBe(status);
        expect(await response.text()).not.toContain("geschützt");
      }
    }
    for (const who of ["reader", ...nobody] as const) {
      await refused(call("GET", `file-folders/${it.id}`, who), 404);
      await refused(
        call("GET", `workspaces/${ws.own}/file-entries?folder=${it.id}`, who),
        404,
      );
    }
    for (const who of nobody) {
      await refused(call("GET", `workspaces/${ws.own}/file-entries`, who), 404);
    }
    expect(await listed({ folder: it.id }, "viewer")).toEqual([inside]);
    // Who edits here alone takes nothing elsewhere, and learns nothing about there.
    await refused(
      move({ files: [inside], teamspaceId: teamspace }, "writer"),
      404,
    );
    const theirs = file("dort", { place: teamspace });
    await refused(move({ files: [theirs], projectId: project }, "writer"), 404);
    expect(whereIs(inside)).toBe(at(project, it.id));
    const anonymous = await fetch(
      new URL(`/api/v1/workspaces/${ws.own}/file-entries`, baseUrl),
    );
    expect(anonymous.status).toBe(401);
  });

  it("keeps the functions of the database to those who edit in both places", async () => {
    const it = await folder("Funktionen");
    const inside = file("innen", { folder: it.id });
    await attach(await task(project), file("dran", { folder: it.id }));
    const files = `ARRAY['${inside}']::uuid[]`;
    const folders = `ARRAY['${it.id}']::uuid[]`;
    const hold = `SELECT app.hold_moving_files(${files}, ${folders})`;
    const change = `SELECT count(*) FROM app.move_files(${files}, '{}', '${teamspace}', NULL)`;
    const rename = `SELECT app.rename_file('${inside}', 'x')`;
    const drop = `SELECT app.delete_file_folder('${it.id}') IS NULL`;
    const keeping = `SELECT count(*) FROM app.tasks_keeping_files('{}', ${folders}, '${teamspace}')`;
    const giveBack = `SELECT app.return_files(${files}, ARRAY[NULL]::uuid[])`;
    expect(as("editor", hold)).toBe("");
    expect(as("editor", change)).toBe("1");
    expect(as("writer", rename)).toBe("1");
    expect(as("writer", drop)).toBe("t");
    expect(as("writer", keeping)).toBe("1");
    expect(as("writer", change)).toContain("may not move the files");
    for (const who of ["viewer", "reader", ...nobody] as const) {
      expect(as(who, hold), who).toContain("may not move the files");
      expect(as(who, change), who).toContain("may not move the files");
      expect(as(who, rename), who).toContain("may not rename the file");
      expect(as(who, drop), who).toContain("may not delete the folder");
      expect(as(who, keeping), who).toBe("0");
      expect(as(who, giveBack), who).toBe("");
    }
    const visible = `SELECT count(*) FROM app.file_folder WHERE id = '${it.id}'`;
    expect(as("viewer", visible)).toBe("1");
    for (const who of ["reader", ...nobody] as const) {
      expect(as(who, visible), who).toBe("0");
    }
    const insert = (who: Name) =>
      as(
        who,
        `INSERT INTO app.file_folder (workspace_id, place_id, name, created_by) VALUES ('${ws.own}', '${project}', 'x', '${ids[who]}')`,
      );
    expect(insert("writer")).not.toContain("ERROR");
    for (const who of ["viewer", "reader", ...nobody] as const) {
      expect(insert(who), who).toContain("row-level security");
    }
    // Nothing but the functions moves or deletes, and what they are made of is internal.
    for (const statement of [
      `UPDATE app.file_folder SET parent_id = NULL WHERE id = '${it.id}'`,
      `UPDATE app.file SET folder_id = NULL WHERE id = '${inside}'`,
      `DELETE FROM app.file_folder WHERE id = '${it.id}'`,
      `SELECT app.folders_below(${folders})`,
      `SELECT app.files_going(${files}, ${folders})`,
      `SELECT * FROM app.attachments_ending(${files}, '${teamspace}')`,
      `SELECT app.put_files(${files}, '{}', '${teamspace}')`,
    ]) {
      expect(as("manager", statement), statement).toContain(
        "permission denied",
      );
    }
    expect(whereIs(inside)).toBe(at(project, it.id));
  });
});
