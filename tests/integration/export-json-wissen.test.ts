import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { buffer } from "node:stream/consumers";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import { createApiTokenValue } from "@/lib/tokens/token";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { baseUrl, filesScanned, psql, psqlSession, waitFor } from "./stack";

// The pages, boards and files in the export of a workspace, and the archive with their contents. They
// are written through the API, so that their contents are stored as usual. What an account
// must not learn of is called "Verborgen" or "Gelöscht" throughout.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // sees every place
  "editor", // edits the open project and the open teamspace
  "reader", // reads both
  "admin", // administers the workspace without a role in any place
  "outsider", // owner of another workspace
  // Read the project with the large files, until something happens.
  "pauser",
  "loser",
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const person = (n: Name) => ({ id: ids[n], name: `Name ${n}` });

const ws = { own: randomUUID(), other: randomUUID(), large: randomUUID() };
const project = {
  open: randomUUID(),
  archived: randomUUID(),
  hidden: randomUUID(),
  large: randomUUID(),
};
const teamspace = randomUUID();
const base = randomUUID();
const label = randomUUID();
/** The page type from before pages had labels, which became that label. */
const type = randomUUID();
/** From when pages were Markdown text, with two versions. */
const legacy = randomUUID();
/** Its current content is no content of a page. */
const broken = randomUUID();
const page = {} as Record<
  "root" | "child" | "second" | "space" | "archived" | "hidden" | "trashed",
  string
>;
const file = {} as Record<
  "plan" | "space" | "archived" | "hidden" | "moved" | "blocked",
  string
>;
const board = {} as Record<
  "open" | "space" | "images" | "archived" | "hidden" | "broken" | "trashed",
  string
>;
const folder = {} as Record<"outer" | "inner" | "hidden", string>;
/** More than all buffers between the storage and a reader that pauses, twice. */
const LARGE_BYTES = 30 * 1024 * 1024;
const large: { id: string; sha256: string }[] = [];

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");
const FUTURE = {
  formatVersion: FORMAT_VERSION + 1,
  type: "doc",
  content: [
    {
      type: "hologram",
      attrs: { id: "aaaaaaaaaaa1", depth: 3 },
      content: [{ type: "text", text: "bleibt" }],
    },
    { type: "base", attrs: { id: "aaaaaaaaaaa2", base } },
    {
      type: "paragraph",
      attrs: { id: "aaaaaaaaaaa3" },
      content: [
        { type: "mention", attrs: { account: ids.editor } },
        // Nobody of this workspace, as if the account had left the project.
        { type: "mention", attrs: { account: ids.outsider } },
      ],
    },
  ],
};

function admin(sql: string) {
  const out = psqlSession("postgres", sql);
  expect(out).not.toContain("ERROR");
}
const sql = (text: string) => psql("postgres", text);
const sha256 = (content: Uint8Array) =>
  createHash("sha256").update(content).digest("hex");

const get = (url: string, who: Name, method = "GET") =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
async function send<T = { id: string; version: number }>(
  method: "POST" | "PUT",
  url: string,
  who: Name,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body,
  });
  const answer = await response.json();
  expect(response.ok, JSON.stringify(answer)).toBe(true);
  return answer;
}
const addPage = async (
  place: string,
  who: Name,
  title: string,
  content: string,
  parentId: string | null = null,
) =>
  (
    await send(
      "POST",
      `/api/v1/${place}/pages`,
      who,
      JSON.stringify({ title, labels: [label], content, parentId }),
      { "Content-Type": "application/json" },
    )
  ).id;
const addFile = async (
  place: string,
  who: Name,
  name: string,
  content: BodyInit,
) =>
  (
    await send(
      "POST",
      `/api/v1/${place}/files?name=${encodeURIComponent(name)}`,
      who,
      content,
    )
  ).id;
const addVersion = (id: string, who: Name, content: BodyInit) =>
  send("POST", `/api/v1/files/${id}/versions`, who, content, {
    "If-Match": "1",
  });

beforeAll(async () => {
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role("workspace", key)})`;
  const at = (
    place: string,
    n: Name,
    key: string,
    kind = "project",
    workspace = ws.own,
  ) =>
    `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role("project", key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-json-wissen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.own}', 'Export Wissen ${run}'), ('${ws.other}', 'Fremd ${run}'), ('${ws.large}', 'Groß ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "editor", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "admin", "admin"),
    member(ws.other, "outsider", "owner"),
    member(ws.large, "owner", "owner"),
    member(ws.large, "pauser", "member"),
    member(ws.large, "loser", "member"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.open}', '${ws.own}', 'Offen'), ('${project.archived}', '${ws.own}', 'Alt'),
  ('${project.hidden}', '${ws.own}', 'Verborgenes Projekt'), ('${project.large}', '${ws.large}', 'Groß');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Verborgene Base');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project.open, "editor", "project_editor"),
    at(teamspace, "editor", "project_editor", "teamspace"),
    at(project.open, "reader", "project_viewer"),
    at(teamspace, "reader", "project_viewer", "teamspace"),
    at(project.large, "pauser", "project_viewer", "project", ws.large),
    at(project.large, "loser", "project_viewer", "project", ws.large),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${label}', '${ws.own}', 'Plan', 2, 'gray');
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);
BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, version, created_by)
  VALUES ('${legacy}', '${ws.own}', '${project.open}', 100, 'Neu', '${type}', 2, '${ids.owner}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by) VALUES
  ('${legacy}', '${ws.own}', 1, 'Alt', '${type}', E'# Alt\\n\\nerster Text\\n', '${ids.owner}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by) VALUES
  ('${legacy}', '${ws.own}', 2, 'Neu', '${type}', E'# Alt\\n\\nzweiter Text\\n', '${ids.editor}');
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by)
  VALUES ('${broken}', '${ws.own}', '${project.open}', 101, 'Defekt', '${type}', '${ids.owner}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by)
  VALUES ('${broken}', '${ws.own}', 1, 'Defekt', '${type}', 'heil', '${ids.owner}');
INSERT INTO app.page_state (page_id, workspace_id, revision, format, state)
  VALUES ('${broken}', '${ws.own}', 0, 1, '\\xffff');
UPDATE app.page_head SET state_revision = 0 WHERE page_id = '${broken}';
COMMIT;`);

  const inProject = (id: string) => `projects/${id}`;
  const inSpace = `teamspaces/${teamspace}`;
  const open = inProject(project.open);
  file.plan = await addFile(open, "editor", "Plan \u{1f4c4}.txt", "eins");
  file.space = await addFile(inSpace, "editor", "Bild.txt", "Teamspace");
  file.archived = await addFile(
    inProject(project.archived),
    "owner",
    "Alt.txt",
    "archiviert",
  );
  file.hidden = await addFile(
    inProject(project.hidden),
    "owner",
    "Verborgen.txt",
    "Verborgener Inhalt",
  );
  file.blocked = await addFile(open, "editor", "Gesperrt.txt", EICAR);
  await filesScanned(ws.own);
  await addVersion(file.plan, "editor", "zwei Zeilen\n");
  await filesScanned(ws.own);
  const addFolder = async (place: string, who: Name, body: object) =>
    (
      await send(
        "POST",
        `/api/v1/${place}/file-folders`,
        who,
        JSON.stringify(body),
        { "Content-Type": "application/json" },
      )
    ).id;
  folder.outer = await addFolder(open, "editor", { name: "Verträge" });
  folder.inner = await addFolder(open, "editor", {
    name: "2027",
    parentId: folder.outer,
  });
  folder.hidden = await addFolder(inProject(project.hidden), "owner", {
    name: "Verborgener Ordner",
  });
  admin(`UPDATE app.file SET folder_id = '${folder.inner}' WHERE id = '${file.plan}';
UPDATE app.file SET folder_id = '${folder.hidden}' WHERE id = '${file.hidden}';`);
  const trashed = await addFile(open, "editor", "Gelöscht.txt", "weg");
  await filesScanned(ws.own);
  await send(
    "POST",
    "/api/v1/files/delete",
    "editor",
    JSON.stringify({ files: [trashed] }),
    { "Content-Type": "application/json" },
  );

  const addBoard = async (place: string, who: Name, name: string) =>
    (
      await send(
        "POST",
        `/api/v1/${place}/boards`,
        who,
        JSON.stringify({ name }),
        { "Content-Type": "application/json" },
      )
    ).id;
  board.open = await addBoard(open, "editor", "Skizze");
  board.broken = await addBoard(open, "editor", "Defektes Brett");
  board.trashed = await addBoard(open, "editor", "Gelöschtes Brett");
  board.space = await addBoard(inSpace, "editor", "Leeres Brett");
  board.images = await addBoard(inSpace, "editor", "Bildtafel");
  board.archived = await addBoard(
    inProject(project.archived),
    "owner",
    "Altes Brett",
  );
  board.hidden = await addBoard(
    inProject(project.hidden),
    "owner",
    "Verborgenes Brett",
  );
  for (const id of [board.open, board.broken]) {
    await send(
      "POST",
      `/api/v1/boards/${id}/elements`,
      "editor",
      JSON.stringify({
        add: [
          { type: "image", file: file.plan },
          { type: "text", text: "Entwurf" },
        ],
      }),
      { "Content-Type": "application/json" },
    );
  }
  const saveVersion = (name: string) =>
    send(
      "POST",
      `/api/v1/boards/${board.images}/versions`,
      "editor",
      JSON.stringify({ name }),
      { "Content-Type": "application/json" },
    );
  await saveVersion("Leer");
  // Moved away after the version is made, so that only the owner still sees it.
  file.moved = await addFile(inSpace, "owner", "Verborgenes Bild.txt", "fort");
  await filesScanned(ws.own);
  await send(
    "POST",
    `/api/v1/boards/${board.images}/elements`,
    "owner",
    JSON.stringify({
      add: [
        { type: "image", file: file.space },
        { type: "image", file: file.moved },
      ],
    }),
    { "Content-Type": "application/json" },
  );
  await saveVersion("Mit Bildern");
  await send(
    "POST",
    "/api/v1/files/move",
    "owner",
    JSON.stringify({ files: [file.moved], projectId: project.hidden }),
    { "Content-Type": "application/json" },
  );

  page.hidden = await addPage(
    inProject(project.hidden),
    "owner",
    "Verborgene Seite",
    "Verborgener Text",
  );
  page.archived = await addPage(
    inProject(project.archived),
    "owner",
    "Archiviert",
    "alt",
  );
  page.space = await addPage(inSpace, "editor", "Handbuch", "Im Teamspace");
  page.root = await addPage(open, "editor", "Wurzel", "# Titel\n\nerster");
  page.child = await addPage(open, "editor", "Kind", "", page.root);
  page.second = await addPage(open, "editor", "Zweites", "x", page.root);
  page.trashed = await addPage(open, "editor", "Gelöschte Seite", "Gelöscht");
  // Written by the owner, who sees all that it names.
  await send(
    "PUT",
    `/api/v1/pages/${page.root}/content`,
    "owner",
    [
      "# Titel",
      `Siehe :ref[x]{page="${page.child}"}, :ref[x]{page="${page.hidden}"} und :ref[x]{project="${project.hidden}"}`,
      `Bald fort: :ref[x]{page="${page.trashed}"}`,
      `::file[x]{file="${file.plan}"}`,
      `::file[x]{file="${file.hidden}"}`,
    ].join("\n\n"),
    { "Content-Type": "text/markdown", "If-Match": '"1"' },
  );
  const jobs = `type = 'page_content' AND status <> 'done'
     AND key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}')`;
  const waiting = await waitFor(
    async () => {
      sql(
        `UPDATE app.job SET run_at = now() WHERE ${jobs} AND status = 'queued'`,
      );
      return sql(`SELECT count(*) FROM app.job WHERE ${jobs}`);
    },
    (count) => count === "0",
    60_000,
    500,
  );
  expect(waiting).toBe("0");

  admin(`INSERT INTO app.object_link (workspace_id, source_page_id, target_page_id) VALUES
  ('${ws.own}', '${page.root}', '${page.space}'), ('${ws.own}', '${page.hidden}', '${page.root}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, name, revision, format, blocks)
  VALUES ('${page.root}', '${ws.own}', 99, 'Später', '${type}', 'requested', 'Zukunft', 2, ${FUTURE.formatVersion}, '${JSON.stringify(FUTURE)}');
INSERT INTO app.object_link (workspace_id, source_board_id, target_page_id) VALUES
  ('${ws.own}', '${board.open}', '${page.space}'), ('${ws.own}', '${board.open}', '${page.hidden}');
UPDATE app.board_state SET state = '\\xffff' WHERE board_id = '${board.broken}';
UPDATE app.board SET deleted_at = now() WHERE id = '${board.trashed}';
UPDATE app.page SET deleted_at = now() WHERE id = '${page.trashed}';
UPDATE app.project SET archived_at = now() WHERE id = '${project.archived}';
-- What is derived from the content must not count: here it is out of date.
UPDATE app.page_content SET revision = 1, content = '{"formatVersion": 1, "type": "doc", "content": []}'
 WHERE page_id = '${page.root}';`);

  for (let i = 0; i < 3; i++) {
    const content = new Uint8Array(randomBytes(LARGE_BYTES));
    const id = await addFile(
      inProject(project.large),
      "owner",
      `Groß ${i}.bin`,
      content,
    );
    large.push({ id, sha256: sha256(content) });
  }
  large.sort((a, b) => (a.id < b.id ? -1 : 1));
  await filesScanned(ws.large);
}, 300_000);

afterAll(() => {
  admin(`DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}', '${ws.large}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);
});

type Exported = z.infer<typeof workspaceExportSchema>;
const path = (workspace: string) => `/api/v1/workspaces/${workspace}/export`;
const archivePath = (workspace: string) => `${path(workspace)}/archive`;
function parse(text: string): Exported {
  const raw = JSON.parse(text);
  // The names of what the schema does not know are missing after parsing.
  expect(workspaceExportSchema.parse(raw)).toEqual(raw);
  return raw;
}
async function exported(who: Name) {
  const response = await get(path(ws.own), who);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const document = parse(text);
  const pageOf = (id: string) => document.pages.find((it) => it.id === id)!;
  const fileOf = (id: string) => document.files.find((it) => it.id === id)!;
  return { text, document, pageOf, fileOf };
}
/** The content of every entry by its name, in the order of the directory. */
async function unpacked(archive: Buffer): Promise<Map<string, Buffer>> {
  const zip = await new Promise<ZipFile>((resolve, reject) =>
    fromBuffer(archive, { lazyEntries: true }, (error, found) =>
      error ? reject(error) : resolve(found),
    ),
  );
  const found = new Map<string, Buffer>();
  return new Promise((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", () => resolve(found));
    zip.on("entry", (entry: Entry) =>
      zip.openReadStream(entry, (error, stream) => {
        if (error) return reject(error);
        buffer(stream).then((content) => {
          expect(found.has(entry.fileName)).toBe(false);
          found.set(entry.fileName, content);
          zip.readEntry();
        }, reject);
      }),
    );
    zip.readEntry();
  });
}
/** The document of an archive, and which file each of the other entries is. */
function readArchive(entries: Map<string, Buffer>) {
  const document = parse(entries.get("export.json")!.toString());
  const missing = JSON.parse(entries.get("missing.json")!.toString());
  const contents = new Map<string, Buffer>();
  const boards = new Map<string, unknown>();
  let bases = 0;
  for (const [name, content] of entries) {
    const [folder, id, ...rest] = name.split("/");
    if (folder === "bases") bases += 1;
    if (!rest.length) continue;
    expect(rest).toHaveLength(1);
    if (folder === "files") contents.set(id!, content);
    if (folder === "boards") boards.set(id!, JSON.parse(content.toString()));
  }
  expect(contents.size + boards.size + bases).toBe(entries.size - 2);
  return { document, missing, contents, boards };
}
/** What an account with a role in the open places does not see, whoever sees it. */
const hiddenIds = () => [
  project.hidden,
  page.hidden,
  file.hidden,
  file.moved,
  board.hidden,
  folder.hidden,
  base,
];
/** The blocks of the API without the ids of what the account does not see. */
function masked(content: object, who: Name) {
  let text = JSON.stringify(content);
  for (const id of [
    page.trashed,
    ids.outsider,
    ...(who === "owner" ? [] : hiddenIds()),
  ]) {
    text = text.replaceAll(id, "hidden");
  }
  return JSON.parse(text);
}
function hidesHidden(text: string) {
  expect(text).not.toMatch(/Verborgen|Gelöscht/);
  expect(text).not.toContain(page.trashed);
  expect(text).not.toContain("@qatlas-one.test");
  for (const { id, token, hash } of Object.values(tokens)) {
    for (const secret of [id, token, hash]) expect(text).not.toContain(secret);
  }
  for (const id of [...hiddenIds(), ids.outsider]) {
    expect(text).not.toContain(id);
  }
}
const day = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
const time = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
const noHistory = {
  createdAt: null,
  updatedAt: null,
  createdBy: null,
  createdByAgent: null,
  updatedBy: null,
  updatedByAgent: null,
  versions: null,
};

describe("the pages and files", () => {
  it("are all of them for the owner, but not the trash", async () => {
    const { document, text } = await exported("owner");
    expect(text).not.toMatch(/Gelöscht/);
    // Not even where a page still names it.
    expect(text).not.toContain(page.trashed);
    expect(text).not.toContain(ids.outsider);
    const all = (table: string, where: string) =>
      sql(
        `SELECT string_agg(id::text, ',' ORDER BY id) FROM app.${table} WHERE workspace_id = '${ws.own}' AND ${where}`,
      );
    expect(document.pages.map(({ id }) => id).join(",")).toBe(
      all("page", "deleted_at IS NULL"),
    );
    // Whoever uploaded the blocked one is the only one who knows of it.
    expect(document.files.map(({ id }) => id).join(",")).toBe(
      all("file", "only_for IS NULL AND deleted_at IS NULL"),
    );
    expect(document.files).toHaveLength(5);
    const versions = (list: { versions: unknown[] | null }[]) =>
      list.reduce((sum, { versions }) => sum + versions!.length, 0);
    expect(versions(document.pages)).toBe(
      Number(
        sql(`SELECT count(*) FROM app.page_version v JOIN app.page p ON p.id = v.page_id
          WHERE v.workspace_id = '${ws.own}' AND p.deleted_at IS NULL
            AND (v.content IS NOT NULL OR v.blocks IS NOT NULL)`),
      ),
    );
    expect(versions(document.files)).toBe(
      Number(
        sql(
          `SELECT count(*) FROM app.file_version v JOIN app.file f ON f.id = v.file_id
            WHERE v.workspace_id = '${ws.own}' AND v.scan_state <> 'blocked' AND f.deleted_at IS NULL`,
        ),
      ),
    );
  });

  it("are what the API shows the same account", async () => {
    for (const who of ["owner", "editor", "reader"] as const) {
      const { document } = await exported(who);
      const answer = async (url: string) => {
        const response = await get(`/api/v1/${url}`, who);
        expect(response.status, url).toBe(200);
        return response.json();
      };
      for (const page of document.pages) {
        const { content, contentUnreadable, versions, ...found } = page;
        const { id, projectId, teamspaceId, parentId, title } = found;
        expect(await answer(`pages/${id}`)).toMatchObject({
          ...{ projectId, teamspaceId, parentId, title, type: found.type },
          labels: found.labels,
          createdOn: found.createdOn,
          createdAt: found.createdAt,
          createdBy: found.createdBy?.id ?? null,
        });
        expect(contentUnreadable).toBe(id === broken);
        if (id === broken) expect(content).toBeNull();
        else {
          expect(content).toEqual(
            masked(await answer(`pages/${id}/content?format=json`), who),
          );
        }
        const links = await answer(`pages/${id}/links?limit=100`);
        expect(found.hiddenLinks).toBe(links.hidden);
        expect(found.links).toEqual(
          // The names of the targets stay out, a short id too.
          links.data.map(
            ({
              title: _title,
              shortId: _shortId,
              ...link
            }: {
              title: string;
              shortId: string | null;
            }) => {
              expect(_title).toBeTypeOf("string");
              expect(_shortId).toBeDefined();
              return link;
            },
          ),
        );
        const listed = await get(
          `/api/v1/pages/${id}/versions?limit=100&fields=number,title,labels,type,customFields,reason,name,format,revision,actors,createdAt`,
          who,
        );
        if (versions === null) {
          expect(listed.status).toBe(403);
          continue;
        }
        expect(
          versions.map(({ content, contentUnreadable, ...version }) => {
            expect([content!.type, contentUnreadable]).toEqual(["doc", false]);
            return version;
          }),
        ).toEqual((await listed.json()).data);
        for (const version of versions) {
          expect(version.content).toEqual(
            masked(
              await answer(
                `pages/${id}/versions/${version.number}/content?format=json`,
              ),
              who,
            ),
          );
        }
      }
      for (const found of document.files) {
        const {
          versions: _versions,
          createdByAgent,
          updatedByAgent,
          createdBy,
          updatedBy,
          ...same
        } = found;
        const { createdByToken, updatedByToken, personalId, ...expected } =
          await answer(`files/${found.id}`);
        expect(_versions === null).toBe(who === "reader");
        expect(personalId).toBeNull();
        expect({
          ...same,
          createdBy: createdBy?.id ?? null,
          updatedBy: updatedBy?.id ?? null,
        }).toEqual(expected);
        if (createdBy) {
          expect([createdByAgent, updatedByAgent]).toEqual([
            createdByToken !== null,
            updatedByToken !== null,
          ]);
        }
      }
    }
  });

  it("have their tree, their versions and who worked on them", async () => {
    const { document, pageOf, fileOf } = await exported("owner");
    const root = pageOf(page.root);
    expect(root).toMatchObject({
      projectId: project.open,
      teamspaceId: null,
      parentId: null,
      title: "Wurzel",
      labels: [label],
      type,
      hiddenLinks: 0,
      createdOn: day,
      updatedOn: day,
      createdAt: time,
      updatedAt: time,
      createdBy: person("editor"),
      createdByAgent: true,
      // The last one is a change of the content.
      updatedBy: person("owner"),
      updatedByAgent: true,
    });
    const children = document.pages.filter(
      ({ parentId }) => parentId === page.root,
    );
    children.sort((a, b) => Number(a.position) - Number(b.position));
    expect(children.map(({ id }) => id)).toEqual([page.child, page.second]);
    expect(pageOf(page.space)).toMatchObject({
      projectId: null,
      teamspaceId: teamspace,
    });
    expect(pageOf(page.archived)).toMatchObject({
      projectId: project.archived,
    });

    // A type of block that this version does not know, and a base as nothing but a reference.
    expect(root.versions!.at(-1)).toMatchObject({
      number: 99,
      name: "Zukunft",
      format: FUTURE.formatVersion,
      content: masked(FUTURE, "owner"),
    });
    expect(JSON.stringify(root.versions!.at(-1))).toContain(base);
    expect(root.versions!.map(({ reason }) => reason)).toEqual([
      "agent",
      "agent",
      "requested",
    ]);
    const old = pageOf(legacy);
    expect(JSON.stringify(old.content)).toContain("zweiter Text");
    expect(old.versions).toMatchObject([
      { number: 1, title: "Alt", reason: "change", format: null },
      { number: 2, title: "Neu", reason: "change", format: null },
    ]);
    expect(JSON.stringify(old.versions![0]!.content)).toContain("erster Text");

    expect(fileOf(file.plan)).toMatchObject({
      projectId: project.open,
      teamspaceId: null,
      folderId: folder.inner,
      name: "Plan \u{1f4c4}.txt",
      contentType: "application/octet-stream",
      size: 12,
      sha256: sha256(Buffer.from("zwei Zeilen\n")),
      version: 2,
      scanStatus: "clean",
      createdBy: person("editor"),
      createdByAgent: true,
      versions: [
        { number: 1, size: 4, sha256: sha256(Buffer.from("eins")) },
        { number: 2, createdBy: person("editor"), createdAt: time },
      ],
    });
    const inOpen = {
      ...{ projectId: project.open, teamspaceId: null, baseId: null },
    };
    expect(document.fileFolders).toHaveLength(3);
    expect(document.fileFolders).toEqual(
      expect.arrayContaining([
        { ...inOpen, id: folder.outer, parentId: null, name: "Verträge" },
        { ...inOpen, id: folder.inner, parentId: folder.outer, name: "2027" },
      ]),
    );
    expect(fileOf(file.space)).toMatchObject({
      projectId: null,
      teamspaceId: teamspace,
      folderId: null,
    });
    expect(fileOf(file.archived)).toMatchObject({
      projectId: project.archived,
    });
  });

  it("tell of hidden ones no more than the API", async () => {
    const editor = await exported("editor");
    hidesHidden(editor.text);
    // In the text as well: a page, a project and a file, and the page in the trash like them.
    expect(
      JSON.stringify(editor.pageOf(page.root).content).match(/"hidden"/g),
    ).toHaveLength(4);
    // Linked by hand, and named twice in the text.
    expect(editor.pageOf(page.root)).toMatchObject({ hiddenLinks: 3 });
    expect(editor.pageOf(page.root).links).toHaveLength(2);
    expect(editor.fileOf(file.blocked)).toMatchObject({
      name: "Gesperrt.txt",
      scanStatus: "blocked",
      finding: { version: 1, name: "Gesperrt.txt" },
      versions: [],
    });

    const reader = await exported("reader");
    hidesHidden(reader.text);
    expect(reader.text).not.toContain("Gesperrt");
    expect(reader.text).not.toContain("erster Text");
    expect(reader.document.pages.map(({ id }) => id)).toEqual(
      [
        ...[page.root, page.child, page.second, page.space, legacy],
        broken,
      ].sort(),
    );
    expect(reader.document.fileFolders.map(({ id }) => id)).toEqual(
      [folder.outer, folder.inner].sort(),
    );
    expect(reader.document.files.map(({ id }) => id)).toEqual(
      [file.plan, file.space].sort(),
    );
    for (const found of [...reader.document.pages, ...reader.document.files]) {
      expect(found).toMatchObject({ ...noHistory, updatedOn: day });
    }
    expect(reader.pageOf(page.root)).toMatchObject({
      hiddenLinks: 3,
      createdOn: day,
    });
  });

  it("are none for an admin without a role in any place", async () => {
    const { text, document } = await exported("admin");
    expect(document).toMatchObject({
      pages: [],
      boards: [],
      files: [],
      tasks: [],
    });
    hidesHidden(text);
    const response = await get(archivePath(ws.own), "admin");
    expect(response.status).toBe(200);
    const entries = await unpacked(Buffer.from(await response.arrayBuffer()));
    expect([...entries.keys()]).toEqual(["export.json", "missing.json"]);
  });
});

describe("the boards", () => {
  /** The content of the API as an export shows it, without the file that only the owner sees. */
  const shownTo = (
    who: Name,
    content: { elements: { fileId?: string; customData?: object }[] },
  ) => ({
    ...content,
    elements: content.elements.map((element) =>
      who !== "owner" && element.fileId === file.moved
        ? { ...element, fileId: "hidden", customData: {} }
        : element,
    ),
  });

  it("are what the API shows the same account, without the trash", async () => {
    const seen = {
      owner: [
        board.open,
        board.space,
        board.images,
        board.broken,
        board.archived,
        board.hidden,
      ],
      editor: [board.open, board.space, board.images, board.broken],
      reader: [board.open, board.space, board.images, board.broken],
    };
    for (const who of ["owner", "editor", "reader"] as const) {
      const { document, text } = await exported(who);
      expect(document.boards.map(({ id }) => id)).toEqual(seen[who].sort());
      expect(text).not.toContain(board.trashed);
      for (const found of document.boards) {
        const { id, projectId, teamspaceId, name, createdOn } = found;
        const shown = await get(`/api/v1/boards/${id}`, who);
        const metadata = await shown.json();
        expect(metadata).toMatchObject({
          ...{ projectId, teamspaceId, name, createdOn },
          updatedOn: found.updatedOn,
          createdAt: found.createdAt,
          updatedAt: found.updatedAt,
          createdBy: found.createdBy?.id ?? null,
          updatedBy: found.updatedBy?.id ?? null,
        });
        expect(found.symbol).toBeNull();
        const content = await get(`/api/v1/boards/${id}/content`, who);
        if (id === board.broken) {
          expect(content.status).toBe(500);
          expect(found).toMatchObject({
            name: "Defektes Brett",
            content: null,
            contentUnreadable: true,
          });
        } else {
          expect(found.contentUnreadable).toBe(false);
          expect(found.content).toEqual(shownTo(who, await content.json()));
        }
        const versions = await get(
          `/api/v1/boards/${id}/versions?limit=100&fields=number,boardName,reason,name,revision,actors,createdAt`,
          who,
        );
        if (who === "reader") {
          expect(versions.status).toBe(403);
          expect(found.versions).toBeNull();
          continue;
        }
        const { data } = await versions.json();
        const saved = found.versions!;
        expect(
          saved.map((version) => ({
            ...version,
            content: undefined,
            contentUnreadable: undefined,
          })),
        ).toEqual(data);
        for (const { number, content, contentUnreadable } of saved) {
          expect(contentUnreadable).toBe(false);
          const then = await get(
            `/api/v1/boards/${id}/versions/${number}/content`,
            who,
          );
          expect(content).toEqual(shownTo(who, await then.json()));
        }
      }
    }
  });

  it("name their files and links, and count what is hidden", async () => {
    const { document } = await exported("reader");
    const found = document.boards.find(({ id }) => id === board.open)!;
    expect(found).toMatchObject({
      createdAt: null,
      createdBy: null,
      updatedByAgent: null,
      hiddenLinks: 1,
      links: [
        {
          direction: "outgoing",
          origin: "manual",
          kind: "page",
          id: page.space,
        },
      ],
      content: { type: "excalidraw", files: {} },
    });
    expect(found.content!.elements).toMatchObject([
      { type: "image", customData: { file: file.plan } },
      { type: "text", text: "Entwurf" },
    ]);
    expect(document.files.map(({ id }) => id)).toContain(file.plan);
    const empty = document.boards.find(({ id }) => id === board.space)!;
    expect(empty.content!.elements).toEqual([]);
    const images = document.boards.find(({ id }) => id === board.images)!;
    expect(images.content!.elements).toMatchObject([
      { fileId: file.space },
      { fileId: "hidden" },
    ]);
  });

  it("have the versions that somebody saved, with their contents", async () => {
    const { document } = await exported("editor");
    const { versions } = document.boards.find(({ id }) => id === board.images)!;
    const named = versions!.filter(({ reason }) => reason === "requested");
    expect(named).toMatchObject([
      { name: "Leer", content: { elements: [] } },
      {
        name: "Mit Bildern",
        content: { elements: [{ fileId: file.space }, { fileId: "hidden" }] },
      },
    ]);
  });
});

describe("the archive", () => {
  it("holds the document and every content that may be downloaded", async () => {
    const response = await get(archivePath(ws.own), "editor");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toContain(
      `Export%20Wissen%20${run}-Export.zip`,
    );
    const archive = Buffer.from(await response.arrayBuffer());
    expect(archive.includes(EICAR)).toBe(false);
    const entries = await unpacked(archive);
    const { document, missing, contents, boards } = readArchive(entries);
    const json = (await exported("editor")).document;
    expect({ ...document, asOf: json.asOf }).toEqual(json);

    expect(missing).toEqual({
      files: [{ id: file.blocked, version: 1, reason: "blocked" }],
      boards: [{ id: board.broken, reason: "unreadable" }],
    });
    expect([...boards]).toEqual(
      document.boards
        .filter(({ id }) => id !== board.broken)
        .map(({ id, content }) => [id, content]),
    );
    expect([...entries.keys()]).toContain(
      `boards/${board.open}/Skizze.excalidraw`,
    );
    expect([...contents.keys()]).toEqual(
      document.files.map(({ id }) => id).filter((id) => id !== file.blocked),
    );
    for (const [id, content] of contents) {
      const found = document.files.find((it) => it.id === id)!;
      expect(content.length).toBe(found.size);
      expect(sha256(content)).toBe(found.sha256);
    }
    expect([...entries.keys()]).toContain(
      `files/${file.plan}/Plan \u{1f4c4}.txt`,
    );
  });

  it("does not exist for others, and holds nothing for a HEAD", async () => {
    const refused = await get(archivePath(ws.own), "outsider");
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual(
      await (await get(path(ws.own), "outsider")).json(),
    );
    expect((await get(archivePath(randomUUID()), "owner")).status).toBe(404);
    for (let i = 0; i < 2; i++) {
      const head = await get(archivePath(ws.own), "reader", "HEAD");
      expect(head.status).toBe(200);
    }
  });

  /** A download that has begun and waits: the rest is only read when asked for. */
  async function begin(who: Name) {
    const response = await new Promise<http.IncomingMessage>(
      (resolve, reject) => {
        http
          .get(new URL(archivePath(ws.large), baseUrl), {
            headers: { Authorization: `Bearer ${tokens[who].token}` },
          })
          .on("response", resolve)
          .on("error", reject);
      },
    );
    // Without a listener the error of a broken download would end the process.
    response.on("error", () => {});
    expect(response.statusCode).toBe(200);
    return {
      leave: () => response.destroy(),
      /** Whether all of it arrived, and what did. */
      rest: () =>
        new Promise<{ complete: boolean; archive: Buffer }>((resolve) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("close", () =>
            resolve({
              complete: response.complete,
              archive: Buffer.concat(chunks),
            }),
          );
        }),
    };
  }

  /** No export holds a snapshot any more: those that run have come to their files. */
  const noSnapshot = async () =>
    expect(
      await waitFor(
        async () =>
          sql(
            "SELECT count(*) FROM pg_stat_activity WHERE usename = 'buketz_app' AND state = 'idle in transaction'",
          ),
        (count) => count === "0",
        20_000,
        200,
      ),
    ).toBe("0");

  it("leaves the places for exports to others while it reads files, up to a few archives", async () => {
    const downloads = [];
    for (const who of ["owner", "pauser", "loser"] as const) {
      downloads.push(await begin(who));
    }
    await noSnapshot();
    expect((await exported("editor")).document.pages).not.toEqual([]);
    const refused = await get(archivePath(ws.own), "editor");
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("30");
    // Each account still has only one.
    expect((await get(path(ws.own), "owner")).status).toBe(429);

    for (const { leave } of downloads) leave();
    for (const who of ["owner", "pauser", "loser"] as const) {
      const status = await waitFor(
        async () => (await get(archivePath(ws.large), who, "HEAD")).status,
        (found) => found === 200,
        20_000,
        1_000,
      );
      expect(status, who).toBe(200);
    }
  });

  it("keeps its place but no snapshot while the files are read, and names what was replaced meanwhile", async () => {
    const download = await begin("pauser");
    await noSnapshot();
    const refused = await get(path(ws.large), "pauser");
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.limit.name).toBe("concurrent_exports");

    const replaced = large.at(-1)!;
    await addVersion(replaced.id, "owner", "neu");
    await filesScanned(ws.large);

    const { complete, archive } = await download.rest();
    expect(complete).toBe(true);
    const { document, missing, contents } = readArchive(
      await unpacked(archive),
    );
    // The document stays the state of its beginning, and no other content stands for it.
    expect(document.files.map(({ id, sha256 }) => ({ id, sha256 }))).toEqual(
      large,
    );
    expect(missing.files).toEqual([
      { id: replaced.id, version: 1, reason: "replaced" },
    ]);
    expect(
      [...contents].map(([id, content]) => ({ id, sha256: sha256(content) })),
    ).toEqual(large.slice(0, -1));
    // The place is free again.
    expect((await get(path(ws.large), "pauser", "HEAD")).status).toBe(200);
  });

  it("breaks off in the middle of a file when the account loses the place", async () => {
    const download = await begin("loser");
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${project.large}' AND user_id = '${ids.loser}';`,
    );
    // The rights are looked up once a second. Until then the rest could already be here.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const { complete, archive } = await download.rest();
    expect(complete).toBe(false);
    expect(archive.length).toBeLessThan(2 * LARGE_BYTES);
    await expect(unpacked(archive)).rejects.toThrow();
  });
});
