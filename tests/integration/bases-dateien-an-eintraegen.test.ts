import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  getBaseTable,
  previewBaseFieldDeletion,
  restoreBaseEntry,
  restoreBaseField,
  restoreBaseTable,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import { expire, got, purge } from "./bases-papierkorb-daten";
import {
  baseUrl,
  filesScanned,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Files at the entries of a base against the running stack: attached to an entry and in a field of it. What
// deletes and restores in the base runs against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the base, the project, the hidden project and the teamspace
  "editor", // edits the base, the project and the teamspace
  "viewer", // reads the base
  "commenter", // comments in the base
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
const foreign = randomUUID();
const project = randomUUID();
const hidden = randomUUID(); // a project of the manager alone
const teamspace = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
/** Everybody for whom nothing of the base exists. */
const nobody = ["plain", "outsider", "stranger", "narrow"] as const;

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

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
type Body = object | string | Uint8Array<ArrayBuffer>;
const call = (
  who: Who,
  method: Method,
  path: string,
  body?: Body,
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
const codeOf = async (answer: Promise<Response>) =>
  ((await (await answer).json()) as { error: { code: string } }).error.code;

type FileInfo = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  version: number;
  scanStatus: string;
};
type FileList = { files: FileInfo[]; hidden: number; unavailable: number };
type Entry = {
  id: string;
  version: number;
  values: Record<string, unknown>;
  files: Record<string, FileList>;
};
type List<T> = { data: T[]; nextCursor: string | null };
type Attachments = List<FileInfo> & { hidden: number; unavailable: number };

let table: string;
let title: string;
let picture: string; // the field with files
const at = () => `bases/${base}/tables/${table}`;
const entryAt = (id: string) => `${at()}/entries/${id}`;
const newField = (name: string, more: object = { type: "file" }) =>
  call("manager", "POST", `${at()}/fields`, { name, ...more });
const create = (name: string, files: string[] = [], who: Who = "editor") =>
  ok<Entry>(
    call(who, "POST", `${at()}/entries`, {
      values: { [title]: name, ...(files.length && { [picture]: files }) },
    }),
    201,
  );
const read = (id: string, who: Who = "viewer") =>
  ok<Entry>(call(who, "GET", entryAt(id)));
const write = (
  who: Who,
  { id }: { id: string },
  version: number,
  files: string[] | null,
) =>
  call(who, "PATCH", entryAt(id), {
    version,
    values: { [picture]: files },
  });
const attach = (who: Who, entry: string, file: string) =>
  call(who, "POST", `${entryAt(entry)}/attachments`, { file });
const attached = (entry: string, who: Who = "viewer", more = "") =>
  ok<Attachments>(call(who, "GET", `${entryAt(entry)}/attachments${more}`));
const idsOf = (list: { id: string }[]) => list.map(({ id }) => id);
const listed = async (query: string, who: Who = "viewer") =>
  (
    await ok<List<{ name: string | null }>>(
      call(who, "GET", `${at()}/entries?fields=id,name&limit=100&${query}`),
    )
  ).data.flatMap(({ name }) => name ?? []);
const filter = (comparison: "eq" | "ne") =>
  `filter=${encodeURIComponent(JSON.stringify({ [picture]: { [comparison]: null } }))}`;

/** A clean file, by default at the top of the base. */
async function upload(
  name: string,
  place = `bases/${base}`,
  content: string | Uint8Array<ArrayBuffer> = "Inhalt",
  who: Who = "manager",
) {
  const { id } = await ok<FileInfo>(
    call(who, "POST", `${place}/files?name=${name}`, content),
    201,
  );
  await filesScanned(ws.own);
  return id;
}
const remove = (who: Who, file: string) =>
  ok(call(who, "POST", "files/delete", { files: [file] }));
const restore = (who: Who, file: string) =>
  ok(call(who, "POST", "files/restore", { files: [file] }));
const cursor = async () =>
  (await ok<List<Json>>(call("viewer", "GET", `workspaces/${ws.own}/changes`)))
    .nextCursor!;
const since = async (start: string, who: Who = "viewer") =>
  (
    await ok<List<{ type: string; id: string; version: number | null }>>(
      call(who, "GET", `workspaces/${ws.own}/changes?limit=100&after=${start}`),
    )
  ).data.map(({ type, id, version }) => `${type} ${id} ${version}`);
/** What entries name, to show that a refusal changed nothing. */
const state = () =>
  sql(`SELECT count(*) || ' ' || COALESCE(md5(string_agg(r::text, ';' ORDER BY r::text)), '')
        || (SELECT md5(string_agg(e::text, ';' ORDER BY e.id)) FROM app.base_entry e WHERE e.base_id = '${base}')
        FROM app.base_entry_file r WHERE r.base_id = '${base}'`);

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (n: Name, place: string, kind: string, key: string) =>
    `('${place}', '${n === "outsider" ? ws.other : ws.own}', '${kind}', '${ids[n]}', ${role(key)})`;
  const insiders = names.filter((n) => n !== "outsider" && n !== "stranger");
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-eintragsdatei-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'eintragsdatei', '${tokens[n].hash}', 'p')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.editor}', 'eng', '${tokens.narrow.hash}', 'p', '{}', ARRAY['${project}']::uuid[]);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Eintragsdateien ${run}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${insiders.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P'), ('${hidden}', '${ws.own}', 'Verborgen');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'W');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Geräte'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ${[
    member("manager", base, "base", "project_manager"),
    member("editor", base, "base", "project_editor"),
    member("viewer", base, "base", "project_viewer"),
    member("commenter", base, "base", "project_commenter"),
    member("outsider", foreign, "base", "project_manager"),
    member("manager", project, "project", "project_manager"),
    member("editor", project, "project", "project_editor"),
    member("plain", project, "project", "project_editor"),
    member("manager", hidden, "project", "project_manager"),
    member("manager", teamspace, "teamspace", "project_manager"),
    member("editor", teamspace, "teamspace", "project_editor"),
  ].join(",")};`);
  table = (
    await ok<{ id: string }>(
      call("manager", "POST", `bases/${base}/tables`, { name: "Geräte" }),
      201,
    )
  ).id;
  title = (
    await ok<List<{ id: string }>>(call("manager", "GET", `${at()}/fields`))
  ).data[0]!.id;
  picture = (await ok<{ id: string }>(newField("Bilder"), 201)).id;
});

afterAll(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
DELETE FROM app.file_finding WHERE workspace_id = '${ws.own}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
});

describe("an agent", () => {
  it("attaches a picture to an entry and puts one into its field", async () => {
    const entry = await create("Bohrer");
    const before = await read(entry.id);
    const start = await cursor();
    const image = await ok<FileInfo>(
      call("editor", "POST", `${entryAt(entry.id)}/files?name=vorn.png`, PNG),
      201,
    );
    expect(image).toEqual({
      id: image.id,
      name: "vorn.png",
      contentType: "image/png",
      size: PNG.byteLength,
      version: 1,
      scanStatus: expect.any(String),
    });
    await filesScanned(ws.own);
    // An attachment is no change of the entry, whoever shows it is told all the same.
    expect(await read(entry.id)).toEqual(before);
    const told = await since(start);
    expect(told).toContain(`base_entry_files ${entry.id} null`);
    expect(told).toContain(`file ${image.id} 1`);
    expect(told.filter((one) => one.startsWith("base_entry "))).toEqual([]);
    expect(await attached(entry.id)).toEqual({
      data: [{ ...image, scanStatus: "clean" }],
      nextCursor: null,
      hidden: 0,
      unavailable: 0,
    });
    const content = await call("viewer", "GET", `files/${image.id}/content`);
    expect(content.headers.get("content-type")).toContain("image/png");
    expect(new Uint8Array(await content.arrayBuffer())).toEqual(PNG);

    const second = await cursor();
    const inField = await ok<FileInfo>(
      call(
        "editor",
        "POST",
        `${entryAt(entry.id)}/files?name=hinten.png&field=${picture}`,
        PNG,
      ),
      201,
    );
    await filesScanned(ws.own);
    expect(await since(second)).toContain(
      `base_entry ${entry.id} ${before.version + 1}`,
    );
    const now = await read(entry.id);
    expect(now.version).toBe(before.version + 1);
    expect(now.values[picture]).toEqual([inField.id]);
    expect(now.files[picture]).toEqual({
      files: [{ ...inField, scanStatus: "clean" }],
      hidden: 0,
      unavailable: 0,
    });
    expect(idsOf((await attached(entry.id)).data)).toEqual([image.id]);
    // Both lie in the base like any other file of it.
    expect(
      sql(
        `SELECT count(*) FROM app.file WHERE base_id = '${base}' AND id IN ('${image.id}', '${inField.id}')`,
      ),
    ).toBe("2");
  });

  it("sets, orders and empties the files of a field like any other value", async () => {
    const [a, b] = [await upload("a.txt"), await upload("b.txt")];
    const entry = await create("Säge", [b, a]);
    expect(entry.values[picture]).toEqual([b, a]);
    const next = await ok<Entry>(write("editor", entry, 1, [a, b]));
    expect([next.version, next.values[picture]]).toEqual([2, [a, b]]);
    // The same list again is no change.
    expect((await ok<Entry>(write("editor", entry, 2, [a, b]))).version).toBe(
      2,
    );
    expect(await statusOf(write("editor", entry, 1, [a]))).toBe(409);
    const emptied = await ok<Entry>(write("editor", entry, 2, null));
    expect(emptied.version).toBe(3);
    expect(emptied.values).not.toHaveProperty(picture);
    expect(await statusOf(call("viewer", "GET", `files/${a}`))).toBe(200);
  });

  it("attaches files that are there, once each, and detaches them", async () => {
    const entry = await create("Hammer");
    const [a, b] = [
      await upload("eins.txt"),
      await upload("zwei.txt", `projects/${project}`),
    ];
    expect(await statusOf(attach("editor", entry.id, a))).toBe(201);
    expect(await statusOf(attach("editor", entry.id, a))).toBe(200);
    expect(await statusOf(attach("editor", entry.id, b))).toBe(201);
    const first = await attached(entry.id, "editor", "?limit=1&fields=id");
    expect(first.data).toEqual([{ id: a }]);
    const rest = await attached(
      entry.id,
      "editor",
      `?limit=1&cursor=${first.nextCursor}`,
    );
    expect([idsOf(rest.data), rest.nextCursor]).toEqual([[b], null]);
    const path = `${entryAt(entry.id)}/attachments/${a}`;
    expect(await statusOf(call("editor", "DELETE", path))).toBe(204);
    expect(await statusOf(call("editor", "DELETE", path))).toBe(404);
    expect(idsOf((await attached(entry.id, "editor")).data)).toEqual([b]);
    expect(await statusOf(call("editor", "GET", `files/${a}`))).toBe(200);
    // Deleting the entry leaves them as well.
    admin(`DELETE FROM app.base_entry WHERE id = '${entry.id}'`);
    expect(await statusOf(call("editor", "GET", `files/${b}`))).toBe(200);
  });

  it("holds no more than a hundred", async () => {
    const entry = await create("Voll");
    const one = await upload("einer.txt");
    const many = Array.from({ length: 100 }, () => randomUUID());
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES ${many.map((id, n) => `('${id}', '${ws.own}', '${base}', 'viele-${n}')`).join(",")};
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  SELECT id, workspace_id, 1, name, 'text/plain', 0, repeat('0', 64), substr(k, 1, 2) || '/' || substr(k, 3, 2) || '/' || k, 'unscanned'
    FROM (SELECT f.*, md5(f.id::text) AS k FROM app.file f WHERE f.base_id = '${base}' AND f.name LIKE 'viele-%') f;
INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, field_id, file_id, position)
  SELECT workspace_id, base_id, '${entry.id}', NULL, id, 1 FROM app.file WHERE base_id = '${base}' AND name LIKE 'viele-%';
COMMIT;`);
    expect(await statusOf(attach("editor", entry.id, one))).toBe(409);
    expect(
      await statusOf(
        call("editor", "POST", `${entryAt(entry.id)}/files?name=x.txt`, "x"),
      ),
    ).toBe(409);
    expect(await statusOf(write("editor", entry, 1, [...many, one]))).toBe(400);
    const full = await ok<Entry>(write("editor", entry, 1, many));
    expect(full.values[picture]).toEqual(many);
    admin(
      `DELETE FROM app.file WHERE base_id = '${base}' AND name LIKE 'viele-%'`,
    );
  });
});

describe("whoever may not", () => {
  const ways = (entry: string, file: string) =>
    [
      ["POST", `${entryAt(entry)}/attachments`, { file }],
      ["DELETE", `${entryAt(entry)}/attachments/${file}`],
      ["POST", `${entryAt(entry)}/files?name=x.txt`, "x"],
      ["POST", `${entryAt(entry)}/files?name=x.txt&field=${picture}`, "x"],
      ["PATCH", entryAt(entry), { version: 1, values: { [picture]: [] } }],
    ] as [Method, string, Body?][];
  const statements = (entry: string, file: string) => [
    `SELECT app.attach_entry_file('${entry}', '${file}')`,
    `SELECT app.detach_entry_file('${entry}', '${file}')`,
    `SELECT * FROM app.hold_entry_files('${table}', '[{"id": "${entry}", "files": {"${picture}": []}}]')`,
    `SELECT * FROM app.set_entry_files('${table}', '[{"id": "${entry}", "files": {"${picture}": []}}]')`,
    `INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, field_id, file_id, position)
      VALUES ('${ws.own}', '${base}', '${entry}', NULL, '${file}', 1)`,
    `UPDATE app.base_entry_file SET position = 1`,
    `DELETE FROM app.base_entry_file`,
  ];

  it("edit only reads the files, a commenter as well", async () => {
    const file = await upload("Lesen.txt");
    const entry = await create("Lesen", [file]);
    await ok(attach("editor", entry.id, file), 201);
    const before = state();
    for (const who of ["viewer", "commenter"] as const) {
      expect((await read(entry.id, who)).values[picture]).toEqual([file]);
      expect(idsOf((await attached(entry.id, who)).data)).toEqual([file]);
      for (const [method, path, body] of ways(entry.id, file)) {
        expect(
          await statusOf(call(who, method, path, body)),
          `${who} ${method} ${path}`,
        ).toBe(403);
      }
      for (const statement of statements(entry.id, file)) {
        expect(as(who, statement), `${who} ${statement}`).toContain("ERROR");
      }
    }
    expect(state()).toBe(before);
  });

  it("see the base learns nothing, neither from the API nor from the database", async () => {
    const file = await upload("Geheim.txt");
    const entry = await create("Geheim", [file]);
    await ok(attach("editor", entry.id, file), 201);
    const before = state();
    for (const who of nobody) {
      for (const [method, path, body] of [
        ["GET", entryAt(entry.id)],
        ["GET", `${entryAt(entry.id)}/attachments`],
        ...ways(entry.id, file),
      ] as [Method, string, Body?][]) {
        expect(
          await statusOf(call(who, method, path, body)),
          `${who} ${method} ${path}`,
        ).toBe(404);
      }
    }
    for (const who of ["plain", "outsider", "stranger"] as const) {
      expect(as(who, "SELECT count(*) FROM app.base_entry_file"), who).toBe(
        "0",
      );
      expect(
        as(
          who,
          `SELECT count(*) FROM app.base_entry_files('${table}', ARRAY['${entry.id}']::uuid[], ARRAY['${picture}']::uuid[])`,
        ),
        who,
      ).toBe("0");
      for (const statement of statements(entry.id, file)) {
        expect(as(who, statement), `${who} ${statement}`).toContain("ERROR");
      }
    }
    expect(state()).toBe(before);
  });

  it("name an entry of another table or base", async () => {
    const file = await upload("Bindung.txt");
    const entry = await create("Bindung");
    const other = await ok<{ id: string }>(
      call("manager", "POST", `bases/${base}/tables`, { name: "Andere" }),
      201,
    );
    const before = state();
    for (const path of [
      `bases/${base}/tables/${other.id}/entries/${entry.id}`,
      `bases/${foreign}/tables/${table}/entries/${entry.id}`,
      `${at()}/entries/${randomUUID()}`,
    ]) {
      expect(
        await statusOf(call("manager", "GET", `${path}/attachments`)),
        path,
      ).toBe(404);
      expect(
        await statusOf(
          call("manager", "POST", `${path}/attachments`, { file }),
        ),
        path,
      ).toBe(404);
      expect(
        await statusOf(
          call("manager", "POST", `${path}/files?name=x.txt`, "x"),
        ),
        path,
      ).toBe(404);
    }
    // Neither a field of another type nor one of another table takes files.
    for (const field of [title, randomUUID()]) {
      expect(
        await statusOf(
          call(
            "manager",
            "POST",
            `${entryAt(entry.id)}/files?name=x.txt&field=${field}`,
            "x",
          ),
        ),
      ).toBe(400);
    }
    expect(state()).toBe(before);
    expect(
      sql(
        `SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}' AND name = 'x.txt'`,
      ),
    ).toBe("0");
  });
});

describe("a file elsewhere", () => {
  it("is only counted for whoever does not see it, and stays when the list is set", async () => {
    const seen = await upload("sichtbar.txt");
    const secret = await upload("verborgen.txt", `projects/${hidden}`);
    const entry = await create("Teils", [secret, seen], "manager");
    await ok(attach("manager", entry.id, secret), 201);
    for (const who of ["editor", "viewer"] as const) {
      const it = await read(entry.id, who);
      expect(it.values[picture]).toEqual([seen]);
      expect(it.files[picture]).toMatchObject({ hidden: 1, unavailable: 0 });
      const list = await attached(entry.id, who);
      expect(list).toMatchObject({ data: [], hidden: 1, unavailable: 0 });
      for (const answer of [it, list]) {
        expect(JSON.stringify(answer)).not.toContain(secret);
        expect(JSON.stringify(answer)).not.toContain("verborgen");
      }
    }
    // The editor sets its list without it.
    const set = await ok<Entry>(write("editor", entry, 1, null));
    expect(set.files[picture]).toEqual({
      files: [],
      hidden: 1,
      unavailable: 0,
    });
    await ok(write("editor", entry, 2, [seen]));
    expect((await read(entry.id, "manager")).values[picture]).toEqual([
      seen,
      secret,
    ]);
    // Written, it is the same as one that does not exist and as one of another workspace.
    const far = await ok<FileInfo>(
      call("outsider", "POST", `bases/${foreign}/files?name=fern.txt`, "x"),
      201,
    );
    const said = [];
    for (const id of [secret, far.id, randomUUID()]) {
      const refused = await write("editor", entry, 3, [id]);
      said.push(
        `${refused.status} ${(await refused.text()).replaceAll(id, "")}`,
      );
      expect(await statusOf(attach("editor", entry.id, id))).toBe(404);
    }
    expect(said[0]).toMatch(/^400/);
    expect(new Set(said).size).toBe(1);
    expect(
      await statusOf(
        call("editor", "DELETE", `${entryAt(entry.id)}/attachments/${secret}`),
      ),
    ).toBe(404);
  });

  it("follows its place when it is moved", async () => {
    const file = await upload("wandert.txt", `projects/${project}`);
    const entry = await create("Umzug", [file]);
    await ok(attach("editor", entry.id, file), 201);
    expect((await read(entry.id)).files[picture]).toMatchObject({ hidden: 1 });
    await ok(
      call("editor", "POST", "files/move", { files: [file], baseId: base }),
    );
    expect((await read(entry.id)).values[picture]).toEqual([file]);
    expect(idsOf((await attached(entry.id)).data)).toEqual([file]);
    await ok(
      call("manager", "POST", "files/move", {
        files: [file],
        projectId: hidden,
      }),
    );
    expect((await read(entry.id, "editor")).files[picture]).toEqual({
      files: [],
      hidden: 1,
      unavailable: 0,
    });
    expect((await read(entry.id, "manager")).values[picture]).toEqual([file]);
  });

  it("does not go along with a page while an entry names it", async () => {
    const page = (file: string) =>
      ok<{ id: string; version: number }>(
        call("manager", "POST", `projects/${project}/pages`, {
          title: "Seite",
          type: sql(
            `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position, id LIMIT 1`,
          ),
          content: `::file[x]{file="${file}"}`,
        }),
        201,
      );
    const move = ({ id, version }: { id: string; version: number }) =>
      call("manager", "PUT", `pages/${id}/place`, {
        version,
        teamspaceId: teamspace,
      });
    const placeOf = (file: string) =>
      sql(
        `SELECT COALESCE(project_id, teamspace_id) FROM app.file WHERE id = '${file}'`,
      );
    const [used, discarded, mentioned, late, free] = [
      await upload("genannt.txt", `projects/${project}`),
      await upload("genannt-weg.txt", `projects/${project}`),
      await upload("kommentiert.txt", `projects/${project}`),
      await upload("gleichzeitig.txt", `projects/${project}`),
      await upload("frei.txt", `projects/${project}`),
    ];
    const entry = await create("Nennt", [used]);
    // Also in the trash, so that it is there when the entry comes back.
    const { id } = await create("Nennt, gelöscht", [discarded]);
    got(
      await deleteBaseEntry({ accountId: ids.editor }, base, table, id, 1),
      "deleted",
    );
    await ok(
      call("editor", "POST", `${entryAt(entry.id)}/comments`, {
        body: `::file[x]{file="${mentioned}"}`,
      }),
      201,
    );
    for (const [file, goes] of [
      [used, false],
      [discarded, false],
      [mentioned, false],
      [free, true],
    ] as const) {
      await ok(move(await page(file)));
      expect(placeOf(file)).toBe(goes ? teamspace : project);
    }

    // The entry gets the file in a transaction that is still open when the page is moved.
    const session = psqlConnection();
    const done = new Promise<void>((resolve) =>
      session.on("close", () => resolve()),
    );
    const held = new Promise<void>((resolve) => {
      session.stdout!.setEncoding("utf8");
      session.stdout!.on("data", (text: string) => {
        if (text.includes("attached")) resolve();
      });
    });
    const doc = await page(late);
    session.stdin!.write(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.editor}', true) \\g /dev/null
SELECT app.attach_entry_file('${entry.id}', '${late}');\n`);
    await held;
    const moving = move(doc);
    const waits = await waitFor(
      async () =>
        sql(
          "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%move_page_files%'",
        ),
      (count) => count !== "0",
      10_000,
      100,
    );
    session.stdin!.end("COMMIT;\n");
    await done;
    await ok(moving);
    expect(waits).not.toBe("0");
    expect(placeOf(late)).toBe(project);
  });
});

describe("a file in the trash", () => {
  it("is not available, without anything of it, and is there again once restored", async () => {
    const file = await upload("Weggelegt.txt");
    const other = await upload("Andere.txt");
    const entry = await create("Papierkorb", [file]);
    await ok(attach("editor", entry.id, file), 201);
    await remove("editor", file);
    const gone = await read(entry.id);
    expect(gone.values).not.toHaveProperty(picture);
    expect(gone.files[picture]).toEqual({
      files: [],
      hidden: 0,
      unavailable: 1,
    });
    expect(await attached(entry.id)).toEqual({
      data: [],
      nextCursor: null,
      hidden: 0,
      unavailable: 1,
    });
    expect(JSON.stringify(gone)).not.toContain("Weggelegt");
    expect(await statusOf(call("viewer", "GET", `files/${file}/content`))).toBe(
      404,
    );
    // It can neither be named anew nor detached, and it stays when the list is set.
    expect(await statusOf(write("editor", entry, 1, [file]))).toBe(400);
    expect(
      await statusOf(
        call("editor", "DELETE", `${entryAt(entry.id)}/attachments/${file}`),
      ),
    ).toBe(404);
    await ok(write("editor", entry, 1, [other]));
    await restore("editor", file);
    expect((await read(entry.id)).values[picture]).toEqual([other, file]);
    expect(idsOf((await attached(entry.id)).data)).toEqual([file]);
  });

  it("is only counted as hidden where its place is not seen", async () => {
    const file = await upload("Fremd.txt", `projects/${project}`);
    const entry = await create("Fremder Ort", [file]);
    await remove("editor", file);
    expect((await read(entry.id, "editor")).files[picture]).toMatchObject({
      hidden: 0,
      unavailable: 1,
    });
    expect((await read(entry.id)).files[picture]).toMatchObject({
      hidden: 1,
      unavailable: 0,
    });
  });

  it("went there or is gone for good while the base was deleted", async () => {
    const [file, ended] = [
      await upload("Zwischendurch.txt", `projects/${project}`),
      await upload("Endgueltig.txt", `projects/${project}`),
    ];
    const entry = await create("Base weg", [file, ended]);
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${base}', '${ws.own}', 'base');`,
    );
    try {
      expect(
        await statusOf(
          call("editor", "GET", `${entryAt(entry.id)}/attachments`),
        ),
      ).toBe(404);
      const usages = await ok<List<Json> & { hidden: number }>(
        call("editor", "GET", `files/${file}/usages`),
      );
      expect(usages).toMatchObject({ data: [], hidden: 0 });
      await remove("editor", file);
      admin(`DELETE FROM app.file WHERE id = '${ended}';`);
    } finally {
      admin(`DELETE FROM app.trashed_place WHERE place_id = '${base}';`);
    }
    expect((await read(entry.id, "editor")).files[picture]).toEqual({
      files: [],
      hidden: 0,
      unavailable: 1,
    });
    await restore("editor", file);
    expect((await read(entry.id, "editor")).values[picture]).toEqual([file]);
  });
});

describe("in the trash", () => {
  const manager = { accountId: ids.manager };
  type Kind = "entry" | "field" | "table";
  /** An entry of a table of its own, with a file in its field and one attached. */
  async function setUp() {
    const table = await ok<{ id: string }>(
      call("manager", "POST", `bases/${base}/tables`, { name: "Eigene" }),
      201,
    );
    const path = `bases/${base}/tables/${table.id}`;
    const field = await ok<{ id: string; version: number }>(
      call("manager", "POST", `${path}/fields`, {
        name: "Belege",
        type: "file",
      }),
      201,
    );
    const [inField, onEntry] = [
      await upload(`Feld-${table.id}.txt`, `projects/${project}`),
      await upload(`Anhang-${table.id}.txt`, `projects/${project}`),
    ];
    const entry = await ok<Entry>(
      call("editor", "POST", `${path}/entries`, {
        values: { [field.id]: [inField] },
      }),
      201,
    );
    const at = `${path}/entries/${entry.id}`;
    await ok(
      call("editor", "POST", `${at}/attachments`, { file: onEntry }),
      201,
    );
    /** Deletes one of them and returns what brings it back. */
    const discard = {
      entry: async () => {
        const { version } = got(
          await deleteBaseEntry(manager, base, table.id, entry.id, 1),
          "deleted",
        ).entry;
        return () =>
          restoreBaseEntry(manager, base, table.id, entry.id, version);
      },
      field: async () => {
        const { version } = got(
          await deleteBaseField(
            manager,
            base,
            table.id,
            field.id,
            field.version,
          ),
          "deleted",
        ).field;
        return () =>
          restoreBaseField(manager, base, table.id, field.id, version);
      },
      table: async () => {
        const before = (await getBaseTable(manager, base, table.id))!;
        const { version } = got(
          await deleteBaseTable(manager, base, table.id, before.version),
          "deleted",
        ).table;
        return () => restoreBaseTable(manager, base, table.id, version);
      },
    };
    const stored = () =>
      sql(
        `SELECT string_agg(r::text, ';' ORDER BY r.file_id) FROM app.base_entry_file r WHERE r.entry_id = '${entry.id}'`,
      );
    return { table, field, entry, at, inField, onEntry, discard, stored };
  }
  const usages = (who: Who, file: string) =>
    ok<List<Json> & { hidden: number }>(
      call(who, "GET", `files/${file}/usages`),
    );
  const unused = { data: [], nextCursor: null, hidden: 0 };

  it.each<Kind>(["entry", "field", "table"])(
    "with its %s a file has no usage there, and all is as before once it is back",
    async (kind) => {
      const { table, field, entry, at, inField, onEntry, ...rest } =
        await setUp();
      const both = async () => {
        const { values, files } = await ok<Entry>(call("editor", "GET", at));
        const list = await call("editor", "GET", `${at}/attachments`);
        return { values, files, attached: await list.json() };
      };
      const before = await both();
      expect(before.values[field.id]).toEqual([inField]);
      expect((await usages("editor", inField)).data).toHaveLength(1);
      expect(await usages("plain", inField)).toMatchObject({ hidden: 1 });
      const kept = rest.stored();
      const bringBack = await rest.discard[kind]();

      const gone = kind === "field" ? [inField] : [inField, onEntry];
      for (const file of gone) {
        for (const who of ["editor", "plain"] as const) {
          expect(await usages(who, file), who).toEqual(unused);
        }
        const { usages: told } = await ok<{ usages: Json }>(
          call("editor", "POST", "files/delete/preview", { files: [file] }),
        );
        expect(told).toMatchObject({ total: 0, hidden: 0 });
        expect(
          as(
            "editor",
            `SELECT count(*) FROM app.base_entry_file WHERE file_id = '${file}'`,
          ),
        ).toBe("0");
      }
      expect(
        as(
          "editor",
          `SELECT count(*) FROM app.base_entry_files('${table.id}', ARRAY['${entry.id}']::uuid[], ARRAY['${field.id}']::uuid[])`,
        ),
      ).toBe("0");
      if (kind === "field") {
        const now = await both();
        expect(now.values).not.toHaveProperty(field.id);
        expect(now.files ?? {}).toEqual({});
        expect(now.attached).toEqual(before.attached);
      }
      const writes: [Method, string, Body?][] = [
        ["POST", `${at}/files?name=x.txt&field=${field.id}`, "x"],
        ["PATCH", at, { version: 1, values: { [field.id]: [] } }],
      ];
      if (kind !== "field") {
        writes.push(
          ["GET", `${at}/attachments`],
          ["POST", `${at}/attachments`, { file: inField }],
          ["DELETE", `${at}/attachments/${onEntry}`],
          ["POST", `${at}/files?name=x.txt`, "x"],
        );
        for (const statement of [
          `SELECT app.attach_entry_file('${entry.id}', '${inField}')`,
          `SELECT app.detach_entry_file('${entry.id}', '${onEntry}')`,
        ]) {
          expect(as("editor", statement), statement).toContain("ERROR");
        }
      }
      for (const [method, path, body] of writes) {
        expect(
          await statusOf(call("editor", method, path, body)),
          `${method} ${path}`,
        ).toBe(kind === "field" ? 400 : 404);
      }
      expect(rest.stored()).toBe(kept);

      expect(await bringBack()).toMatchObject({ status: "restored" });
      expect(rest.stored()).toBe(kept);
      expect(await both()).toEqual(before);
      expect((await usages("editor", inField)).data).toHaveLength(1);
      expect(await usages("plain", inField)).toMatchObject({ hidden: 1 });
    },
  );

  it.each<Kind>(["entry", "field", "table"])(
    "with its %s a file that is deleted meanwhile is not available afterwards",
    async (kind) => {
      const { field, at, inField, discard } = await setUp();
      const bringBack = await discard[kind]();
      await remove("editor", inField);
      expect(await bringBack()).toMatchObject({ status: "restored" });
      const held = async () =>
        (await ok<Entry>(call("editor", "GET", at))).files[field.id];
      expect(await held()).toEqual({ files: [], hidden: 0, unavailable: 1 });
      await restore("editor", inField);
      expect((await held())!.files).toMatchObject([{ id: inField }]);
    },
  );

  it.each<Kind>(["entry", "field", "table"])(
    "its %s ends with what it names, and the files stay",
    async (kind) => {
      const { table, field, entry, inField, onEntry, discard, stored } =
        await setUp();
      await discard[kind]();
      const id = { table, field, entry }[kind].id;
      expire(kind, id);
      await purge([kind, id]);
      const left = stored();
      expect(left).not.toContain(inField);
      if (kind === "field") expect(left).toContain(onEntry);
      else expect(left).toBe("");
      for (const file of [inField, onEntry]) {
        expect(await statusOf(call("editor", "GET", `files/${file}`))).toBe(
          200,
        );
      }
    },
  );

  it("a field with files tells before how many entries have some", async () => {
    const { table, field } = await setUp();
    expect(
      await previewBaseFieldDeletion(manager, base, table.id, field.id),
    ).toMatchObject({ status: "ok", entryCount: 1, commentCount: 0 });
  });
});

describe("the scan", () => {
  it("keeps a file with whoever uploaded it until it is released", async () => {
    const entry = await create("Fund");
    const found = await ok<FileInfo>(
      call(
        "editor",
        "POST",
        `${entryAt(entry.id)}/files?name=Fund.txt&field=${picture}`,
        EICAR,
      ),
      201,
    );
    await filesScanned(ws.own);
    expect((await read(entry.id, "editor")).files[picture]!.files).toEqual([
      { ...found, scanStatus: "blocked" },
    ]);
    const seen = await read(entry.id);
    expect(seen.files[picture]).toEqual({
      files: [],
      hidden: 1,
      unavailable: 0,
    });
    expect(JSON.stringify(seen)).not.toContain(found.id);
  });

  it("takes the content away when something is found later", async () => {
    const file = await upload("Spaeter.txt", undefined, "x", "editor");
    const entry = await create("Später", [file]);
    await ok(attach("editor", entry.id, file), 201);
    expect((await read(entry.id)).values[picture]).toEqual([file]);
    admin(
      `SELECT app.finish_file_scan('${file}', 1, 'blocked', 'Test.Later', now());`,
    );
    expect((await read(entry.id)).files[picture]).toMatchObject({
      files: [],
      hidden: 1,
    });
    expect(await attached(entry.id)).toMatchObject({ data: [], hidden: 1 });
    expect(await statusOf(call("viewer", "GET", `files/${file}/content`))).toBe(
      404,
    );
    expect(await statusOf(call("editor", "GET", `files/${file}/content`))).toBe(
      403,
    );
  });
});

describe("a file", () => {
  it("tells the entries that use it, each once", async () => {
    const file = await upload("Verwendet.txt", `projects/${project}`);
    const both = await create("Beides", [file]);
    await ok(attach("editor", both.id, file), 201);
    const nameless = await ok<Entry>(
      call("editor", "POST", `${at()}/entries`, {
        values: { [picture]: [file] },
      }),
      201,
    );
    const usages = (who: Who, more = "") =>
      ok<List<Json> & { hidden: number }>(
        call(who, "GET", `files/${file}/usages${more}`),
      );
    const all = await usages("editor");
    expect(all.hidden).toBe(0);
    expect(all.data).toHaveLength(2);
    expect(all.data).toEqual(
      expect.arrayContaining(
        [
          [both.id, "Beides"],
          [nameless.id, ""],
        ].map(([id, name]) => ({
          kind: "entry",
          id,
          title: name,
          shortId: null,
          placeKind: "base",
          placeId: base,
          placeName: "Geräte",
          tableId: table,
        })),
      ),
    );
    const first = await usages("editor", "?limit=1");
    const second = await usages(
      "editor",
      `?limit=1&cursor=${first.nextCursor}`,
    );
    expect([...first.data, ...second.data]).toEqual(all.data);
    for (const who of ["plain", "narrow"] as const) {
      expect(await usages(who), who).toEqual({
        data: [],
        nextCursor: null,
        hidden: 2,
      });
    }
    const preview = await ok<{ usages: Json }>(
      call("editor", "POST", "files/delete/preview", { files: [file] }),
    );
    expect(preview.usages).toMatchObject({ total: 2, hidden: 0 });
  });
});

describe("a table", () => {
  it("is filtered by whether there are files that the reader sees, and counts them", async () => {
    const [own, secret, trashed] = [
      await upload("filter.txt"),
      await upload("filter-geheim.txt", `projects/${hidden}`),
      await upload("filter-weg.txt"),
    ];
    const word = `Filter ${run}`;
    for (const [name, files] of [
      ["mit", [own, secret]],
      ["verborgen", [secret]],
      ["weg", [trashed]],
      ["ohne", []],
    ] as const) {
      await create(`${word} ${name}`, [...files], "manager");
    }
    await remove("manager", trashed);
    const mine = async (comparison: "eq" | "ne", who: Who) =>
      (await listed(filter(comparison), who))
        .filter((name) => name.startsWith(word))
        .map((name) => name.slice(word.length + 1))
        .sort();
    expect(await mine("ne", "viewer")).toEqual(["mit"]);
    expect(await mine("eq", "viewer")).toEqual(["ohne", "verborgen", "weg"]);
    expect(await mine("ne", "manager")).toEqual(["mit", "verborgen"]);
    expect(await mine("eq", "manager")).toEqual(["ohne", "weg"]);
    const only = encodeURIComponent(
      JSON.stringify({ [title]: { contains: word } }),
    );
    const summary = await ok<{ summary: Record<string, Json> }>(
      call(
        "viewer",
        "GET",
        `${at()}/entries/summary?filter=${only}&summarize=values.${picture}`,
      ),
    );
    expect(summary.summary[picture]).toMatchObject({ filled: 1, hidden: 2 });
  });

  it("neither sorts nor groups by files, and compares them with nothing", async () => {
    for (const query of [
      `entries?sort=values.${picture}`,
      `entries/summary?groupBy=values.${picture}`,
      `entries?filter=${encodeURIComponent(JSON.stringify({ [picture]: randomUUID() }))}`,
      `entries?filter=${encodeURIComponent(JSON.stringify({ [picture]: { contains: "a" } }))}`,
    ]) {
      expect(
        await statusOf(call("editor", "GET", `${at()}/${query}`)),
        query,
      ).toBe(400);
    }
  });

  it("has files neither as its name nor required, in formulas or behind a link", async () => {
    for (const [more, code] of [
      [{ type: "file", required: true }, "link_type"],
      [{ type: "file", defaultValue: [randomUUID()] }, "link_type"],
      [{ type: "formula", formula: "{Bilder}" }, "invalid_formula"],
      [{ type: "formula", formula: "COUNT({Bilder})" }, "invalid_formula"],
    ] as const) {
      expect(await codeOf(newField("Geht nicht", more)), code).toBe(code);
    }
    const field = await ok<{ version: number }>(
      call("manager", "GET", `${at()}/fields/${picture}`),
    );
    const change = (body: object) =>
      call("manager", "PATCH", `${at()}/fields/${picture}`, {
        version: field.version,
        ...body,
      });
    expect(await codeOf(change({ required: true }))).toBe("link_type");
    expect(await codeOf(change({ after: null }))).toBe("invalid_first_field");
    // The type of a field never changes.
    expect(await statusOf(change({ type: "text" }))).toBe(400);
    const link = await ok<{ id: string }>(
      newField("Verwandt", {
        type: "link",
        link: { kind: "entry", tableId: table },
      }),
      201,
    );
    for (const aggregation of ["list", "min"]) {
      const lookup = {
        type: "lookup",
        lookup: { linkFieldId: link.id, aggregation, fieldId: picture },
      };
      expect(await codeOf(newField("Bilder dort", lookup))).toBe(
        "unfit_aggregation",
      );
    }
  });

  it("only lets its files be read while the base is archived", async () => {
    const file = await upload("Archiv.txt");
    const entry = await create("Archiv", [file]);
    await ok(attach("editor", entry.id, file), 201);
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base}';`);
    try {
      const before = state();
      for (const [method, path, body] of [
        ["POST", `${entryAt(entry.id)}/attachments`, { file }],
        ["DELETE", `${entryAt(entry.id)}/attachments/${file}`],
        ["POST", `${entryAt(entry.id)}/files?name=x.txt`, "x"],
        [
          "PATCH",
          entryAt(entry.id),
          { version: entry.version, values: { [picture]: null } },
        ],
      ] as [Method, string, Body?][]) {
        expect(
          await codeOf(call("editor", method, path, body)),
          `${method} ${path}`,
        ).toBe("base_archived");
      }
      expect(state()).toBe(before);
      expect((await read(entry.id)).values[picture]).toEqual([file]);
      expect(idsOf((await attached(entry.id)).data)).toEqual([file]);
    } finally {
      admin(`UPDATE app.base SET archived_at = NULL WHERE id = '${base}';`);
    }
  });
});
