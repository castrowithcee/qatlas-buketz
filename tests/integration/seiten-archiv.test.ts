import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { buffer } from "node:stream/consumers";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  pageArchiveManifestSchema,
  type PageArchiveManifest,
} from "@/lib/export/page-format";
import { checkPage } from "@/lib/pages/format/validate";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, filesScanned, psqlSession } from "./stack";

// The archive of pages through the API. Pages and files are written through it too, so that their
// contents are stored as usual. What an account must not learn of is called "Verborgen".
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // sees every place
  "editor", // edits the open teamspace only
  "reader", // reads the open teamspace only
  "member", // of the workspace, without a role in any place
  "outsider", // owner of another workspace
  "stranger", // member of nothing
  "loser", // loses the teamspace while it downloads
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));

const ws = { own: randomUUID(), other: randomUUID() };
const teamspace = { open: randomUUID(), hidden: randomUUID() };
const type = randomUUID();
const page = {} as Record<
  "root" | "child" | "grandchild" | "second" | "hidden" | "trashed",
  string
>;
const file = {} as Record<"plan" | "blocked" | "hidden" | "large", string>;
/** More than all buffers between the storage and a reader that pauses. */
const LARGE_BYTES = 30 * 1024 * 1024;

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");

const sha256 = (content: Uint8Array) =>
  createHash("sha256").update(content).digest("hex");
function admin(sql: string) {
  const out = psqlSession("postgres", sql);
  expect(out).not.toContain("ERROR");
}

const get = (url: string, who: Name, method = "GET") =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
async function send(
  method: "POST" | "PUT",
  url: string,
  who: Name,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<{ id: string }> {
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
  title: string,
  content: string,
  parentId: string | null = null,
) =>
  (
    await send(
      "POST",
      `/api/v1/teamspaces/${place}/pages`,
      "owner",
      JSON.stringify({ title, type, content, parentId }),
      { "Content-Type": "application/json" },
    )
  ).id;
const addFile = async (place: string, name: string, content: BodyInit) =>
  (
    await send(
      "POST",
      `/api/v1/teamspaces/${place}/files?name=${encodeURIComponent(name)}`,
      "owner",
      content,
    )
  ).id;

beforeAll(async () => {
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role("workspace", key)})`;
  const at = (place: string, n: Name, key: string) =>
    `('${place}', '${ws.own}', 'teamspace', '${ids[n]}', ${role("project", key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-archiv-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.own}', 'Seitenarchiv ${run}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "editor", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "member", "member"),
    member(ws.own, "loser", "member"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${teamspace.open}', '${ws.own}', 'Handbuch'),
  ('${teamspace.hidden}', '${ws.own}', 'Verborgener Teamspace');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(teamspace.open, "owner", "project_manager"),
    at(teamspace.hidden, "owner", "project_manager"),
    at(teamspace.open, "editor", "project_editor"),
    at(teamspace.open, "reader", "project_viewer"),
    at(teamspace.open, "loser", "project_viewer"),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);`);

  file.plan = await addFile(teamspace.open, "Plan.txt", "eins");
  file.blocked = await addFile(teamspace.open, "Gesperrt.txt", EICAR);
  file.hidden = await addFile(teamspace.hidden, "Verborgen.txt", "geheim");
  await filesScanned(ws.own);

  page.root = await addPage(teamspace.open, "Wurzel", "x");
  page.child = await addPage(teamspace.open, "Kind", "Kind", page.root);
  page.grandchild = await addPage(teamspace.open, "Enkel", "", page.child);
  page.second = await addPage(teamspace.open, "Zweite", "Zweite");
  page.hidden = await addPage(
    teamspace.hidden,
    "Verborgene Seite",
    "Verborgener Text",
  );
  page.trashed = await addPage(teamspace.open, "Weg", "weg", page.root);
  await send(
    "PUT",
    `/api/v1/pages/${page.root}/content`,
    "owner",
    [
      "# Titel",
      `Siehe :ref[x]{page="${page.child}"}, :ref[x]{page="${page.second}"}, :ref[x]{page="${page.hidden}"} und :mention[x]{account="${ids.editor}"}`,
      `::file[x]{file="${file.plan}"}`,
      `::file[x]{file="${file.blocked}"}`,
      `::file[x]{file="${file.hidden}"}`,
    ].join("\n\n"),
    { "Content-Type": "text/markdown", "If-Match": '"1"' },
  );
  admin(`UPDATE app.page SET deleted_at = now() WHERE id = '${page.trashed}';`);
}, 300_000);

afterAll(() => {
  admin(`DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);
});

const teamspaceArchive = () =>
  `/api/v1/teamspaces/${teamspace.open}/export/archive`;
const pageArchive = (id: string, subpages = false) =>
  `/api/v1/pages/${id}/export/archive${subpages ? "?subpages=true" : ""}`;

/** The content of every entry by its name. */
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

async function exported(url: string, who: Name) {
  const response = await get(url, who);
  const body = Buffer.from(await response.arrayBuffer());
  expect(response.status, body.toString()).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  const entries = await unpacked(body);
  const manifest = JSON.parse(
    entries.get("manifest.json")!.toString(),
  ) as PageArchiveManifest;
  expect(pageArchiveManifestSchema.parse(manifest)).toEqual(manifest);
  const text = (name: string) => entries.get(name)!.toString();
  const byTitle = (title: string) =>
    manifest.pages.find((it) => it.title === title)!;
  return { response, entries, manifest, text, byTitle };
}

describe("the archive of a teamspace", () => {
  it("holds the pages, their files and nothing that the account does not see", async () => {
    const { response, entries, manifest, text, byTitle } = await exported(
      teamspaceArchive(),
      "reader",
    );
    expect(response.headers.get("content-disposition")).toContain(
      "Handbuch-Seitenarchiv.zip",
    );
    expect(manifest.source).toEqual({ kind: "teamspace", title: "Handbuch" });
    expect(manifest.pages.map((it) => [it.id, it.title, it.parent])).toEqual([
      ["page-1", "Wurzel", null],
      ["page-2", "Kind", "page-1"],
      ["page-3", "Enkel", "page-2"],
      ["page-4", "Zweite", null],
    ]);
    expect(byTitle("Wurzel")).toMatchObject({
      origin: page.root,
      type: "Plan",
    });

    const plan = manifest.files.find((it) => it.origin === file.plan)!;
    expect(plan).toMatchObject({
      name: "Plan.txt",
      size: 4,
      sha256: sha256(Buffer.from("eins")),
      missing: null,
    });
    expect(text(plan.path!)).toBe("eins");
    // Only its uploader sees a blocked file, so for the reader it is hidden like the other one.
    expect(manifest.files).toHaveLength(1);
    expect(manifest.hiddenReferences).toBe(3);
    expect(manifest.outside).toEqual([
      { id: "outside-1", kind: "account", title: "Name editor" },
    ]);

    const content = JSON.parse(text(byTitle("Wurzel").content!));
    expect(checkPage(content).ok).toBe(true);
    const json = JSON.stringify(content);
    for (const found of ['"page-2"', '"page-4"', '"hidden"', `"${plan.id}"`]) {
      expect(json).toContain(found);
    }
    expect(text(byTitle("Wurzel").markdown!)).toContain("Kind");
    expect(text(byTitle("Wurzel").html!)).toContain("../page-2/page.html");

    // No id of an object stands anywhere but as the origin in the manifest.
    const all = [...entries]
      .filter(([name]) => name !== "manifest.json")
      .map(([, data]) => data.toString())
      .join("\n");
    for (const id of [
      ...Object.values(page),
      ...Object.values(file),
      ...Object.values(teamspace),
      ids.editor,
    ]) {
      if (id) expect(all).not.toContain(id);
    }
    const everything = `${all}\n${text("manifest.json")}`;
    for (const secret of [
      page.hidden,
      file.hidden,
      teamspace.hidden,
      file.blocked,
      page.trashed,
      "Verborgen",
      "geheim",
    ]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("names a blocked file to its uploader without its content", async () => {
    const { manifest, entries } = await exported(teamspaceArchive(), "owner");
    const blocked = manifest.files.find((it) => it.origin === file.blocked)!;
    expect(blocked).toMatchObject({ path: null, missing: "blocked" });
    expect(
      [...entries.keys()].filter((name) =>
        name.startsWith(`files/${blocked.id}/`),
      ),
    ).toEqual([]);
  });

  it("is the same for the same state, apart from the time", async () => {
    const [first, second] = [
      await exported(teamspaceArchive(), "editor"),
      await exported(teamspaceArchive(), "editor"),
    ];
    const without = ({ entries, manifest }: typeof first) => [
      [...entries]
        .filter(([name]) => name !== "manifest.json")
        .map(([name, data]) => [name, data.toString()]),
      { ...manifest, exportedAt: "" },
    ];
    expect(without(second)).toEqual(without(first));
  });
});

describe("the archive of a page", () => {
  it("is the page alone, or with its subpages", async () => {
    const alone = await exported(pageArchive(page.child), "reader");
    expect(alone.manifest.source.kind).toBe("page");
    expect(alone.manifest.pages.map((it) => [it.title, it.parent])).toEqual([
      ["Kind", null],
    ]);

    const tree = await exported(pageArchive(page.child, true), "reader");
    expect(tree.manifest.source.kind).toBe("tree");
    expect(tree.manifest.pages.map((it) => [it.title, it.parent])).toEqual([
      ["Kind", null],
      ["Enkel", "page-1"],
    ]);
  });

  it("shows a page outside of it as such", async () => {
    const { manifest } = await exported(pageArchive(page.root), "reader");
    expect(manifest.outside).toContainEqual({
      id: expect.stringMatching(/^outside-\d$/),
      kind: "page",
      title: "Kind",
    });
  });
});

describe("the access", () => {
  it.each(["member", "outsider", "stranger"] as const)(
    "is refused to %s as if there was nothing",
    async (who) => {
      for (const url of [
        teamspaceArchive(),
        pageArchive(page.root),
        pageArchive(page.root, true),
      ]) {
        expect((await get(url, who)).status, url).toBe(404);
      }
    },
  );

  it("is refused without project.view in the place of the page", async () => {
    for (const who of ["reader", "editor"] as const) {
      expect((await get(pageArchive(page.hidden), who)).status).toBe(404);
    }
    expect((await get(pageArchive(page.trashed), "owner")).status).toBe(404);
  });

  it("ends in the middle of the download when the account loses the place", async () => {
    file.large = await addFile(
      teamspace.open,
      "Groß.bin",
      new Uint8Array(randomBytes(LARGE_BYTES)),
    );
    await filesScanned(ws.own);
    const large = await addPage(teamspace.open, "Groß", "x");
    await send(
      "PUT",
      `/api/v1/pages/${large}/content`,
      "owner",
      `::file[x]{file="${file.large}"}`,
      { "Content-Type": "text/markdown", "If-Match": '"1"' },
    );

    const response = await new Promise<http.IncomingMessage>(
      (resolve, reject) => {
        http
          .get(new URL(pageArchive(large), baseUrl), {
            headers: { Authorization: `Bearer ${tokens.loser.token}` },
          })
          .on("response", resolve)
          .on("error", reject);
      },
    );
    // Without a listener the error of a broken download would end the process.
    response.on("error", () => {});
    expect(response.statusCode).toBe(200);
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${teamspace.open}' AND user_id = '${ids.loser}';`,
    );
    // The rights are looked up once a second. Until then the rest could already be here.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    await new Promise((resolve) => response.on("close", resolve));
    expect(response.complete).toBe(false);
    await expect(unpacked(Buffer.concat(chunks))).rejects.toThrow();
  });
});
