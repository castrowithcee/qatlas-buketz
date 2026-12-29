import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { zip } from "@/reader/test-files";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Imports of Markdown collections as pages, from the upload to the preview: through the API, the
// worker and the isolated reader of the stack, and the policies of their tables. Everything else is
// created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits the project and the teamspace
  "colleague", // likewise
  "reader", // reads both
  "member", // member of the workspace without a place
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const newToken = () => ({ id: randomUUID(), ...createApiTokenValue() });
const tokens = byName(newToken);
// All three of the editor.
const second = newToken();
const limited = newToken(); // for the teamspace only
const readOnly = newToken();
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const hiddenProject = randomUUID(); // nobody but the colleague sees it
const readProject = randomUUID(); // the editor only reads it
const archived = randomUUID();
const teamspace = randomUUID();
const foreignProject = randomUUID();
const labels = {
  concept: randomUUID(),
  guide: randomUUID(),
  inactive: randomUUID(),
  foreign: randomUUID(),
};
/** The page type from before pages had labels, which became the label of the concept. */
const conceptType = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const sha256 = (content: string | Buffer) =>
  createHash("sha256").update(content).digest("hex");
/** Must appear in no log and in no stored answer. */
const SECRET = `Vertraulich ${run}`;

type Who = Name | { token: string };
const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT",
  url: string,
  who: Who = "editor",
  body?: object | Buffer | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${typeof who === "string" ? tokens[who].token : who.token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body:
      body === undefined || typeof body === "string"
        ? body
        : Buffer.isBuffer(body)
          ? new Uint8Array(body)
          : JSON.stringify(body),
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

type Import = {
  id: string;
  projectId: string | null;
  teamspaceId: string | null;
  status: string;
  errorCode: string | null;
  pageCount: number | null;
  fileCount: number | null;
  version: number;
  parentId: string | null;
  defaultType: string | null;
  keepOriginals: boolean;
  uploaded: { files: number; bytes: number; archive: boolean };
  skipped: { hidden: number; macos: number; duplicates: string[] } | null;
  summary: {
    pages: Record<string, number>;
    files: Record<string, number>;
    changedInBuketz: number;
    openLinks: number;
    errors: number;
    unmappedTypes: number;
  } | null;
};
type Item = {
  number: number;
  kind: string;
  path: string;
  parent: number | null;
  title: string;
  type: string | null;
  labels: string[] | null;
  sourceLabels: string[];
  sourceType: string | null;
  outcome: string;
  objectId: string | null;
  changedInBuketz: boolean | null;
  changes: { field: string; changedInBuketz: boolean }[];
  openLinks: { line: number; text: string; kind: string; reason: string }[];
  notes: { code: string; line: number }[];
  error: { code: string } | null;
  blockedBy: string | null;
};
type Listed<T> = { data: T[]; nextCursor: string | null; version: number };

const importsOf = (place = `projects/${project}`) =>
  `/api/v1/${place}/page-imports`;
const path = (id: string) => `/api/v1/page-imports/${id}`;
const begin = async (
  source = `Wiki ${run}`,
  who?: Who,
  place?: string,
): Promise<Import> =>
  ok(await send("POST", importsOf(place), who, { source }), 201);
const upload = (
  id: string,
  name: string,
  content: Buffer | string,
  who?: Who,
) =>
  send(
    "POST",
    `${path(id)}/files?path=${encodeURIComponent(name)}`,
    who,
    content,
  );
const uploadZip = (id: string, content: Buffer, who?: Who) =>
  send("POST", `${path(id)}/archive`, who, content);
const against = (version: number) => ({ "If-Match": `"${version}"` });
const get = async (id: string, who?: Who): Promise<Import> =>
  ok(await send("GET", path(id), who));

/** Requests a step of the worker and waits for its end. */
async function work(
  { id, version }: { id: string; version: number },
  step: "reading" | "preview",
): Promise<Import> {
  await ok(
    await send(
      "POST",
      `${path(id)}/${step}`,
      "editor",
      undefined,
      against(version),
    ),
  );
  await waitFor(
    async () => sql(`SELECT status FROM app.page_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing"].includes(status),
    90_000,
    500,
  );
  return get(id);
}
/** An import of the archive that was read. */
async function read(
  contents: Record<string, string | Buffer>,
  source?: string,
  place?: string,
): Promise<Import> {
  const own = await begin(source, "editor", place);
  await ok(await uploadZip(own.id, zip(contents)), 201);
  return work(own, "reading");
}
const ALL =
  "number,kind,path,parent,title,type,sourceType,labels,sourceLabels,outcome,objectId,changedInBuketz,changes,openLinks,notes,error,blockedBy";
const preview = async (
  id: string,
  query = `?limit=100&fields=${ALL}`,
  who?: Who,
): Promise<Listed<Item>> =>
  ok(await send("GET", `${path(id)}/preview${query}`, who));
async function previewed(own: Import) {
  const done = await work(own, "preview");
  expect(done).toMatchObject({ status: "previewed", errorCode: null });
  const { data } = await preview(own.id);
  return { done, items: new Map(data.map((item) => [item.path, item])) };
}

/** Runs statements of the runtime role as the account, or for no account at all. */
function acting(who: Name | null, statements: string, token = ""): string {
  return psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null
SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statements}
COMMIT;`,
  );
}

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const inProject = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const inTeamspace = (n: Name, key: string) =>
    `('${teamspace}', '${ws.own}', 'teamspace', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-seiten-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Seitenimport 1 ${run}'), ('${ws.other}', 'Seitenimport 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["editor", "colleague", "reader", "member"] as const)
    .map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`)
    .join(",")}, ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.label (id, workspace_id, name, position, active, color) VALUES
  ('${labels.concept}', '${ws.own}', 'Konzept', 2, true, 'gray'),
  ('${labels.guide}', '${ws.own}', 'Anleitung', 3, true, 'gray'),
  ('${labels.inactive}', '${ws.own}', 'Alt', 4, false, 'gray'),
  ('${labels.foreign}', '${ws.other}', 'Fremd', 1, true, 'gray');
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${conceptType}', '${ws.own}', 'Konzept', 2);
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${hiddenProject}', '${ws.own}', 'H'),
  ('${readProject}', '${ws.own}', 'L'),
  ('${archived}', '${ws.own}', 'A'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    inProject(project, ws.own, "editor", "project_editor"),
    inProject(project, ws.own, "colleague", "project_editor"),
    inProject(project, ws.own, "reader", "project_viewer"),
    inProject(hiddenProject, ws.own, "colleague", "project_editor"),
    inProject(readProject, ws.own, "editor", "project_viewer"),
    inProject(archived, ws.own, "editor", "project_editor"),
    inProject(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
UPDATE app.project SET archived_at = now() WHERE id = '${archived}';
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    inTeamspace("editor", "project_editor"),
    inTeamspace("colleague", "project_editor"),
    inTeamspace("reader", "project_viewer"),
  ].join(",")};
COMMIT;
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${[
    ...names.map((n) => [ids[n], tokens[n], "false, NULL, NULL"] as const),
    [ids.editor, second, "false, NULL, NULL"] as const,
    [ids.editor, limited, `false, '{}', '{${teamspace}}'`] as const,
    [ids.editor, readOnly, "true, NULL, NULL"] as const,
  ]
    .map(
      ([user, token, scope]) =>
        `('${token.id}', '${user}', 'seiten ${run}', '${token.hash}', '${token.displayPrefix}', ${scope})`,
    )
    .join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeEach(() => {
  forgetRequests();
});

afterAll(async () => {
  forgetRequests();
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
UPDATE app.file_removal SET due_at = now();`,
  );
  expect(out).not.toContain("ERROR");
  // Leaves no content behind for the tests that count the storage.
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () => sql("SELECT count(*) FROM app.file_removal"),
    (count) => count === "0",
    30_000,
    500,
  );
});

type Content = { path: string | null; sha256: string; key: string };
/** Content of the storage, seen from the app. */
const isStored = (key: string) =>
  compose([
    "exec",
    "-T",
    "app",
    "sh",
    "-c",
    `[ -f /data/files/${key} ] && echo yes || echo no`,
  ]).trim() === "yes";
const contentsOf = (id: string) =>
  JSON.parse(
    sql(
      `SELECT COALESCE(json_agg(json_build_object('path', path, 'sha256', sha256, 'key', storage_key)), '[]')
         FROM app.page_import_content WHERE import_id = '${id}'`,
    ),
  ).sort((a: Content, b: Content) =>
    (a.path ?? "") < (b.path ?? "") ? -1 : 1,
  ) as Content[];

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const COLLECTION = {
  "vault/README.md": "# Start\n\n[[Ziel]] und [[doppelt]]\n",
  "vault/a/README.md": `---\ntype: Konzept\nowner: ${SECRET}\n---\n# Ordner A\n\n![Bild](img/x.png)\n`,
  "vault/a/b/c/Ziel.md": "Text\n\n[weg](fehlt.md)\n\n<b>HTML</b>\n",
  "vault/a/b/doppelt.md": "---\ntype: Sonstiges\n---\n",
  "vault/a/doppelt.md": "# Doppelt",
  "vault/a/img/x.png": PNG,
  "vault/.obsidian/app.json": "{}",
  "__MACOSX/vault/._README.md": "x",
};

describe("from an archive to the preview", () => {
  let own: Import;

  it("takes the archive without opening it, and answers nothing of it", async () => {
    const key = randomUUID();
    const created = await ok<Import>(
      await send(
        "POST",
        importsOf(),
        "editor",
        { source: SECRET },
        {
          "Idempotency-Key": key,
        },
      ),
      201,
    );
    expect(created).toEqual({
      id: created.id,
      projectId: project,
      teamspaceId: null,
      status: "uploading",
      errorCode: null,
      pageCount: null,
      fileCount: null,
      version: 1,
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    await refusal(
      await send(
        "POST",
        `${path(created.id)}/reading`,
        "editor",
        undefined,
        against(1),
      ),
      409,
      "conflict",
    );
    const archive = zip(COLLECTION);
    const uploaded = {
      files: 1,
      bytes: archive.length,
    };
    expect(await ok(await uploadZip(created.id, archive), 201)).toEqual(
      uploaded,
    );
    // Another one takes its place, and what was there goes.
    const [before] = contentsOf(created.id);
    expect(await ok(await uploadZip(created.id, archive), 201)).toEqual(
      uploaded,
    );
    const [now] = contentsOf(created.id);
    expect(now).toMatchObject({ path: null, sha256: sha256(archive) });
    expect(
      sql(
        `SELECT count(*) FROM app.file_removal WHERE storage_key = '${before!.key}'`,
      ),
    ).toBe("1");
    await refusal(await upload(created.id, "a.md", "x"), 409, "conflict");
    own = await get(created.id);
    expect(own).toMatchObject({
      version: 1,
      source: SECRET,
      uploaded: { ...uploaded, archive: true },
      skipped: null,
      summary: null,
    });
    expect(
      sql(`SELECT response_body FROM app.idempotency_key WHERE key = '${key}'`),
    ).not.toContain(SECRET);
  });

  it("reads the tree and unpacks through the reader", async () => {
    own = await work(own, "reading");
    expect(own).toMatchObject({
      status: "read",
      errorCode: null,
      pageCount: 7,
      fileCount: 1,
      skipped: { hidden: 1, macos: 1, duplicates: [] },
      uploaded: { files: 6, archive: false },
    });
    expect(
      contentsOf(own.id).map(({ path, sha256 }) => [path, sha256]),
    ).toEqual(
      Object.entries(COLLECTION)
        .filter(([name]) => !/obsidian|MACOSX/.test(name))
        .map(([name, content]) => [name, sha256(content)])
        .sort(([a], [b]) => (a! < b! ? -1 : 1)),
    );
    for (const { key } of contentsOf(own.id)) expect(isStored(key)).toBe(true);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}')
          || ' ' || (SELECT count(*) FROM app.page WHERE workspace_id = '${ws.own}')
          || ' ' || (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}')
          || ' ' || (SELECT count(*) FROM app.change WHERE object_id = '${own.id}')`,
      ),
    ).toBe("0 0 0 0");
    await refusal(
      await send(
        "POST",
        `${path(own.id)}/reading`,
        "editor",
        undefined,
        against(own.version),
      ),
      409,
      "conflict",
    );
    await refusal(await uploadZip(own.id, zip({ a: "" })), 409, "conflict");
  });

  it("maps labels by their name until somebody decides", async () => {
    const mapping = async () =>
      (await ok<Listed<object>>(await send("GET", `${path(own.id)}/mapping`)))
        .data;
    expect(await mapping()).toEqual([
      {
        source: "Konzept",
        label: labels.concept,
        target: conceptType,
        decided: false,
        pages: 1,
      },
      {
        source: "Sonstiges",
        label: null,
        target: null,
        decided: false,
        pages: 1,
      },
    ]);
    const change = async (body: object) =>
      send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: own.version,
        ...body,
      });
    for (const target of [randomUUID(), labels.foreign, labels.inactive]) {
      const error = await refusal(
        await change({ labels: [{ source: "Konzept", target }] }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("labels.0.target");
      // The calls from before pages had labels.
      for (const [body, field] of [
        [{ types: [{ source: "Konzept", target }] }, "types.0.target"],
        [{ defaultType: target }, "defaultType"],
      ] as const) {
        expect(
          await refusal(await change(body), 400, "invalid_request"),
        ).toMatchObject({ field, message: error.message });
      }
    }
    const unknown = await refusal(
      await change({ labels: [{ source: SECRET, target: null }] }),
      400,
      "invalid_request",
    );
    expect(JSON.stringify(unknown)).not.toContain(SECRET);
    own = {
      ...own,
      ...(await ok<Import>(
        await change({
          types: [{ source: "Sonstiges", target: labels.guide.toUpperCase() }],
          defaultType: conceptType,
        }),
      )),
    };
    expect(own.status).toBe("read");
    expect(await mapping()).toMatchObject([
      { decided: false },
      { source: "Sonstiges", label: labels.guide, decided: true },
    ]);
  });

  it("shows the tree, the links without a target and the notes", async () => {
    const { done, items } = await previewed(own);
    own = done;
    expect(done.summary).toMatchObject({
      pages: { new: 7, same: 0, different: 0, trashed: 0, invalid: 0 },
      files: { new: 1 },
      changedInBuketz: 0,
      openLinks: 2,
      errors: 0,
      unmappedTypes: 0,
    });
    const tree = [...items.values()].map(({ path, parent, title }) => [
      path,
      parent === null
        ? null
        : [...items.values()].find(({ number }) => number === parent)!.path,
      title,
    ]);
    expect(tree).toEqual([
      ["README.md", null, "Start"],
      ["a", null, "Ordner A"],
      ["a/b", "a", "b"],
      ["a/b/c", "a/b", "c"],
      ["a/b/c/Ziel.md", "a/b/c", "Ziel"],
      ["a/b/doppelt.md", "a/b", "doppelt"],
      ["a/doppelt.md", "a", "Doppelt"],
      ["a/img/x.png", null, "x.png"],
    ]);
    expect(items.get("README.md")).toMatchObject({
      labels: [labels.concept],
      outcome: "new",
      objectId: null,
      openLinks: [
        { line: 3, text: "[[doppelt]]", kind: "page", reason: "ambiguous" },
      ],
    });
    expect(items.get("a/b/c/Ziel.md")).toMatchObject({
      openLinks: [{ line: 3, reason: "dead" }],
    });
    expect(items.get("a/b/c/Ziel.md")!.notes[0]).toMatchObject({
      code: "html_as_text",
      line: 5,
    });
    expect(items.get("a")).toMatchObject({
      sourceLabels: ["Konzept"],
      labels: [labels.concept],
      sourceType: "Konzept",
      type: conceptType,
      openLinks: [],
    });
    expect(items.get("a/b/doppelt.md")!.labels).toEqual([labels.guide]);
  });

  it("is paged and can be filtered", async () => {
    const paths: string[] = [];
    let cursor: string | null = null;
    do {
      const query = `?limit=3&fields=path${cursor ? `&cursor=${cursor}` : ""}`;
      const page: Listed<Item> = await preview(own.id, query);
      expect(page.version).toBe(own.version);
      paths.push(...page.data.map(({ path }) => path));
      cursor = page.nextCursor;
    } while (cursor);
    expect(paths).toHaveLength(8);
    const some = async (filter: string) =>
      (await preview(own.id, `?fields=path&${filter}`)).data.map(
        ({ path }) => path,
      );
    expect(await some("kind=file")).toEqual(["a/img/x.png"]);
    expect(await some("finding=links")).toEqual(["README.md", "a/b/c/Ziel.md"]);
    expect(await some("finding=notes")).toEqual(["a/b/c/Ziel.md"]);
    expect(await some("outcome=same")).toEqual([]);
  });

  it("ends with a new mapping, and lists the originals only if they are kept", async () => {
    const changed = await ok<Import>(
      await send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: own.version,
        keepOriginals: true,
      }),
    );
    await refusal(
      await send("GET", `${path(own.id)}/preview`),
      409,
      "conflict",
    );
    const done = await work({ ...own, ...changed }, "preview");
    expect(done.summary!.files.new).toBe(6);
    expect(
      (await preview(own.id, "?limit=100&kind=original&fields=path")).data,
    ).toHaveLength(5);
  });

  it("leaves nothing of the collection in the logs", () => {
    expect(
      compose(["logs", "--no-color", "worker", "reader", "app"]),
    ).not.toContain(SECRET);
    expect(
      sql(`SELECT count(*) FROM app.job WHERE payload::text LIKE '%${run}%'`),
    ).toBe("0");
  });

  it("goes with everything uploaded when it is discarded", async () => {
    const contents = contentsOf(own.id);
    const { version } = await get(own.id);
    await refusal(
      await send(
        "DELETE",
        path(own.id),
        "editor",
        undefined,
        against(version + 1),
      ),
      409,
      "version_conflict",
    );
    const response = await send(
      "DELETE",
      path(own.id),
      "editor",
      undefined,
      against(version),
    );
    expect(response.status).toBe(204);
    await refusal(await send("GET", path(own.id)), 404, "not_found");
    const keys = contents.map(({ key }) => `'${key}'`).join(",");
    expect(
      sql(
        `SELECT count(*) FROM app.file_removal WHERE storage_key IN (${keys})`,
      ),
    ).toBe(String(contents.length));
    psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.file_removal WHERE storage_key IN (${keys})`,
        ),
      (count) => count === "0",
      30_000,
      500,
    );
    expect(isStored(contents[0]!.key)).toBe(false);
  });
});

describe("files one by one", () => {
  it("make the same collection, each path once", async () => {
    const own = await begin(
      `Einzeln ${run}`,
      "editor",
      `teamspaces/${teamspace}`,
    );
    expect(own).toMatchObject({ projectId: null, teamspaceId: teamspace });
    await ok(await upload(own.id, "wiki/a.md", "alt"), 201);
    expect(
      await ok(await upload(own.id, "./wiki//a.md", "![](b.png)"), 201),
    ).toEqual({
      files: 1,
      bytes: 10,
    });
    await ok(await upload(own.id, "wiki/b.png", PNG), 201);
    for (const name of ["", "/a.md", "../a.md", "a\\b.md", "C:/a.md"]) {
      const error = await refusal(
        await upload(own.id, name, "x"),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("path");
    }
    await refusal(
      await uploadZip(own.id, zip({ "a.md": "" })),
      409,
      "conflict",
    );
    const done = await work(own, "reading");
    // The folder stays, unlike the one around an archive.
    expect(done).toMatchObject({ status: "read", pageCount: 2, fileCount: 1 });
    const { items } = await previewed(done);
    expect([...items.keys()]).toEqual(["wiki", "wiki/a.md", "wiki/b.png"]);
    expect(items.get("wiki/a.md")!.openLinks).toEqual([]);
  });
});

describe("what cannot be taken over", () => {
  it.each<[string, () => Buffer, string]>([
    [
      "a path upwards",
      () => zip({ "a.md": "", "../../b.md": "x" }),
      "unsafe_path",
    ],
    [
      "an absolute path",
      () => zip({ "a.md": "", "/etc/b.md": "x" }),
      "unsafe_path",
    ],
    [
      "too much unpacked content",
      () => zip({ "a.md": "", "b.bin": Buffer.alloc(201 * 1024 * 1024) }),
      "archive_too_large",
    ],
    [
      "a password",
      () => zip({ "a.md": "x" }, { encrypted: true }),
      "archive_password",
    ],
    ["no archive", () => Buffer.from("# Text"), "archive_damaged"],
    ["no Markdown", () => zip({ "a.txt": "x" }), "no_markdown"],
  ])(
    "ends the import for %s",
    async (_, archive, errorCode) => {
      const own = await begin(`Angriff ${run}`);
      await ok(await uploadZip(own.id, archive()), 201);
      const done = await work(own, "reading");
      expect(done).toMatchObject({
        status: "failed",
        errorCode,
        pageCount: null,
      });
      expect(contentsOf(own.id).map(({ path }) => path)).toEqual([null]);
      await refusal(
        await send(
          "POST",
          `${path(own.id)}/preview`,
          "editor",
          undefined,
          against(done.version),
        ),
        409,
        "conflict",
      );
    },
    180_000,
  );

  it("stands at its page or file and holds up nothing else", async () => {
    const own = await read({
      "ordner/README.md": Buffer.from([0x23, 0x20, 0xff, 0xfe]),
      "ordner/gut.md": "# Gut",
      "gross.md": "x".repeat(1_000_001),
      "nul.md": "a\0b",
      [`${"n".repeat(256)}.png`]: PNG,
    });
    const { done, items } = await previewed(own);
    expect(done.summary).toMatchObject({
      pages: { new: 2, invalid: 2 },
      files: { invalid: 1 },
      errors: 4,
    });
    // The folder comes without content, so that what lies in it has a place.
    expect(items.get("ordner")).toMatchObject({
      outcome: "new",
      title: "ordner",
      error: { code: "not_utf8" },
    });
    expect(items.get("ordner/gut.md")!.outcome).toBe("new");
    expect(items.get("gross.md")).toMatchObject({
      outcome: "invalid",
      error: { code: "markdown_too_large", limit: 1_000_000 },
    });
    expect(items.get("nul.md")!.error!.code).toBe("not_storable");
    expect(items.get(`${"n".repeat(256)}.png`)!.error!.code).toBe(
      "invalid_name",
    );
  });
});

describe("a repeated import", () => {
  const source = `Wiederholt ${run}`;
  type Page = { id: string; version: number; revision: number };
  const createPage = async (
    title: string,
    content: string,
    parentId?: string,
  ) =>
    ok<Page>(
      await send("POST", `/api/v1/projects/${project}/pages`, "editor", {
        title,
        labels: [labels.concept],
        content,
        parentId,
      }),
      201,
    );
  /** What an execution leaves behind. */
  const origin = (
    of: string,
    page: Page,
    title: string,
    written: string,
    links: object = {},
  ) =>
    acting(
      "editor",
      `INSERT INTO page_import_origin
  (workspace_id, place_id, source, kind, path, page_id, sha256, title, type_id, revision, links)
  VALUES ('${ws.own}', '${project}', '${source}', 'page', '${of}', '${page.id}', '${sha256(written)}',
          '${title}', '${conceptType}', ${page.revision}, '${JSON.stringify(links)}');`,
    );
  const remember = (more = "") =>
    acting(
      "editor",
      `INSERT INTO page_import_source (workspace_id, place_id, source, strips_root, default_type_id)
  VALUES ('${ws.own}', '${project}', '${source}', false, '${conceptType}') ON CONFLICT DO NOTHING;${more}`,
    );

  it("tells what is the same, what the source changed and what somebody changed here", async () => {
    const pages = {
      same: await createPage("Gleich", "Text"),
      changed: await createPage("Quelle", "alt"),
      edited: await createPage("Hier", "Text"),
      retitled: await createPage("Titel", "Text"),
      trashed: await createPage("Weg", "Text"),
      linking: await createPage("Verweis", "[[neu]]"),
    };
    expect(remember()).toBe("");
    expect(
      origin("gleich.md", pages.same, "Gleich", "# Gleich\n\nText [[weg]]", {
        "page:weg.md": pages.trashed.id,
      }),
    ).toBe("");
    expect(
      origin("quelle.md", pages.changed, "Quelle", "# Quelle\n\nalt"),
    ).toBe("");
    expect(origin("hier.md", pages.edited, "Hier", "# Hier\n\nText")).toBe("");
    expect(origin("titel.md", pages.retitled, "Titel", "# Titel\n\nText")).toBe(
      "",
    );
    expect(origin("weg.md", pages.trashed, "Weg", "# Weg\n\nText")).toBe("");
    expect(
      origin("verweis.md", pages.linking, "Verweis", "# Verweis\n\n[[neu]]", {
        "page:neu.md": null,
      }),
    ).toBe("");
    await ok(
      await send("PATCH", `/api/v1/pages/${pages.retitled.id}`, "colleague", {
        version: pages.retitled.version,
        title: "Anders",
      }),
    );
    const put = await send(
      "PUT",
      `/api/v1/pages/${pages.edited.id}/content`,
      "colleague",
      "Text von hier",
      { "Content-Type": "text/markdown", ...against(pages.edited.revision) },
    );
    expect(put.status, await put.text()).toBe(200);
    const removed = await send(
      "DELETE",
      `/api/v1/pages/${pages.trashed.id}`,
      "colleague",
      undefined,
      against(pages.trashed.version),
    );
    expect(removed.ok).toBe(true);

    const own = await read(
      {
        "gleich.md": "# Gleich\n\nText [[weg]]",
        "quelle.md": "# Quelle\n\nneu",
        "hier.md": "# Hier\n\nText",
        "titel.md": "# Titel\n\nText",
        "weg.md": "# Weg\n\nText",
        "verweis.md": "# Verweis\n\n[[neu]]",
        "neu.md": "# Neu",
      },
      source,
    );
    expect(own.defaultType).toBe(conceptType);
    const { done, items } = await previewed(own);
    expect(done.summary).toMatchObject({
      pages: { new: 1, same: 1, different: 4, trashed: 1, invalid: 0 },
      changedInBuketz: 2,
    });
    const at = (path: string) => {
      const { outcome, objectId, changedInBuketz, changes } = items.get(path)!;
      return [
        outcome,
        objectId,
        changedInBuketz,
        changes.map(({ field }) => field),
      ];
    };
    // Its link to a page in the trash is no difference.
    expect(at("gleich.md")).toEqual(["same", pages.same.id, null, []]);
    expect(items.get("gleich.md")!.openLinks).toMatchObject([
      { reason: "trashed" },
    ]);
    expect(at("quelle.md")).toEqual([
      "different",
      pages.changed.id,
      false,
      ["content"],
    ]);
    expect(at("hier.md")).toEqual([
      "different",
      pages.edited.id,
      true,
      ["content"],
    ]);
    expect(at("titel.md")).toEqual([
      "different",
      pages.retitled.id,
      true,
      ["title"],
    ]);
    expect(at("weg.md")).toEqual(["trashed", pages.trashed.id, null, []]);
    // Its target comes only now.
    expect(at("verweis.md")).toEqual([
      "different",
      pages.linking.id,
      false,
      ["content"],
    ]);
    expect(at("neu.md")).toEqual(["new", null, null, []]);
  });

  it("takes the labels of the front matter instead of the type", async () => {
    const own = await read(
      {
        "a.md": "---\ntype: Anleitung\nlabels: [Konzept, Unbekannt]\n---\n# A",
      },
      `Etiketten ${run}`,
    );
    const { done, items } = await previewed(own);
    expect(items.get("a.md")).toMatchObject({
      sourceLabels: ["Konzept", "Unbekannt"],
      labels: [labels.concept],
    });
    expect(done.summary).toMatchObject({ unmappedTypes: 1 });
  });

  it("compares files by their content and name", async () => {
    const file = await ok<{ id: string }>(
      await send(
        "POST",
        `/api/v1/projects/${project}/files?name=x.png`,
        "editor",
        PNG,
      ),
      201,
    );
    const fileOrigin = `INSERT INTO page_import_origin (workspace_id, place_id, source, kind, path, file_id, sha256, title)
  VALUES ('${ws.own}', '${project}', '${source}', 'file', 'x.png', '${file.id}', '${sha256(PNG)}', 'x.png');`;
    expect(remember(fileOrigin)).toBe("");
    const outcomes = async (content: Buffer) =>
      (
        await previewed(await read({ "leer.md": "", "x.png": content }, source))
      ).items.get("x.png");
    expect(await outcomes(PNG)).toMatchObject({
      outcome: "same",
      objectId: file.id,
    });
    expect(await outcomes(Buffer.from("anders"))).toMatchObject({
      outcome: "different",
      changedInBuketz: false,
    });
  });

  it("goes below the chosen page, as long as that is there", async () => {
    const parent = await createPage("Oben", "");
    const elsewhere = randomUUID();
    const added = psqlSession(
      "postgres",
      `BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    VALUES ('${elsewhere}', '${ws.own}', '${hiddenProject}', 1, '${SECRET}', '${conceptType}')
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;`,
    );
    expect(added).not.toContain("ERROR");
    const own = await read({ "a.md": "# A" }, `Unterhalb ${run}`);
    const choose = (parentId: string, version = own.version) =>
      send("PATCH", `${path(own.id)}/mapping`, "editor", { version, parentId });
    const messages = new Set<string>();
    for (const id of [randomUUID(), elsewhere]) {
      const error = await refusal(await choose(id), 400, "invalid_request");
      expect(error.field).toBe("parentId");
      messages.add(error.message);
    }
    expect(messages.size).toBe(1);
    const chosen = await ok<Import>(await choose(parent.id));
    expect((await get(own.id)).parentId).toBe(parent.id);
    sql(`UPDATE app.page SET deleted_at = now() WHERE id = '${parent.id}'`);
    expect(await work({ ...own, ...chosen }, "preview")).toMatchObject({
      status: "failed",
      errorCode: "parent_missing",
    });
  });
});

describe("links to issues", () => {
  it("go to a task of the workspace that came from there, as far as the account sees it", async () => {
    const task = (
      origins: string,
      place: string,
      title: string,
      more = "NULL",
    ) => {
      const id = randomUUID();
      const out = psqlSession(
        "postgres",
        `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${place}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, deleted_at)
  SELECT task_id, '${ws.own}', '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1), ${more} FROM assigned;
INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id)
  VALUES ('${ws.own}', '${place}', 'github:Acme/App', '${origins}', '${id}');`,
      );
      expect(out).not.toContain("ERROR");
      return id;
    };
    task("issue-1", project, "Sichtbar");
    task("issue-2", hiddenProject, SECRET);
    task("issue-3", project, SECRET, "now()");
    task("5", project, "Nummer");
    task("issue-5", project, "Nummer");
    // Elsewhere one is enough, two are not, and one of the place itself comes first.
    task("issue-6", readProject, "Lesbar");
    task("issue-7", readProject, "Lesbar");
    task("7", readProject, "Lesbar");
    task("issue-8", readProject, "Lesbar");
    task("issue-8", project, "Sichtbar");
    const link = (n: number) => `https://github.com/acme/app/issues/${n}`;
    const own = await read(
      {
        "a.md": [1, 2, 3, 4, 5, 6, 7, 8]
          .map((n) => `[${n}](${link(n)})`)
          .join("\n\n"),
      },
      `Issues ${run}`,
    );
    const { done, items } = await previewed(own);
    expect(done.summary).toMatchObject({ openLinks: 5, issueLinks: 5 });
    // Hidden, deleted and unknown are told in the same words.
    expect(items.get("a.md")!.openLinks).toEqual([
      ...[2, 3, 4].map((n) => ({
        line: 2 * n - 1,
        text: `[${n}](${link(n)})`,
        kind: "issue",
        reason: "no_task",
      })),
      ...[5, 7].map((n) => ({
        line: 2 * n - 1,
        text: `[${n}](${link(n)})`,
        kind: "issue",
        reason: "ambiguous",
      })),
    ]);
    expect(JSON.stringify([...items.values()])).not.toContain(SECRET);
  });
});

describe("rights", () => {
  const strangers: Who[] = [
    "colleague",
    "reader",
    "member",
    "outsider",
    second,
    limited,
  ];

  it("need the permission to edit in the place, which takes pages", async () => {
    const before = sql("SELECT count(*) FROM app.page_import");
    for (const [who, place, status, code] of [
      ["reader", `projects/${project}`, 403, "forbidden"],
      ["reader", `teamspaces/${teamspace}`, 403, "forbidden"],
      ["member", `projects/${project}`, 404, "not_found"],
      ["member", `teamspaces/${teamspace}`, 404, "not_found"],
      ["outsider", `projects/${project}`, 404, "not_found"],
      ["outsider", `teamspaces/${teamspace}`, 404, "not_found"],
      ["editor", `projects/${foreignProject}`, 404, "not_found"],
      ["editor", `projects/${hiddenProject}`, 404, "not_found"],
      // Each kind of place has its own way.
      ["editor", `projects/${teamspace}`, 404, "not_found"],
      ["editor", `teamspaces/${project}`, 404, "not_found"],
      [limited, `projects/${project}`, 404, "not_found"],
    ] as const) {
      const body = { source: "x" };
      await refusal(
        await send("POST", importsOf(place), who, body),
        status,
        code,
      );
      await refusal(await send("GET", importsOf(place), who), status, code);
    }
    await refusal(
      await send("POST", importsOf(), readOnly, { source: "x" }),
      403,
      "token_read_only",
    );
    await refusal(
      await send("POST", importsOf(`projects/${archived}`), "editor", {
        source: "x",
      }),
      409,
      "conflict",
    );
    expect(sql("SELECT count(*) FROM app.page_import")).toBe(before);
  });

  it("leave every step to whoever made the import", async () => {
    const open = await begin(`Rechte ${run}`);
    const done = await read({ "a.md": `# ${SECRET}` }, `Rechte ${run}`);
    const { done: own } = await previewed(done);
    const calls = [
      (id: string, who: Who) => send("GET", path(id), who),
      (id: string, who: Who) =>
        send("DELETE", path(id), who, undefined, against(own.version)),
      (id: string, who: Who) => uploadZip(id, zip({ "a.md": "" }), who),
      (id: string, who: Who) => upload(id, "a.md", "x", who),
      (id: string, who: Who) =>
        send("POST", `${path(id)}/reading`, who, undefined, against(1)),
      (id: string, who: Who) => send("GET", `${path(id)}/mapping`, who),
      (id: string, who: Who) =>
        send("PATCH", `${path(id)}/mapping`, who, {
          version: 1,
          keepOriginals: true,
        }),
      (id: string, who: Who) =>
        send(
          "POST",
          `${path(id)}/preview`,
          who,
          undefined,
          against(own.version),
        ),
      (id: string, who: Who) => send("GET", `${path(id)}/preview`, who),
      (id: string, who: Who) =>
        send("POST", `${path(id)}/execution`, who, {
          version: own.version,
          overwrite: "different",
        }),
      (id: string, who: Who) => send("GET", `${path(id)}/execution`, who),
      (id: string, who: Who) => send("GET", `${path(id)}/absent-entries`, who),
    ];
    for (const [index, call] of calls.entries()) {
      const unknown = await (await call(randomUUID(), "editor")).json();
      for (const who of strangers) {
        for (const id of [own.id, open.id]) {
          const hidden = await call(id, who);
          expect(hidden.status, `${index}`).toBe(404);
          expect(await hidden.json()).toEqual(unknown);
        }
      }
    }
    for (const who of ["colleague", second] as const) {
      expect(
        (await ok<Listed<Import>>(await send("GET", importsOf(), who))).data,
      ).toEqual([]);
    }
    expect(await get(own.id)).toMatchObject({
      version: own.version,
      status: "previewed",
    });
    expect(contentsOf(open.id)).toEqual([]);
  });

  it("hold in the database as well", async () => {
    const own = await read({ "a.md": "# A" }, `Datenbank ${run}`);
    const rows = `SELECT (SELECT count(*) FROM page_import WHERE id = '${own.id}')
      || ' ' || (SELECT count(*) FROM page_import_item WHERE import_id = '${own.id}')
      || ' ' || (SELECT count(*) FROM page_import_content WHERE import_id = '${own.id}');`;
    // The page and its original.
    expect(acting("editor", rows, tokens.editor.id)).toBe("1 2 1");
    for (const [who, token] of [
      ["editor", ""],
      ["editor", second.id],
      ["editor", limited.id],
      ["colleague", ""],
      ["reader", ""],
      ["member", ""],
      ["outsider", ""],
      [null, ""],
    ] as const) {
      expect(acting(who, rows, token), `${who} ${token}`).toBe("0 0 0");
      acting(
        who,
        `UPDATE page_import SET source = 'x' WHERE id = '${own.id}';
UPDATE page_import_item SET title = 'x' WHERE import_id = '${own.id}';
DELETE FROM page_import_content WHERE import_id = '${own.id}';
DELETE FROM page_import WHERE id = '${own.id}';`,
        token,
      );
    }
    expect(await get(own.id)).toMatchObject({
      version: own.version,
      uploaded: { files: 1 },
    });
    const insert = (who: Name, by: Name, place: string) =>
      acting(
        who,
        `INSERT INTO page_import (workspace_id, place_id, created_by, source) VALUES ('${ws.own}', '${place}', '${ids[by]}', 'x');`,
      );
    for (const [who, by, place] of [
      ["reader", "reader", project],
      ["colleague", "editor", project],
      ["editor", "editor", hiddenProject],
      ["outsider", "outsider", project],
    ] as const) {
      expect(insert(who, by, place)).toContain("row-level security");
    }
    // The content of somebody else cannot be taken into an import.
    const [content] = contentsOf(own.id);
    const other = await begin(`Fremd ${run}`, "colleague");
    expect(
      acting(
        "colleague",
        `INSERT INTO page_import_content (storage_key, import_id, workspace_id, path, size, sha256)
  VALUES ('${content!.key}x', '${other.id}', '${ws.own}', 'a', 1, '${content!.sha256}');`,
        tokens.colleague.id,
      ),
    ).toContain("row-level security");
  });

  it("keep where pages come from to those who edit there", async () => {
    const page = await ok<{ id: string; version: number }>(
      await send("POST", `/api/v1/projects/${project}/pages`, "editor", {
        title: "Herkunft",
        labels: [labels.concept],
      }),
      201,
    );
    const insert = (who: Name, place = project) =>
      acting(
        who,
        `INSERT INTO page_import_origin (workspace_id, place_id, source, kind, path, page_id, title)
  VALUES ('${ws.own}', '${place}', 'herkunft', 'page', 'a.md', '${page.id}', 'Herkunft');`,
      );
    for (const who of ["reader", "member", "outsider"] as const) {
      expect(insert(who), who).toContain("row-level security");
    }
    // The page does not lie there.
    expect(insert("editor", teamspace)).toContain("row-level security");
    expect(insert("editor")).toBe("");
    const count = (who: Name | null) =>
      acting(
        who,
        `SELECT count(*) FROM page_import_origin WHERE page_id = '${page.id}';`,
      );
    expect(count("colleague")).toBe("1");
    for (const who of ["reader", "member", "outsider", null] as const) {
      expect(count(who), `${who}`).toBe("0");
    }
    // It leaves the place, and what it came from stays behind.
    const moved = acting(
      "editor",
      `UPDATE page SET place_id = '${teamspace}' WHERE id = '${page.id}';`,
    );
    expect(moved).toBe("");
    expect(
      sql(
        `SELECT count(*) FROM app.page_import_origin WHERE page_id = '${page.id}'`,
      ),
    ).toBe("0");
  });
});

describe("the cleanup", () => {
  it("deletes what was not executed in time, and those of deleted accounts", async () => {
    const [expired, kept, ownerless] = [
      await begin(`Ablauf ${run}`),
      await begin(`Ablauf ${run}`),
      await begin(`Ablauf ${run}`),
    ];
    await ok(await upload(expired.id, "a.md", "x"), 201);
    const [content] = contentsOf(expired.id);
    const gone = randomUUID();
    const out = psqlSession(
      "postgres",
      `UPDATE app.page_import SET expires_at = now() - interval '1 second' WHERE id = '${expired.id}';
INSERT INTO app.auth_user (id, name, email, email_verified, locked_at, deleted_at)
  VALUES ('${gone}', 'Weg', 'deleted:${gone}', false, now(), now());
UPDATE app.page_import SET created_by = '${gone}', created_by_token = NULL WHERE id = '${ownerless.id}';`,
    );
    expect(out).not.toContain("ERROR");
    // All that a transaction without an account reaches.
    expect(
      acting(
        null,
        `SELECT string_agg(id::text, ',' ORDER BY id::text) FROM page_import WHERE workspace_id = '${ws.own}';`,
      ),
    ).toBe([expired.id, ownerless.id].sort().join(","));
    const job = psql(
      "buketz_app",
      "INSERT INTO job (type) VALUES ('imports.cleanup') RETURNING id",
    );
    expect(
      await waitFor(
        async () => sql(`SELECT status FROM app.job WHERE id = ${job}`),
        (status) => status === "done",
        30_000,
        500,
      ),
    ).toBe("done");
    expect(
      sql(
        `SELECT string_agg(id::text, ',') FROM app.page_import WHERE id IN ('${expired.id}', '${kept.id}', '${ownerless.id}')`,
      ),
    ).toBe(kept.id);
    expect(
      sql(
        `SELECT count(*) FROM app.file_removal WHERE storage_key = '${content!.key}'`,
      ),
    ).toBe("1");
    sql(`DELETE FROM app.auth_user WHERE id = '${gone}'`);
  });

  it("takes the contents along when the place is deleted", async () => {
    const place = randomUUID();
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.own}', 'Weg');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
  SELECT '${place}', '${ws.own}', '${ids.editor}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor';`,
    );
    expect(out).not.toContain("ERROR");
    const own = await begin(`Ort ${run}`, "editor", `projects/${place}`);
    await ok(await upload(own.id, "a.md", "x"), 201);
    const [content] = contentsOf(own.id);
    sql(`DELETE FROM app.project WHERE id = '${place}'`);
    expect(
      sql(`SELECT count(*) FROM app.page_import WHERE id = '${own.id}'`),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.file_removal WHERE storage_key = '${content!.key}'`,
      ),
    ).toBe("1");
  });
});
