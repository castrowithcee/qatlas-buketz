import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  rewriteTargets,
  type PageArchiveManifest,
} from "@/lib/export/page-format";
import { sortedJson } from "@/lib/pages/format/canonical";
import { examplePage } from "@/lib/pages/format/example-page";
import { createApiTokenValue } from "@/lib/tokens/token";
import { zip } from "@/reader/test-files";
import { baseUrl, filesScanned, psql, psqlSession, waitFor } from "./stack";
import { unpacked } from "./unpacked";

// Importing archives of pages with the reader and the worker of the stack. The export is tested in
// seiten-archiv.test.ts, what an import does with any source in uebernahme-seiten*.test.ts.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages every place of the workspace
  "editor", // edits them
  "colleague", // likewise
  "reader", // reads them
  "member", // of the workspace, without a place
  "outsider", // edits a project of another workspace
  "stranger", // member of nothing
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const teamspace = randomUUID();
const project = {
  labels: randomUUID(),
  copy: randomUUID(),
  parts: randomUUID(),
  main: randomUUID(),
  empty: randomUUID(),
};
const foreignProject = randomUUID();
const label = {
  plan: randomUUID(),
  team: randomUUID(),
  note: randomUUID(),
  foreign: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
function admin(text: string) {
  const out = psqlSession("postgres", text);
  expect(out).not.toContain("ERROR");
}

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const send = (
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  who: Name = "editor",
  body?: object | Buffer | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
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
const against = (version: number) => ({ "If-Match": `"${version}"` });

type Import = {
  id: string;
  version: number;
  status: string;
  errorCode: string | null;
  format: string;
  source: string;
  pageCount: number | null;
  fileCount: number | null;
  summary: Record<string, unknown> | null;
  execution: Record<string, number> | null;
  reconciliation: Record<string, Record<string, number>> | null;
};
type Item = {
  kind: string;
  path: string;
  title: string;
  outcome: string;
  objectId: string | null;
  changedInBuketz: boolean | null;
  changes: { field: string }[];
  openLinks: { text: string; kind: string; reason: string }[];
  error: { code: string } | null;
  result: string | null;
  problems: { code: string }[];
};
type Listed<T> = { data: T[] };

const path = (id: string) => `/page-imports/${id}`;
async function step(
  { id, version }: { id: string; version: number },
  name: "reading" | "preview" | "execution",
  who?: Name,
  body?: object,
): Promise<Import> {
  await ok(
    await send("POST", `${path(id)}/${name}`, who, body, against(version)),
  );
  await waitFor(
    async () => sql(`SELECT status FROM app.page_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing", "executing"].includes(status),
    90_000,
    200,
  );
  return ok(await send("GET", path(id), who));
}
async function read(archive: Buffer, place: string, who?: Name) {
  const own = await ok<Import>(
    // The archive brings its own source.
    await send("POST", `/${place}/page-imports`, who, { source: "Egal" }),
    201,
  );
  await ok(await send("POST", `${path(own.id)}/archive`, who, archive), 201);
  return step(own, "reading", who);
}
async function prepare(
  archive: Buffer,
  place: string,
  who?: Name,
  parentId?: string,
) {
  let own = await read(archive, place, who);
  expect(own).toMatchObject({
    status: "read",
    errorCode: null,
    format: "buketz-page",
    source: "buketz-page",
  });
  if (parentId) {
    own = await ok(
      await send("PATCH", `${path(own.id)}/mapping`, who, {
        version: own.version,
        parentId,
      }),
    );
  }
  const previewed = await step(own, "preview", who);
  expect(previewed).toMatchObject({ status: "previewed", errorCode: null });
  return previewed;
}
async function execute(of: Import, who?: Name, overwrite?: "different") {
  const done = await step(of, "execution", who, overwrite && { overwrite });
  expect(done).toMatchObject({ status: "executed", errorCode: null });
  return done;
}
const itemsOf = async (
  { id }: Import,
  list: "preview" | "execution",
  who?: Name,
) => {
  const fields =
    list === "preview"
      ? "outcome,changedInBuketz,changes,openLinks,error"
      : "result,problems,openLinks,error";
  const { data } = await ok<Listed<Item>>(
    await send(
      "GET",
      `${path(id)}/${list}?limit=100&fields=kind,path,title,objectId,${fields}`,
      who,
    ),
  );
  return new Map(data.map((item) => [item.title, item]));
};
const contentOf = async (id: string, who?: Name) => {
  const response = await send("GET", `/pages/${id}/content`, who);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return text;
};
async function write(id: string, content: string, who: Name) {
  const { revision } = await ok<{ revision: number }>(
    await send("GET", `/pages/${id}`, who),
  );
  const response = await send("PUT", `/pages/${id}/content`, who, content, {
    "Content-Type": "text/markdown",
    ...against(revision),
  });
  expect(response.status, await response.text()).toBe(200);
}
const pagesIn = (place: string) =>
  Number(sql(`SELECT count(*) FROM app.page WHERE place_id = '${place}'`));

type PageInput = {
  title: string;
  /** Title of the page above. */
  parent?: string;
  content?: object[];
  origin?: string;
  type?: string;
  /** Without them it is an archive from before pages had labels. */
  labels?: string[];
  /** Without them likewise, for custom fields. */
  fields?: PageArchiveManifest["pages"][number]["fields"];
};
type FileInput = { name: string; content: Buffer | string; origin?: string };
type Entries = Record<string, string | Buffer>;
const sha256 = (content: Buffer | string) =>
  createHash("sha256").update(content).digest("hex");

/** An archive as the export makes one, before change has its way with it. */
function archiveOf(
  pages: PageInput[],
  files: FileInput[] = [],
  outside: PageArchiveManifest["outside"] = [],
  change: (manifest: PageArchiveManifest, entries: Entries) => void = () => {},
): Buffer {
  const entries: Entries = {};
  const manifest: PageArchiveManifest = {
    format: "buketz-page",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    source: { kind: "tree", title: pages[0]!.title },
    pages: pages.map((page, i) => {
      const { title, parent, content = [], origin, type } = page;
      const { labels, fields } = page;
      const id = `page-${i + 1}`;
      entries[`pages/${id}/content.json`] = JSON.stringify({
        formatVersion: 1,
        type: "doc",
        content,
      });
      entries[`pages/${id}/page.md`] = "x";
      entries[`pages/${id}/page.html`] = "x";
      return {
        id,
        origin: origin ?? randomUUID(),
        parent: parent
          ? `page-${pages.findIndex((it) => it.title === parent) + 1}`
          : null,
        title,
        type: type ?? "Plan",
        ...(labels && { labels }),
        ...(fields && { fields }),
        content: `pages/${id}/content.json`,
        markdown: `pages/${id}/page.md`,
        html: `pages/${id}/page.html`,
      };
    }),
    files: files.map(({ name, content, origin }, i) => {
      const id = `file-${i + 1}`;
      entries[`files/${id}/${name}`] = content;
      return {
        id,
        origin: origin ?? randomUUID(),
        name,
        // Not what the server finds in it.
        contentType: "text/html",
        size: Buffer.byteLength(content),
        sha256: sha256(content),
        path: `files/${id}/${name}`,
        missing: null,
      };
    }),
    outside,
    hiddenReferences: 0,
  };
  change(manifest, entries);
  return zip({ ...entries, "manifest.json": JSON.stringify(manifest) });
}
const blockId = (n: number) => `block${String(n).padStart(7, "0")}`;
const paragraph = (n: number, ...content: (string | object)[]) => ({
  type: "paragraph",
  attrs: { id: blockId(n) },
  content: content.map((it) =>
    typeof it === "string" ? { type: "text", text: it } : it,
  ),
});
const reference = (kind: string, target: string) => ({
  type: "reference",
  attrs: { kind, target },
});

async function exported(url: string, who: Name = "manager") {
  const response = await send("GET", url, who);
  const archive = Buffer.from(await response.arrayBuffer());
  expect(response.status, archive.toString()).toBe(200);
  const entries = await unpacked(archive);
  const manifest = JSON.parse(
    entries.get("manifest.json")!.toString(),
  ) as PageArchiveManifest;
  return { archive, entries, manifest };
}
/** All of an archive that does not name the time or the instance. */
const comparable = ({
  entries,
  manifest,
}: Awaited<ReturnType<typeof exported>>) => {
  const without = <T extends { origin: string }>(list: T[]) =>
    list.map((it) => ({ ...it, origin: "" }));
  return {
    entries: [...entries]
      .filter(([name]) => name !== "manifest.json")
      .map(([name, data]) => [name, data.toString("base64")]),
    manifest: {
      ...manifest,
      exportedAt: "",
      pages: without(manifest.pages),
      files: without(manifest.files),
    },
  };
};

beforeAll(() => {
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const roles = [
    ["manager", "project_manager"],
    ["editor", "project_editor"],
    ["colleague", "project_editor"],
    ["reader", "project_viewer"],
  ] as const;
  const member = (place: string, workspace: string, n: Name, key: string) =>
    `('${place}', '${workspace}', '${ids[n]}', ${role("project", key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-archivimport-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Archiv ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.own}', 'Archivimport 1 ${run}'), ('${ws.other}', 'Archivimport 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger")
    .map(
      (n) =>
        `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("workspace", "member")})`,
    )
    .join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.plan}', '${ws.own}', 'Plan', 102, 'gray'), ('${label.team}', '${ws.own}', 'Team', 103, 'gray'),
  ('${label.note}', '${ws.own}', 'Notiz', 104, 'gray'), ('${label.foreign}', '${ws.other}', 'Fremd', 1, 'gray');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${Object.entries(project)
    .map(([name, id]) => `('${id}', '${ws.own}', '${name}')`)
    .join(",")}, ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${Object.values(project)
    .flatMap((id) => roles.map(([n, key]) => member(id, ws.own, n, key)))
    .concat(member(foreignProject, ws.other, "outsider", "project_editor"))
    .join(",")};
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${roles
    .map(
      ([n, key]) =>
        `('${teamspace}', '${ws.own}', 'teamspace', '${ids[n]}', ${role("project", key)})`,
    )
    .join(",")};
COMMIT;`);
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
  admin(`DELETE FROM app.job WHERE type = 'page-imports.run' AND payload->'actor'->>'accountId' IN (${userList});
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
UPDATE app.file_removal SET due_at = now();`);
  // Leaves no content behind for the tests that count the storage.
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () => sql("SELECT count(*) FROM app.file_removal"),
    (count) => count === "0",
    30_000,
    500,
  );
});

describe("the way out and back in", () => {
  /** Every block. Pages and files are in the archive, all else is not. */
  function everything() {
    const outside: PageArchiveManifest["outside"] = [];
    const { page } = rewriteTargets(examplePage(), (kind, id) => {
      if (kind === "page") return "page-2";
      if (kind === "file") return id;
      outside.push({
        id: `outside-${outside.length + 1}`,
        kind,
        title: kind === "base" ? null : `Ziel ${kind}`,
      });
      return outside.at(-1)!.id;
    });
    return { content: page.content!, outside };
  }
  let first: Awaited<ReturnType<typeof exported>>;
  let roots: { source: string; copy: string };

  it("brings every block, and the next export is the same as the one before", async () => {
    const { content, outside } = everything();
    const start = archiveOf(
      [
        { title: "Alles", content },
        {
          title: "Unten",
          parent: "Alles",
          content: [paragraph(1, "Zurück zu ", reference("page", "page-1"))],
        },
        { title: "Allein", parent: "Alles", content: [paragraph(1, "Text")] },
      ],
      [
        { name: "Plan.txt", content: "eins" },
        { name: "Bild.png", content: PNG },
        { name: "Größe & mehr.txt", content: "drei" },
      ],
      outside,
    );
    const done = await execute(await prepare(start, `teamspaces/${teamspace}`));
    expect(done.execution).toMatchObject({ created: 6, problems: 0 });
    expect(done.reconciliation).toMatchObject({
      pages: { source: 3, buketz: 3, different: 0 },
      files: { source: 3, buketz: 3, different: 0 },
    });
    // Until then only who imported them knows of the files.
    await filesScanned(ws.own);
    const source = (await itemsOf(done, "execution")).get("Alles")!.objectId!;
    first = await exported(`/pages/${source}/export/archive?subpages=true`);

    // Block by block what came in, but for the places that point outside.
    const blocks = JSON.parse(
      first.entries.get("pages/page-1/content.json")!.toString(),
    ).content as object[];
    expect(blocks).toHaveLength(content.length);
    content.forEach((block, i) => {
      if (JSON.stringify(block).includes('"outside-')) return;
      expect(sortedJson(blocks[i])).toBe(sortedJson(block));
    });
    expect(first.manifest.outside).toEqual([]);
    expect(first.manifest.files.map((it) => it.contentType)).toEqual([
      "application/octet-stream",
      "image/png",
      "application/octet-stream",
    ]);

    const again = await execute(
      await prepare(first.archive, `projects/${project.copy}`),
    );
    await filesScanned(ws.own);
    const copy = (await itemsOf(again, "execution")).get("Alles")!.objectId!;
    expect(copy).not.toBe(source);
    const second = await exported(
      `/pages/${copy}/export/archive?subpages=true`,
    );
    expect(comparable(second)).toEqual(comparable(first));
    roots = { source, copy };
  });

  it("lets references within the archive lead to the new pages and files", async () => {
    const inPlace = (place: string, of: string) =>
      sql(
        `SELECT id FROM app.page WHERE place_id = '${place}' AND title = '${of}'`,
      );
    const copy = await contentOf(roots.copy);
    const below = inPlace(project.copy, "Unten");
    expect(copy).toContain(`page="${below}"`);
    expect(copy).not.toContain(inPlace(teamspace, "Unten"));
    expect(await contentOf(below)).toContain(`page="${roots.copy}"`);
    const files = sql(
      `SELECT string_agg(id::text, ',') FROM app.file WHERE project_id = '${project.copy}'`,
    ).split(",");
    expect(files).toHaveLength(3);
    for (const id of files) expect(copy).toContain(`file="${id}"`);
  });

  it("makes nothing twice, whether a page comes alone, with others or with its teamspace", async () => {
    const place = `projects/${project.parts}`;
    const tree = await execute(await prepare(first.archive, place));
    expect(tree.execution).toMatchObject({ created: 6 });
    const pages = (await itemsOf(tree, "execution")).values().toArray();
    await filesScanned(ws.own);

    const again = await prepare(first.archive, place);
    expect(again.summary).toMatchObject({
      pages: { new: 0, same: 3, different: 0 },
      files: { new: 0, same: 3, different: 0 },
    });
    expect((await execute(again)).execution).toMatchObject({ unchanged: 6 });

    const alone = pages.find(({ title }) => title === "Allein")!;
    const origin = first.manifest.pages.find((it) => it.title === "Allein")!;
    const page = await exported(`/pages/${origin.origin}/export/archive`);
    const one = await prepare(page.archive, place);
    // Its place in the tree is none of the business of an archive that starts with it.
    expect(await itemsOf(one, "preview")).toEqual(
      new Map([
        [
          "Allein",
          expect.objectContaining({
            outcome: "same",
            objectId: alone.objectId,
          }),
        ],
      ]),
    );
    const done = await execute(one);
    expect(done.reconciliation!.absent).toEqual({
      pages: 0,
      files: 0,
      trashed: 0,
    });

    const whole = await exported(`/teamspaces/${teamspace}/export/archive`);
    const all = await prepare(whole.archive, place);
    expect(all.summary).toMatchObject({
      pages: { new: 0, same: 3 },
      files: { new: 0, same: 3 },
    });
    expect(pagesIn(project.parts)).toBe(3);
  });
});

describe("when the pages of an archive are to be checked again", () => {
  const day = (n: number) =>
    sql(`SELECT (now() AT TIME ZONE 'Europe/Berlin')::date + ${n}`);
  const reviewOf = async (id: string) =>
    ok<object>(await send("GET", `/pages/${id}/review`));

  it("comes along for new pages, whose importer is responsible, and tells nothing that is due already", async () => {
    const reviews = [
      { days: 30, dueOn: day(-5) },
      { days: null, dueOn: day(40) },
      // A period that this version does not know.
      { days: 365, dueOn: day(50) },
      undefined,
    ];
    const titles = reviews.map((_, i) => `Prüfen ${i}`);
    const place = `projects/${project.labels}`;
    const archive = archiveOf(
      titles.map((title) => ({ title, labels: [] })),
      [],
      [],
      ({ pages }) =>
        reviews.forEach((review, i) => {
          if (review) pages[i]!.review = review;
        }),
    );
    const done = await execute(await prepare(archive, place));
    const items = await itemsOf(done, "execution");
    const created = titles.map((title) => items.get(title)!.objectId!);
    const responsible = { id: ids.editor, hasAccess: true };
    expect(await Promise.all(created.map(reviewOf))).toMatchObject([
      { days: 30, dueOn: day(-5), isDue: true, responsible },
      { days: null, dueOn: day(40), isDue: false, responsible },
      { days: null, dueOn: day(50), isDue: false, responsible },
      { version: 0, dueOn: null },
    ]);
    sql("SELECT app.tell_page_reviews(now() + interval '1 day')");
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE account_id = '${ids.editor}' AND event = 'page_review'`,
      ),
    ).toBe("0");

    // Out again without the person, and one that is there already keeps what it has.
    const out = await exported(`/pages/${created[0]}/export/archive`);
    expect(out.manifest.pages[0]!.review).toEqual(reviews[0]);
    const plain = await exported(`/pages/${created[3]}/export/archive`);
    expect(plain.manifest.pages[0]).not.toHaveProperty("review");
    await ok(
      await send("PATCH", `/pages/${created[0]}/review`, "editor", {
        ...{ version: 1, days: 90 },
      }),
    );
    await execute(
      await prepare(archive, place, "manager"),
      "manager",
      "different",
    );
    expect(await reviewOf(created[0]!)).toMatchObject({ version: 2, days: 90 });
  });
});

describe("the labels of an archive", () => {
  const place = `projects/${project.labels}`;
  const labelsOf = (title: string) =>
    sql(
      `SELECT string_agg(l.name, ',' ORDER BY l.position) FROM app.page p
         JOIN app.page_label x ON x.page_id = p.id JOIN app.label l ON l.id = x.label_id
        WHERE p.place_id = '${project.labels}' AND p.title = '${title}'`,
    );
  const labelCount = () =>
    sql(`SELECT count(*) FROM app.label WHERE workspace_id = '${ws.own}'`);
  const previewOf = async ({ id }: Import) =>
    (
      await ok<Listed<{ title: string }>>(
        await send(
          "GET",
          `${path(id)}/preview?fields=title,sourceLabels,labels,outcome`,
        ),
      )
    ).data;

  it("come all, without new ones, and go out and in again without a difference", async () => {
    const before = labelCount();
    const own = await prepare(
      archiveOf([{ title: "Viele", labels: ["Plan", "Team", "Fehlt"] }]),
      place,
    );
    expect(own.summary).toMatchObject({ unmappedTypes: 1 });
    expect(await previewOf(own)).toMatchObject([
      {
        sourceLabels: ["Plan", "Team", "Fehlt"],
        labels: [label.plan, label.team].sort(),
      },
    ]);
    const done = await execute(own);
    expect(done.reconciliation).toMatchObject({ pages: { different: 0 } });
    expect(labelsOf("Viele")).toBe("Plan,Team");
    expect(labelCount()).toBe(before);

    const id = (await itemsOf(done, "execution")).get("Viele")!.objectId!;
    const out = await exported(`/pages/${id}/export/archive`);
    expect(out.manifest.pages[0]).toMatchObject({
      type: "Plan",
      labels: ["Plan", "Team"],
    });
    expect(out.entries.get("pages/page-1/page.md")!.toString()).toContain(
      'labels: ["Plan", "Team"]',
    );
    const copy = `projects/${project.copy}`;
    await execute(await prepare(out.archive, copy));
    const again = await prepare(out.archive, copy);
    expect(again.summary).toMatchObject({ pages: { same: 1, different: 0 } });
  });

  it("makes the type of an older one the label of its name, but not Notiz", async () => {
    const origins = {
      plan: randomUUID(),
      note: randomUUID(),
      no: randomUUID(),
    };
    const older = archiveOf([
      { title: "Geplant", origin: origins.plan, type: "Plan" },
      { title: "Notiert", origin: origins.note, type: "Notiz" },
      { title: "Unbekannt", origin: origins.no, type: "Gibt es nicht" },
    ]);
    await execute(await prepare(older, place));
    expect(labelsOf("Geplant")).toBe("Plan");
    expect(labelsOf("Notiert")).toBe("");
    expect(labelsOf("Unbekannt")).toBe("");
    const again = await prepare(older, place);
    expect(again.summary).toMatchObject({ pages: { same: 3, different: 0 } });
  });

  it("can be mapped as types were, to labels of the workspace only", async () => {
    let own = await read(
      archiveOf([{ title: "Zugeordnet", type: "Idee" }]),
      place,
    );
    const change = (target: string) =>
      send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: own.version,
        types: [{ source: "Idee", target }],
      });
    expect((await change(label.foreign)).status).toBe(400);
    own = await ok(await change(label.team));
    own = await step(own, "preview");
    await execute(own);
    expect(labelsOf("Zugeordnet")).toBe("Team");
  });
});

describe("the values of custom fields in an archive", () => {
  type FieldInput = NonNullable<PageInput["fields"]>[number];
  const place = `projects/${project.labels}`;
  const fields = {
    date: randomUUID(),
    choice: randomUUID(),
    several: randomUUID(),
    person: randomUUID(),
    own: randomUUID(),
    elsewhere: randomUUID(),
    archived: randomUUID(),
  };
  const [high, low, gone] = [randomUUID(), randomUUID(), randomUUID()];
  const [near, far] = [randomUUID(), randomUUID()];
  const value = (
    name: string,
    type: string,
    value: FieldInput["value"],
  ): FieldInput => ({ name, type, value });
  const valuesOf = async (id: string) =>
    ok<{ version: number; customFields: Record<string, unknown> }>(
      await send("GET", `/pages/${id}`),
    );
  type Preview = {
    outcome: string;
    objectId: string | null;
    customFields: Record<string, unknown> | null;
    droppedFields: { name: string; reason: string; options: string[] }[];
    changes: { field: string; changedInBuketz: boolean }[];
  };
  const previewOf = async ({ id }: Import) =>
    (
      await ok<Listed<Preview>>(
        await send(
          "GET",
          `${path(id)}/preview?fields=outcome,objectId,customFields,droppedFields,changes`,
        ),
      )
    ).data[0]!;
  const counted = () =>
    sql(`SELECT (SELECT count(*) FROM app.field_definition WHERE workspace_id = '${ws.own}')
      || ' ' || (SELECT count(*) FROM app.field_option WHERE workspace_id = '${ws.own}')`);

  beforeAll(() => {
    const field = (
      id: string,
      name: string,
      type: string,
      of: string | null = null,
      archived = false,
    ) =>
      `('${id}', '${ws.own}', ${of ? `'${of}'` : "NULL"}, '${name}', '${type}', ${archived})`;
    const option = (id: string, of: string, name: string, active = true) =>
      `('${id}', '${ws.own}', '${of}', '${name}', 'gray', 1, ${active})`;
    admin(`INSERT INTO app.field_definition (id, workspace_id, project_id, name, type, archived) VALUES
  ${[
    field(fields.date, "Gültig ab", "date"),
    field(fields.choice, "Stufe", "single_select"),
    field(fields.several, "Orte", "multi_select"),
    field(fields.person, "Freigegeben von", "person"),
    field(fields.own, "Nur hier", "text", project.labels),
    field(fields.elsewhere, "Nur dort", "text", project.copy),
    field(fields.archived, "Alt", "text", null, true),
  ].join(",")};
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position, active) VALUES
  ${[
    option(high, fields.choice, "Hoch"),
    option(low, fields.choice, "Tief"),
    option(gone, fields.choice, "Weg", false),
    option(near, fields.several, "Nah"),
    option(far, fields.several, "Fern"),
  ].join(",")};`);
  });

  it("go to the fields and options of the same name, and nothing new comes for the others", async () => {
    const before = counted();
    const own = await prepare(
      archiveOf([
        {
          title: "Werte",
          labels: [],
          fields: [
            value("gültig ab", "date", "2026-03-17"),
            value("Stufe", "single_select", "Hoch"),
            value("Orte", "multi_select", ["Fern", "Nirgends", "Nah"]),
            value("Nur hier", "text", "da"),
            value("Nur dort", "text", "x"),
            value("Alt", "text", "x"),
            value("Stufe", "text", "Hoch"),
            value("Freigegeben von", "person", null),
            value("Von morgen", "later", 1),
          ],
        },
      ]),
      place,
    );
    expect(own.summary).toMatchObject({ unmappedFields: 1 });
    const customFields = {
      [fields.date]: "2026-03-17",
      [fields.choice]: high,
      [fields.several]: [far, near],
      [fields.own]: "da",
    };
    const { droppedFields, ...item } = await previewOf(own);
    expect(item).toMatchObject({ outcome: "new", customFields });
    expect(droppedFields.map(({ name, reason }) => [name, reason])).toEqual([
      ["Orte", "no_option"],
      ["Nur dort", "no_field"],
      ["Alt", "no_field"],
      ["Stufe", "no_field"],
      ["Freigegeben von", "person"],
      ["Von morgen", "no_field"],
    ]);
    expect(droppedFields[0]!.options).toEqual(["Nirgends"]);

    const done = await execute(own);
    expect(done.execution).toMatchObject({ created: 1, problems: 0 });
    expect(done.reconciliation).toMatchObject({ pages: { different: 0 } });
    const id = (await itemsOf(done, "execution")).get("Werte")!.objectId!;
    expect((await valuesOf(id)).customFields).toEqual(customFields);
    expect(counted()).toBe(before);
  });

  it("go out without people, and come in again without a difference", async () => {
    const { id } = await ok<{ id: string }>(
      await send("POST", `/${place}/pages`, "manager", {
        title: "Hinaus",
        customFields: {
          ...{ [fields.date]: "2026-01-01", [fields.choice]: low },
          ...{ [fields.person]: ids.colleague, [fields.own]: 'a: "b"\n---' },
        },
      }),
      201,
    );
    const out = await exported(`/pages/${id}/export/archive`);
    expect(out.manifest.pages[0]!.fields).toEqual([
      value("Freigegeben von", "person", null),
      value("Gültig ab", "date", "2026-01-01"),
      value("Nur hier", "text", 'a: "b"\n---'),
      value("Stufe", "single_select", "Tief"),
    ]);
    const markdown = out.entries.get("pages/page-1/page.md")!.toString();
    expect(markdown).toContain('  - name: "Stufe"');
    expect(markdown + JSON.stringify(out.manifest)).not.toContain(
      ids.colleague,
    );
    const done = await execute(await prepare(out.archive, place));
    const copy = (await itemsOf(done, "execution")).get("Hinaus")!.objectId!;
    expect((await valuesOf(copy)).customFields).toEqual({
      ...{ [fields.date]: "2026-01-01", [fields.choice]: low },
      [fields.own]: 'a: "b"\n---',
    });
    const again = await prepare(out.archive, place);
    expect(again.summary).toMatchObject({ pages: { same: 1, different: 0 } });
  });

  it("overwrite what the archive tells of, and an older archive tells of none", async () => {
    const origin = randomUUID();
    const page = (more: Partial<PageInput>) =>
      archiveOf([{ title: "Wieder", origin, labels: [], ...more }]);
    const start = page({
      fields: [
        value("Gültig ab", "date", "2026-01-01"),
        value("Freigegeben von", "person", null),
      ],
    });
    const done = await execute(await prepare(start, place));
    const id = (await itemsOf(done, "execution")).get("Wieder")!.objectId!;
    await ok(
      await send("PATCH", `/pages/${id}`, "editor", {
        version: (await valuesOf(id)).version,
        customFields: {
          ...{ [fields.date]: "2026-02-02", [fields.own]: "dazu" },
          [fields.person]: ids.colleague,
        },
      }),
    );

    expect(await previewOf(await prepare(page({}), place))).toMatchObject({
      ...{ outcome: "same", customFields: null, droppedFields: [] },
    });
    const own = await prepare(start, place, "manager");
    const { data } = await ok<Listed<Preview>>(
      await send(
        "GET",
        `${path(own.id)}/preview?fields=outcome,changes`,
        "manager",
      ),
    );
    expect(data).toMatchObject([
      {
        outcome: "different",
        changes: [{ field: "customFields", changedInBuketz: true }],
      },
    ]);
    // The person stays: the archive does not say who it was.
    const written = await execute(own, "manager", "different");
    expect(written.execution).toMatchObject({ overwritten: 1, problems: 0 });
    expect((await valuesOf(id)).customFields).toEqual({
      ...{ [fields.date]: "2026-01-01", [fields.person]: ids.colleague },
    });
  });

  it("do not come where they can no longer be chosen since the preview", async () => {
    const own = await prepare(
      archiveOf([
        {
          title: "Inzwischen",
          labels: [],
          fields: [
            value("Stufe", "single_select", "Tief"),
            value("Nur hier", "text", "bleibt"),
          ],
        },
      ]),
      place,
    );
    sql(`UPDATE app.field_option SET active = false WHERE id = '${low}'`);
    const done = await execute(own);
    sql(`UPDATE app.field_option SET active = true WHERE id = '${low}'`);
    const item = (await itemsOf(done, "execution")).get("Inzwischen")!;
    expect(item).toMatchObject({
      result: "created",
      problems: [{ code: "invalid_value", field: "customFields" }],
    });
    expect((await valuesOf(item.objectId!)).customFields).toEqual({
      [fields.own]: "bleibt",
    });
  });
});

describe("the import into a place", () => {
  const place = `projects/${project.main}`;
  const origins = { a: randomUUID(), b: randomUUID(), file: randomUUID() };
  const archive = (text: string, title = "Seite A") =>
    archiveOf(
      [
        { title, origin: origins.a, content: [paragraph(1, text)] },
        {
          title: "Seite B",
          parent: title,
          origin: origins.b,
          type: "Gibt es nicht",
          content: [
            { type: "file", attrs: { id: blockId(1), file: "file-1" } },
          ],
        },
      ],
      [{ name: "Notiz.txt", content: "Notiz", origin: origins.file }],
    );

  it("goes below the chosen page and tells of a type it does not know", async () => {
    const above = await ok<{ id: string }>(
      await send("POST", `/${place}/pages`, "editor", {
        title: "Oben",
        labels: [label.plan],
        content: "",
      }),
      201,
    );
    const own = await prepare(archive("alt"), place, "editor", above.id);
    expect(own).toMatchObject({
      pageCount: 2,
      fileCount: 1,
      summary: { pages: { new: 2 }, files: { new: 1 }, unmappedTypes: 1 },
    });
    await execute(own);
    expect(
      sql(
        `SELECT string_agg(concat_ws('/', u.title, p.title,
                  (SELECT string_agg(l.name, '+') FROM app.page_label x JOIN app.label l ON l.id = x.label_id
                    WHERE x.page_id = p.id)), ',' ORDER BY p.title)
           FROM app.page p
           JOIN app.page u ON u.id = p.parent_id WHERE p.place_id = '${project.main}'`,
      ),
    ).toBe("Oben/Seite A/Plan,Seite A/Seite B");
    await filesScanned(ws.own);
  });

  it("overwrites only for who manages the place, and shows what somebody changed", async () => {
    const page = sql(
      `SELECT page_id FROM app.page_import_origin WHERE place_id = '${project.main}' AND path = '${origins.a}'`,
    );
    await write(page, "Von der Kollegin", "colleague");

    const own = await prepare(archive("neu", "Seite A2"), place);
    expect(own.summary).toMatchObject({
      pages: { same: 1, different: 1 },
      changedInBuketz: 1,
    });
    expect((await itemsOf(own, "preview")).get("Seite A2")).toMatchObject({
      outcome: "different",
      changedInBuketz: true,
      changes: [{ field: "title" }, { field: "content" }],
    });
    const refused = await send(
      "POST",
      `${path(own.id)}/execution`,
      "editor",
      { overwrite: "different" },
      against(own.version),
    );
    expect(refused.status).toBe(403);
    expect((await execute(own)).execution).toMatchObject({ unchanged: 3 });
    expect(await contentOf(page)).toBe("Von der Kollegin\n");

    const managed = await prepare(archive("neu", "Seite A2"), place, "manager");
    // Somebody is faster than the execution.
    await write(page, "Noch einmal die Kollegin", "colleague");
    const late = await execute(managed, "manager", "different");
    expect(
      (await itemsOf(late, "execution", "manager")).get("Seite A2"),
    ).toMatchObject({ result: "unchanged", problems: [{ code: "conflict" }] });

    const last = await prepare(archive("neu", "Seite A2"), place, "manager");
    const done = await execute(last, "manager", "different");
    expect(done.execution).toMatchObject({ overwritten: 1, problems: 0 });
    expect(await contentOf(page)).toBe("neu\n");
    // It stays below the page that was chosen once.
    expect(
      sql(
        `SELECT u.title FROM app.page p JOIN app.page u ON u.id = p.parent_id WHERE p.id = '${page}'`,
      ),
    ).toBe("Oben");
  });

  it("follows no id that somebody wrote into the archive", async () => {
    const victim = await ok<{ id: string }>(
      await send("POST", `/${place}/pages`, "colleague", {
        title: "Ziel eines Angriffs",
        labels: [label.plan],
        content: "",
      }),
      201,
    );
    const own = await prepare(
      archiveOf(
        [
          {
            title: "Präpariert",
            content: [
              paragraph(
                1,
                reference("page", victim.id),
                { type: "mention", attrs: { account: ids.colleague } },
                reference("teamspace", teamspace),
                reference("page", "hidden"),
              ),
              {
                type: "poll",
                attrs: { id: blockId(2), page: victim.id },
              },
              {
                type: "bookmark",
                attrs: { id: blockId(3), kind: "page", target: "outside-1" },
              },
            ],
          },
        ],
        [],
        [{ id: "outside-1", kind: "page", title: "Draußen" }],
      ),
      place,
    );
    expect(own.summary).toMatchObject({
      openLinks: 5,
      hiddenLinks: 1,
      notes: 1,
    });
    const item = (await itemsOf(own, "preview")).get("Präpariert")!;
    expect(item.openLinks.map(({ reason }) => reason)).toEqual([
      "dead",
      "dead",
      "dead",
      "outside",
    ]);
    const done = await execute(own);
    const page = (await itemsOf(done, "execution")).get("Präpariert")!;
    const { entries, manifest } = await exported(
      `/pages/${page.objectId}/export/archive`,
      "editor",
    );
    expect(manifest).toMatchObject({ outside: [], hiddenReferences: 0 });
    const json = entries.get("pages/page-1/content.json")!.toString();
    for (const id of [victim.id, ids.colleague, teamspace]) {
      expect(json).not.toContain(id);
    }
    expect(json).toContain("Draußen (Seite nicht übernommen)");
    expect(json).toContain("(Erwähnung nicht übernommen)");
  });
});

describe("the files of an archive", () => {
  const place = `projects/${project.main}`;

  it("go through the virus scan, whatever the archive says of them", async () => {
    const done = await execute(
      await prepare(
        archiveOf(
          [
            {
              title: "Mit Schadsoftware",
              content: [
                { type: "file", attrs: { id: blockId(1), file: "file-1" } },
              ],
            },
          ],
          [{ name: "Virus.txt", content: EICAR }],
        ),
        place,
      ),
    );
    const { objectId } = (await itemsOf(done, "execution")).get("Virus.txt")!;
    await filesScanned(ws.own);
    expect(
      (await send("GET", `/files/${objectId}/content`, "colleague")).status,
    ).toBe(404);
    expect(
      await ok(await send("GET", `/files/${objectId}`, "editor")),
    ).toMatchObject({ scanStatus: "blocked" });
  });

  it("stay out when they are missing, too large or not what the archive says", async () => {
    const file = (n: number) => ({
      type: "file",
      attrs: { id: blockId(n), file: `file-${n}` },
    });
    const own = await prepare(
      archiveOf(
        [
          { title: "Lücken", content: [1, 2, 3, 4].map(file) },
          { title: "Ohne Inhalt" },
          { title: "Zu groß" },
        ],
        [
          { name: "Anders.txt", content: "eins" },
          { name: "Kürzer.txt", content: "zwei" },
          { name: "Gesperrt.txt", content: "drei" },
          { name: "Riesig.bin", content: Buffer.alloc(65 * 1024 * 1024) },
        ],
        [],
        (manifest, entries) => {
          entries["files/file-1/Anders.txt"] = "EINS";
          manifest.files[1]!.size = 99;
          delete entries[manifest.files[2]!.path!];
          Object.assign(manifest.files[2]!, { path: null, missing: "blocked" });
          delete entries["pages/page-2/content.json"];
          manifest.pages[1]!.content = null;
          entries["pages/page-3/content.json"] = Buffer.alloc(
            17 * 1024 * 1024,
            " ",
          );
        },
      ),
      place,
    );
    const items = await itemsOf(own, "preview");
    expect(
      items
        .values()
        .toArray()
        .map((it) => [it.title, it.outcome, it.error?.code]),
    ).toEqual([
      ["Lücken", "new", undefined],
      ["Ohne Inhalt", "invalid", "no_content"],
      ["Zu groß", "invalid", "page_too_large"],
      ["Anders.txt", "invalid", "file_differs"],
      ["Kürzer.txt", "invalid", "file_differs"],
      ["Gesperrt.txt", "invalid", "file_blocked"],
      ["Riesig.bin", "invalid", "file_too_large"],
    ]);
    expect(items.get("Lücken")!.openLinks.map((it) => it.reason)).toEqual(
      Array(4).fill("invalid"),
    );
    const done = await execute(own);
    expect(done.execution).toMatchObject({ created: 1, rejected: 6 });
    const { objectId } = (await itemsOf(done, "execution")).get("Lücken")!;
    const text = await contentOf(objectId!);
    expect(text).toContain("Anders.txt (Datei nicht übernommen)");
    expect(text).not.toContain("file=");
  });
});

describe("an archive that was tampered with", () => {
  const pages = [{ title: "Eins" }, { title: "Zwei", parent: "Eins" }];
  const changed = (
    change: (manifest: PageArchiveManifest, entries: Entries) => void,
  ) => archiveOf(pages, [{ name: "a.txt", content: "a" }], [], change);

  it.each<[string, () => Buffer, string]>([
    [
      "comes from a newer version",
      () =>
        changed((manifest) => {
          Object.assign(manifest, { formatVersion: 2, pages: "anders" });
        }),
      "archive_newer",
    ],
    [
      "leads upwards",
      () => changed((_, entries) => (entries["../../a.txt"] = "x")),
      "unsafe_path",
    ],
    [
      "has an absolute path",
      () => changed((_, entries) => (entries["/etc/a.txt"] = "x")),
      "unsafe_path",
    ],
    [
      "has a path with a backslash",
      () => changed((_, entries) => (entries["..\\a.txt"] = "x")),
      "unsafe_path",
    ],
    [
      "holds more than it says",
      () => changed((_, entries) => (entries["mehr.txt"] = "x")),
      "archive_entries",
    ],
    [
      "holds less than it says",
      () => changed((_, entries) => delete entries["files/file-1/a.txt"]),
      "archive_entries",
    ],
    [
      "holds an entry twice",
      () => {
        const archive = changed((_, entries) => {
          entries["pages/page-1/page.mx"] = "x";
        });
        // The same length, so that nothing else has to change.
        return Buffer.from(
          archive.toString("latin1").replaceAll("page.mx", "page.md"),
          "latin1",
        );
      },
      "archive_entries",
    ],
    [
      "has a page below itself",
      () => changed(({ pages }) => (pages[0]!.parent = "page-2")),
      "archive_invalid",
    ],
    [
      "names a page twice",
      () => changed(({ pages }) => (pages[1]!.id = "page-1")),
      "archive_invalid",
    ],
    [
      "unpacks to too much",
      () =>
        changed((_, entries) => {
          entries["files/file-1/a.txt"] = Buffer.alloc(201 * 1024 * 1024);
        }),
      "archive_too_large",
    ],
  ])("is refused as a whole when it %s", async (_, make, errorCode) => {
    const own = await read(make(), `projects/${project.empty}`);
    expect(own).toMatchObject({
      status: "failed",
      errorCode,
      pageCount: null,
    });
    expect(
      sql(
        `SELECT count(*) FROM app.page_import_item WHERE import_id = '${own.id}'`,
      ),
    ).toBe("0");
    const discarded = await send(
      "DELETE",
      path(own.id),
      "editor",
      undefined,
      against(own.version),
    );
    expect(discarded.status).toBe(204);
    expect(pagesIn(project.empty)).toBe(0);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.file WHERE project_id = '${project.empty}')
           + (SELECT count(*) FROM app.page_import_content WHERE import_id = '${own.id}')`,
      ),
    ).toBe("0");
  });
});

describe("the access", () => {
  const imports = `/projects/${project.empty}/page-imports`;

  it.each([
    ["reader", 403],
    ["member", 404],
    ["outsider", 404],
    ["stranger", 404],
  ] as const)("to the place is refused to %s", async (who, status) => {
    const response = await send("POST", imports, who, { source: "Egal" });
    expect(response.status).toBe(status);
  });

  it("to an import is only for who made it", async () => {
    const own = await prepare(
      archiveOf([{ title: `Vertraulich ${run}` }]),
      `projects/${project.empty}`,
    );
    for (const who of names.filter((n) => n !== "editor")) {
      for (const [method, url, body, headers] of [
        ["GET", path(own.id)],
        ["GET", `${path(own.id)}/preview`],
        ["POST", `${path(own.id)}/archive`, archiveOf([{ title: "X" }])],
        ["POST", `${path(own.id)}/execution`, undefined, against(own.version)],
        ["DELETE", path(own.id), undefined, against(own.version)],
      ] as const) {
        const response = await send(method, url, who, body, headers);
        expect(response.status, `${who} ${method} ${url}`).toBe(404);
        expect(await response.text()).not.toContain("Vertraulich");
      }
    }
    expect(pagesIn(project.empty)).toBe(0);
  });

  it("ends when the account loses the place before the execution", async () => {
    const own = await prepare(
      archiveOf([{ title: "Zu spät" }]),
      `projects/${project.empty}`,
      "colleague",
    );
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${project.empty}' AND user_id = '${ids.colleague}';`,
    );
    const response = await send(
      "POST",
      `${path(own.id)}/execution`,
      "colleague",
      undefined,
      against(own.version),
    );
    expect(response.status).toBe(404);
    expect(pagesIn(project.empty)).toBe(0);
  });
});
