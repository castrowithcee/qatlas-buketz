import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { zip } from "@/reader/test-files";
import {
  baseUrl,
  filesScanned,
  killWorker,
  psql,
  psqlConnection,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";
import { unpacked } from "./unpacked";

// Importing the archive of a base with the contents of its files, through the API, the worker and the reader of
// the stack. What an import does with any source is in uebernahme-bases*.test.ts. Every test has a base of its own.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the bases
  "colleague", // edits them
  "reader", // reads them
  "member", // member of the workspace without a role in a base
  "outsider", // admin of another workspace
  "stranger", // of no workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");

const send = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  who: Name = "manager",
  body?: object | string,
  version?: number,
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: Buffer.isBuffer(body)
      ? new Uint8Array(body)
      : typeof body === "object"
        ? JSON.stringify(body)
        : body,
  });
async function ok<T>(
  answer: Response | Promise<Response>,
  status = 200,
): Promise<T> {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

type Both = { source: number; base: number };
type Import = {
  id: string;
  status: string;
  errorCode: string | null;
  version: number;
  ignored: string[];
  notImported: string[];
  summary: { files: Record<string, number> } | null;
  execution: Record<string, number> | null;
  reconciliation:
    | (Record<"entries" | "values" | "links" | "files" | "folders", Both> & {
        contents: Both & { different: number; missing: number };
        exceptions: number;
        structure: object[];
      })
    | null;
};
type Listed<T> = { data: T[]; nextCursor: string | null };
type ImportedFile = {
  number: number;
  id: string;
  name: string;
  state: string;
  fileId: string | null;
};
type Item = {
  id: string;
  outcome: string;
  exceptions: { field: string | null; reason: string; value: unknown }[];
};

const path = (id: string) => `/base-imports/${id}`;
async function settled(id: string, who?: Name): Promise<Import> {
  await waitFor(
    async () => sql(`SELECT status FROM app.base_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing", "executing"].includes(status),
    100_000,
    200,
  );
  return ok(send("GET", path(id), who));
}
async function step(
  { id, version }: Pick<Import, "id" | "version">,
  name: "reading" | "preview" | "execution",
  who?: Name,
  body?: object,
): Promise<Import> {
  await ok(send("POST", `${path(id)}/${name}`, who, body, version));
  return settled(id, who);
}
async function read(
  base: string,
  archive: Buffer | string,
  who?: Name,
): Promise<Import> {
  const own = await ok<Import>(
    send("POST", `/bases/${base}/imports`, who, { format: "qatlas-one-base" }),
    201,
  );
  await ok(send("POST", `${path(own.id)}/content`, who, archive), 201);
  return step(own, "reading", who);
}
async function prepare(base: string, archive: Buffer | string, who?: Name) {
  const own = await read(base, archive, who);
  expect(own).toMatchObject({ status: "read", errorCode: null });
  const previewed = await step(own, "preview", who);
  expect(previewed).toMatchObject({ status: "previewed", errorCode: null });
  return previewed;
}
async function execute(
  own: Pick<Import, "id" | "version">,
  overwrite?: "different",
  who?: Name,
) {
  const done = await step(own, "execution", who, overwrite && { overwrite });
  expect(done).toMatchObject({ status: "executed", errorCode: null });
  return done;
}
const filesOf = async (id: string, query = "", who?: Name) =>
  new Map(
    (
      await ok<Listed<ImportedFile>>(
        send("GET", `${path(id)}/files?limit=100${query}`, who),
      )
    ).data.map((file) => [file.id, file]),
  );
const itemsOf = async (id: string, step = "preview", who?: Name) =>
  new Map(
    (
      await ok<Listed<Item>>(
        send(
          "GET",
          `${path(id)}/${step}?limit=100&fields=id,outcome,exceptions`,
          who,
        ),
      )
    ).data.map((item) => [item.id, item]),
  );

function newBase(): string {
  const id = randomUUID();
  admin(`BEGIN;
INSERT INTO app.base (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'B');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${id}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${id}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_editor")}),
  ('${id}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});
COMMIT;`);
  return id;
}
/** Everything in the base with its versions, and how far the changes of the workspace are. */
const stateOf = (base: string) =>
  sql(`SELECT string_agg(x, ';' ORDER BY x) FROM (
    SELECT t::text FROM app.base_table t WHERE base_id = '${base}'
    UNION ALL SELECT f::text FROM app.base_field f WHERE base_id = '${base}'
    UNION ALL SELECT e::text FROM app.base_entry e WHERE base_id = '${base}'
    UNION ALL SELECT r::text FROM app.base_entry_file r WHERE base_id = '${base}'
    UNION ALL SELECT f::text FROM app.file f WHERE base_id = '${base}'
    UNION ALL SELECT v::text FROM app.file_version v JOIN app.file f ON f.id = v.file_id WHERE f.base_id = '${base}'
    UNION ALL SELECT d::text FROM app.file_folder d WHERE place_id = '${base}'
    UNION ALL SELECT o::text FROM app.base_import_origin o WHERE base_id = '${base}'
    UNION ALL SELECT max(c.seq)::text FROM app.change c WHERE c.workspace_id = '${ws.own}') s(x)`);
const list = (text: string) => sql(text).split("\n").filter(Boolean);
/** As "entry field: file" in their order, @ for those attached to the entry. */
const namedIn = (base: string) =>
  list(`SELECT app.base_entry_name(n.id, n.type, e.doc) #>> '{}' || ' ' || COALESCE(f.name, '@') || ': ' || x.name
     FROM app.base_entry_file r JOIN app.base_entry e ON e.id = r.entry_id
     JOIN LATERAL (SELECT id, type FROM app.base_field WHERE table_id = e.table_id ORDER BY position, id LIMIT 1) n ON true
     JOIN app.file x ON x.id = r.file_id LEFT JOIN app.base_field f ON f.id = r.field_id
    WHERE e.base_id = '${base}' ORDER BY e.position, e.id, f.name NULLS LAST, r.position`);
/** As "folder/name version checksum". */
const storedIn = (base: string) =>
  list(`SELECT COALESCE(d.name, '') || '/' || f.name || ' ' || v.number || ' ' || left(v.sha256, 8)
     FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
     LEFT JOIN app.file_folder d ON d.id = f.folder_id
    WHERE f.base_id = '${base}' AND f.deleted_at IS NULL ORDER BY f.name`);
const sha256 = (content: string | Buffer) =>
  createHash("sha256").update(content).digest("hex");
const as = (where: string, version: number, content: string) =>
  `${where} ${version} ${sha256(content).slice(0, 8)}`;
/** Nothing of the import waits any more. */
const waiting = (id: string) =>
  sql(`SELECT count(*) FROM app.base_import_content WHERE import_id = '${id}'`);

type Content = {
  id: string;
  name?: string;
  content: string | Buffer;
  folderId?: string | null;
};
type Entry = { id: string; photos?: string[]; attached?: string[] };
type Document = {
  files: Record<string, unknown>[];
  tables: Record<string, unknown>[];
};
type Entries = Record<string, string | Buffer>;
/** One table with a name and a field for files. */
function archiveOf(
  source: string,
  entries: Entry[],
  files: Content[],
  change?: (document: Document, entries: Entries) => void,
): Buffer {
  const contents: Entries = {};
  const document = {
    ...{ format: "qatlas-one-base", formatVersion: 1 },
    ...{ source: `${source}:${run}`, base: { name: source } },
    folders: [
      { id: "inner", name: "Belege", parentId: "outer" },
      { id: "outer", name: "Ablage", parentId: null },
    ],
    files: files.map(({ id, name = `${id}.txt`, content, folderId = null }) => {
      contents[`files/${id}/${name}`] = content;
      return {
        ...{ id, name, folderId, path: `files/${id}/${name}` },
        ...{ size: Buffer.byteLength(content), sha256: sha256(content) },
      };
    }),
    tables: [
      {
        ...{ id: "t", name: "Geräte" },
        fields: [
          { id: "name", name: "Name", type: "text" },
          { id: "photos", name: "Fotos", type: "file" },
        ],
        entries: entries.map(({ id, photos, attached }) => ({
          ...{ id, values: { name: id, ...(photos && { photos }) } },
          ...(attached && {
            attachments: { files: attached, hidden: 0, unavailable: 0 },
          }),
        })),
      },
    ],
  };
  change?.(document, contents);
  return zip({ "base.json": JSON.stringify(document), ...contents });
}
const simple = (source: string, content = "eins", photos = ["a"]) =>
  archiveOf(
    source,
    [{ id: "Bohrer", photos, attached: ["b"] }],
    [
      { id: "a", content },
      { id: "b", content: "zwei", folderId: "inner" },
      // Named by no entry, but a file of the base.
      { id: "c", content: "drei", folderId: "outer" },
    ],
  );

const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeAll(() =>
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-archiv-${run}@example.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Archiv 1 ${run}'), ('${ws.other}', 'Archiv 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger")
    .map((n) =>
      n === "outsider"
        ? `('${ws.other}', '${ids[n]}', ${role("admin")})`
        : `('${ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'archiv ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`),
);
beforeEach(() => {
  forgetRequests();
});
afterAll(() => {
  forgetRequests();
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`);
});

describe("an archive", () => {
  it("brings what the export of a base holds, once", async () => {
    // Made by an import itself, so that the export is that of a base with everything.
    const source = newBase();
    await execute(await prepare(source, simple("Vorlage")));
    await filesScanned(ws.own);
    const response = await send("GET", `/bases/${source}/export/archive`);
    const archive = Buffer.from(await response.arrayBuffer());
    expect(response.status, archive.toString("utf8", 0, 500)).toBe(200);
    const packed = await unpacked(archive);
    expect(
      [...packed.keys()].filter((name) => name.startsWith("files/")),
    ).toHaveLength(3);

    const base = newBase();
    const own = await prepare(base, archive);
    expect(own.ignored).toEqual([]);
    expect(own.notImported).not.toContain("folders");
    expect(own.notImported).not.toContain("entries.attachments");
    expect(own.summary!.files).toMatchObject({ new: 3, same: 0 });
    const done = await execute(own);
    expect(done.reconciliation).toMatchObject({
      entries: { source: 1, base: 1, different: 0, missing: 0 },
      files: { source: 2, base: 2 },
      contents: { source: 3, base: 3, different: 0, missing: 0 },
      folders: { source: 2, base: 2 },
      ...{ exceptions: 0, structure: [] },
    });
    expect(waiting(own.id)).toBe("0");
    const named = ["Bohrer Fotos: a.txt", "Bohrer @: b.txt"];
    expect(namedIn(base)).toEqual(named);
    expect(namedIn(source)).toEqual(named);
    await filesScanned(ws.own);
    expect(storedIn(base)).toEqual([
      as("/a.txt", 1, "eins"),
      as("Belege/b.txt", 1, "zwei"),
      as("Ablage/c.txt", 1, "drei"),
    ]);
    expect(storedIn(base)).toEqual(storedIn(source));
    // Others see them now, and what they get is what was in the archive.
    for (const { fileId, name, state } of (await filesOf(own.id)).values()) {
      expect(state).toBe("same");
      const content = await send("GET", `/files/${fileId}/content`, "reader");
      expect(content.status).toBe(200);
      const [, there] = [...packed].find(([at]) => at.endsWith(`/${name}`))!;
      expect(Buffer.from(await content.arrayBuffer())).toEqual(there);
    }

    const before = stateOf(base);
    const again = await prepare(base, archive);
    expect(again.summary).toMatchObject({
      ...{ new: 0, different: 0, same: 1, files: { new: 0, same: 3 } },
    });
    expect((await execute(again, "different")).reconciliation).toMatchObject({
      contents: { source: 3, base: 3, different: 0, missing: 0 },
    });
    expect(waiting(again.id)).toBe("0");
    expect(stateOf(base)).toBe(before);
  });

  it("replaces a content only when it is told to, and never takes files away for a gap", async () => {
    const base = newBase();
    await execute(await prepare(base, simple("Änderung")));
    await filesScanned(ws.own);
    const before = stateOf(base);
    const kept = await prepare(base, simple("Änderung", "EINS"));
    expect(kept.summary!.files).toMatchObject({ different: 1, same: 2 });
    expect(await execute(kept)).toMatchObject({
      reconciliation: { contents: { source: 3, base: 3, different: 1 } },
    });
    expect(stateOf(base)).toBe(before);
    const own = await prepare(base, simple("Änderung", "EINS"));
    expect(await execute(own, "different")).toMatchObject({
      reconciliation: { contents: { source: 3, base: 3, different: 0 } },
    });
    await filesScanned(ws.own);
    expect(storedIn(base)[0]).toBe(as("/a.txt", 2, "EINS"));

    // The same without any content.
    const named = namedIn(base);
    const empty = await prepare(
      base,
      archiveOf(
        "Änderung",
        [{ id: "Bohrer", photos: ["a", "gone"], attached: ["gone"] }],
        [
          { id: "a", content: "wieder anders" },
          { id: "gone", content: "x" },
        ],
        (document, entries) => {
          for (const file of document.files) {
            delete entries[file.path as string];
            file.path = null;
          }
        },
      ),
    );
    expect(empty.summary!.files).toMatchObject({ missing_file: 2 });
    await execute(empty, "different");
    expect(namedIn(base)).toEqual(named);
  });

  it("leaves out only what is missing or not what it says", async () => {
    const base = newBase();
    const own = await prepare(
      base,
      archiveOf(
        "Lücken",
        [
          { id: "Bohrer", photos: ["good", "sum", "size", "gone", "none"] },
          { id: "Säge", attached: ["big"] },
        ],
        [
          { id: "good", content: "gut" },
          { id: "sum", content: "eins" },
          { id: "size", content: "zwei" },
          { id: "gone", content: "drei" },
          { id: "none", content: "vier" },
          { id: "big", content: Buffer.alloc(65 * 1024 * 1024) },
        ],
        (document, entries) => {
          entries["files/sum/sum.txt"] = "EINS";
          entries["files/size/size.txt"] = "zwei und mehr";
          delete entries["files/gone/gone.txt"];
          delete entries["files/none/none.txt"];
          document.files[4]!.path = null;
        },
      ),
    );
    const states = [
      ...["new", "damaged_file", "damaged_file"],
      ...["missing_file", "missing_file", "large_file"],
    ];
    const files = await filesOf(own.id);
    expect([...files.values()].map(({ state }) => state)).toEqual(states);
    expect([...(await filesOf(own.id, "&state=large_file")).keys()]).toEqual([
      "big",
    ]);
    const reasons = (items: Map<string, Item>) =>
      [...items.values()].map(({ exceptions }) =>
        exceptions.map(({ field, reason, value }) => [field, reason, value]),
      );
    const expected = [
      [
        ["photos", "damaged_file", "sum.txt"],
        ["photos", "damaged_file", "size.txt"],
        ["photos", "missing_file", "gone.txt"],
        ["photos", "missing_file", "none.txt"],
      ],
      [[null, "large_file", "big.txt"]],
    ];
    expect(reasons(await itemsOf(own.id))).toEqual(expected);
    const done = await execute(own);
    expect(done.execution).toMatchObject({ created: 2, rejected: 0 });
    expect(done.reconciliation).toMatchObject({
      entries: { source: 2, base: 2, different: 2 },
      contents: { source: 6, base: 1, different: 0, missing: 5 },
      exceptions: 5,
    });
    expect(reasons(await itemsOf(own.id, "reconciliation"))).toEqual(expected);
    expect(namedIn(base)).toEqual(["Bohrer Fotos: good.txt"]);
    expect(storedIn(base)).toEqual([as("/good.txt", 1, "gut")]);
  });

  it("is refused as a whole for a path or an entry that no archive of a base has", async () => {
    const base = newBase();
    const with_ = (path: string, content: string | Buffer = "x") =>
      archiveOf("Falsch", [], [], (_, entries) => {
        entries[path] = content;
      });
    for (const [archive, code] of [
      [with_("../a.txt"), "unsafe_path"],
      [with_("/etc/a.txt"), "unsafe_path"],
      [with_("files/a\u0001.txt"), "unsafe_path"],
      [with_("files/x/unbekannt.txt"), "archive_entries"],
      // More than all entries together may have, though it packs to almost nothing.
      [
        with_("tables/a.csv", Buffer.alloc(201 * 1024 * 1024)),
        "archive_too_large",
      ],
      [zip({ "etwas.md": "x" }), "invalid_format"],
      [zip({ "base.json": "{}" }, { encrypted: true }), "archive_password"],
    ] as const) {
      expect(await read(base, archive), code).toMatchObject({
        ...{ status: "failed", errorCode: code },
      });
    }
    expect(storedIn(base)).toEqual([]);
  });

  it("goes on with the files after a crash, without a gap or a double", async () => {
    const base = newBase();
    // Taken in blocks of 25, by their id.
    const count = 100;
    const id = (n: number) => `f${n}`;
    const own = await prepare(
      base,
      archiveOf(
        "Abbruch",
        Array.from({ length: 50 }, (_, n) => ({
          ...{ id: `e${n}`, photos: [id(n), id(n + 1)], attached: [id(n)] },
        })),
        Array.from({ length: count }, (_, n) => ({
          ...{ id: id(n), content: `Inhalt ${n}`, folderId: "inner" },
        })),
      ),
    );
    expect(own.summary!.files).toMatchObject({ new: count });
    // Holds the worker up in the last block, so that it dies in the middle however fast it is.
    const holder = psqlConnection("postgres");
    const isHeld = new Promise((resolve) =>
      holder.stdout!.on("data", (text) => {
        if (String(text).includes("held")) resolve(true);
      }),
    );
    holder.stdin!.write(
      `BEGIN; SELECT 'held' FROM app.base_import_content WHERE import_id = '${own.id}' AND origin_id = '${id(99)}' FOR UPDATE;\n`,
    );
    await isHeld;
    await ok(
      send(
        "POST",
        `${path(own.id)}/execution`,
        "manager",
        undefined,
        own.version,
      ),
    );
    const there = () =>
      Number(sql(`SELECT count(*) FROM app.file WHERE base_id = '${base}'`));
    await waitFor(
      async () => there(),
      (n) => n > 0,
      60_000,
      20,
    );
    await killWorker();
    let open = 0;
    try {
      const isReleased = new Promise((resolve) => holder.on("close", resolve));
      holder.stdin!.end("ROLLBACK;\n");
      await isReleased;
      open = Number(waiting(own.id));
      sql(
        `UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'base-imports.run' AND status = 'running'`,
      );
    } finally {
      await startWorker();
    }
    expect(open).toBeGreaterThan(0);
    const done = await settled(own.id);
    expect(done).toMatchObject({
      status: "executed",
      execution: { remaining: 0, created: 50, problems: 0 },
      reconciliation: {
        files: { source: 150, base: 150 },
        contents: { source: count, base: count, different: 0, missing: 0 },
        folders: { source: 2, base: 2 },
        exceptions: 0,
      },
    });
    expect(waiting(own.id)).toBe("0");
    expect(there()).toBe(count);
    expect(
      sql(`SELECT count(DISTINCT v.sha256) || ' ' || count(*) FROM app.file f JOIN app.file_version v ON v.file_id = f.id
            WHERE f.base_id = '${base}'`),
    ).toBe(`${count} ${count}`);
    expect(
      sql(`SELECT count(*) FROM app.file_upload WHERE base_id = '${base}'`),
    ).toBe("0");
    // The other tests need not wait until all of these are scanned.
    admin(`DELETE FROM app.base WHERE id = '${base}';`);
  });
});

describe("who imports", () => {
  it("has the list of the files alone", async () => {
    const base = newBase();
    const own = await prepare(base, simple("Wege"));
    expect((await filesOf(own.id)).size).toBe(3);
    const url = `${path(own.id)}/files`;
    for (const who of names.filter((n) => n !== "manager")) {
      expect((await send("GET", url, who)).status, who).toBe(404);
    }
    const first = await ok<Listed<ImportedFile>>(
      send("GET", `${url}?limit=2&fields=id`),
    );
    expect(first.data).toEqual([{ id: "a" }, { id: "b" }]);
    const rest = await ok<Listed<ImportedFile>>(
      send("GET", `${url}?limit=2&cursor=${first.nextCursor}`),
    );
    expect(rest).toMatchObject({ data: [{ id: "c" }], nextCursor: null });
    expect((await send("GET", `${url}?state=x`)).status).toBe(400);
    const unread = await ok<Import>(
      send("POST", `/bases/${base}/imports`, "manager", {
        format: "qatlas-one-base",
      }),
      201,
    );
    expect((await send("GET", `${path(unread.id)}/files`)).status).toBe(409);
  });

  it("learns nothing about a file that is not to be seen, and gets no other one for it", async () => {
    const base = newBase();
    const archive = archiveOf(
      "Fund",
      [{ id: "Bohrer", photos: ["virus"] }],
      [{ id: "virus", content: EICAR }],
    );
    const own = await prepare(base, archive);
    await execute(own);
    await filesScanned(ws.own);
    const file = sql(`SELECT id FROM app.file WHERE base_id = '${base}'`);
    // Whoever brought it along sees that it is blocked, nobody else that it is there.
    const hidden = [
      { field: "photos", reason: "unavailable_file", value: "virus.txt" },
    ];
    for (const [who, state, fileId, exceptions] of [
      ["manager", "same", file, []],
      ["colleague", "unavailable_file", null, hidden],
    ] as const) {
      const before = stateOf(base);
      const again = await prepare(base, archive, who);
      expect(
        [...(await filesOf(again.id, "", who)).values()],
        who,
      ).toMatchObject([{ state, fileId }]);
      expect(
        (await itemsOf(again.id, "preview", who)).get("Bohrer")!.exceptions,
        who,
      ).toMatchObject(exceptions);
      await execute(again, undefined, who);
      expect(stateOf(base)).toBe(before);
    }
  });

  it("does not reach a file, folder or entry of this instance with its id", async () => {
    const foreign = newBase();
    await execute(await prepare(foreign, simple("Fremd")));
    await filesScanned(ws.own);
    const only = (text: string) => sql(`${text} LIMIT 1`);
    const file = only(`SELECT id FROM app.file WHERE base_id = '${foreign}'`);
    const folder = only(
      `SELECT id FROM app.file_folder WHERE place_id = '${foreign}'`,
    );
    const entry = only(
      `SELECT id FROM app.base_entry WHERE base_id = '${foreign}'`,
    );
    const before = stateOf(foreign);
    const base = newBase();
    const own = await prepare(
      base,
      archiveOf(
        "Angriff",
        [{ id: entry, photos: [file, "own"], attached: [file] }],
        [
          { id: file, content: "x" },
          { id: "own", content: "eigen", folderId: folder },
        ],
        (document, entries) => {
          delete entries[document.files[0]!.path as string];
        },
      ),
    );
    expect([...(await filesOf(own.id)).values()]).toMatchObject([
      { id: file, state: "missing_file", fileId: null },
      { id: "own", state: "new", fileId: null },
    ]);
    await execute(own, "different");
    expect(namedIn(base)).toEqual([`${entry} Fotos: own.txt`]);
    expect(storedIn(base)).toEqual([as("/own.txt", 1, "eigen")]);
    // The changes of the workspace have gone on, the other base has not.
    const rows = (state: string) =>
      state.split(";").filter((row) => !/^\d+$/.test(row));
    expect(rows(stateOf(foreign))).toEqual(rows(before));
  });

  it("can do so in an own base, and nobody else", async () => {
    const { id: base } = await ok<{ id: string }>(
      send("POST", `/workspaces/${ws.own}/bases`, "member", {
        ...{ name: "Eigene", personal: true },
      }),
      201,
    );
    const done = await execute(
      await prepare(base, simple("Eigen"), "member"),
      undefined,
      "member",
    );
    expect(done.reconciliation).toMatchObject({
      contents: { source: 3, base: 3, different: 0, missing: 0 },
      ...{ files: { source: 2, base: 2 }, exceptions: 0 },
    });
    expect(namedIn(base)).toEqual(["Bohrer Fotos: a.txt", "Bohrer @: b.txt"]);
    for (const who of names.filter((n) => n !== "member")) {
      for (const [method, url] of [
        ["POST", `/bases/${base}/imports`],
        ["GET", `${path(done.id)}/files`],
      ] as const) {
        const body =
          method === "POST" ? { format: "qatlas-one-base" } : undefined;
        expect((await send(method, url, who, body)).status, who).toBe(404);
      }
    }
  });
});

it("is one operation of the history, which takes the files out of the fields again", async () => {
  type Line = { id: string; kind: string };
  const base = newBase();
  const lineOf = async () =>
    (
      await ok<Listed<Line>>(send("GET", `/bases/${base}/history?limit=20`))
    ).data.filter(({ kind }) => kind === "import");
  const undo = async ({ id }: Line) => {
    const at = `/bases/${base}/history/${id}`;
    const { state } = await ok<{ state: string }>(
      send("GET", `${at}/undo-preview`),
    );
    return ok(send("POST", `${at}/undo`, "manager", { state }));
  };
  await execute(await prepare(base, simple("Verlauf")));
  await filesScanned(ws.own);
  const [created, ...none] = await lineOf();
  expect(none).toEqual([]);
  await execute(
    await prepare(base, simple("Verlauf", "eins", ["c", "a"])),
    "different",
  );
  const fields = () => namedIn(base).filter((one) => one.includes("Fotos"));
  expect(fields().sort()).toEqual([
    "Bohrer Fotos: a.txt",
    "Bohrer Fotos: c.txt",
  ]);
  const [changed] = (await lineOf()).filter(({ id }) => id !== created!.id);
  expect(await undo(changed!)).toMatchObject({ status: "done", changed: 1 });
  expect(fields()).toEqual(["Bohrer Fotos: a.txt"]);

  const other = newBase();
  await execute(await prepare(other, simple("Verlauf")));
  await filesScanned(ws.own);
  const { data } = await ok<Listed<Line>>(
    send("GET", `/bases/${other}/history?limit=20`),
  );
  const [line] = data.filter(({ kind }) => kind === "import");
  const at = `/bases/${other}/history/${line!.id}`;
  const { state } = await ok<{ state: string }>(
    send("GET", `${at}/undo-preview`),
  );
  expect(
    await ok(send("POST", `${at}/undo`, "manager", { state })),
  ).toMatchObject({ status: "done", trashed: 1 });
  expect(namedIn(other)).toEqual([]);
  // Files are no part of the history, they stay in the base.
  expect(storedIn(other)).toHaveLength(3);
});
