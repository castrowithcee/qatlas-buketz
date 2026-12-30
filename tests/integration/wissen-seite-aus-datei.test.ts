import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, filesScanned, psqlSession } from "./stack";

// A page from a Markdown file, in a project and in a teamspace. Everything is created and removed
// with SQL.
const run = randomBytes(4).toString("hex");
// outsider is in the workspace but in neither place, foreign in another workspace, stranger in none.
const names = ["editor", "viewer", "outsider", "foreign", "stranger"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const workspace = randomUUID();
const other = randomUUID();
const project = randomUUID();
const teamspace = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const places = {
  project: `/api/v1/projects/${project}`,
  teamspace: `/api/v1/teamspaces/${teamspace}`,
};
type Kind = keyof typeof places;

const send = (
  who: Name,
  method: string,
  url: string,
  body?: string | Buffer,
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET"
        ? {}
        : {
            "Idempotency-Key": key,
            "Content-Type": "application/json",
          }),
    },
    body: typeof body === "object" ? new Uint8Array(body) : body,
  });
async function ok<T>(request: Promise<Response>, status = 200): Promise<T> {
  const response = await request;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(
  request: Promise<Response>,
  status: number,
  code: string,
) {
  const response = await request;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
}

type FileInfo = { id: string; version: number; sha256: string };
type Page = {
  id: string;
  title: string;
  projectId: string | null;
  teamspaceId: string | null;
  parentId: string | null;
  notes: { code: string; line: number }[];
};

async function upload(kind: Kind, name: string, content: string | Buffer) {
  const file = await ok<FileInfo>(
    send(
      "editor",
      "POST",
      `${places[kind]}/files?name=${encodeURIComponent(name)}`,
      content,
    ),
    201,
  );
  await filesScanned(workspace);
  return file;
}
const convert = (
  file: string,
  body: object = {},
  who: Name = "editor",
  key?: string,
) => send(who, "POST", `/api/v1/files/${file}/page`, JSON.stringify(body), key);
const contentOf = async (page: Page) =>
  (await send("editor", "GET", `/api/v1/pages/${page.id}/content`)).text();
const fileNow = (id: string) =>
  ok<FileInfo>(send("editor", "GET", `/api/v1/files/${id}`));
const pagesOf = async (kind: Kind) =>
  (
    await ok<{ data: Page[] }>(
      send("editor", "GET", `${places[kind]}/pages?limit=100`),
    )
  ).data.map(({ title }) => title);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-dateiseite-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'dateiseite', '${tokens[n].hash}', 'p')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Dateiseiten ${run}'), ('${other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${workspace}', '${ids.editor}', ${role("member")}),
  ('${workspace}', '${ids.viewer}', ${role("member")}),
  ('${workspace}', '${ids.outsider}', ${role("member")}),
  ('${other}', '${ids.foreign}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${workspace}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${workspace}', '${ids.viewer}', ${role("project_viewer")});
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${teamspace}', '${workspace}', 'teamspace', '${ids.editor}', ${role("project_editor")}),
  ('${teamspace}', '${workspace}', 'teamspace', '${ids.viewer}', ${role("project_viewer")});
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${workspace}', '${other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
INSERT INTO app.job (type) VALUES ('files.cleanup');`,
  );
  expect(out).toBe("");
});

describe.each(["project", "teamspace"] as const)(
  "a page from a Markdown file of a %s",
  (kind) => {
    const source =
      "---\ntitle: Aus Frontmatter\n---\n\n# Aus Frontmatter\n\nText\n\n![Logo](https://example.com/a.png)\n\n<b>roh</b>\n";
    let file: FileInfo;

    beforeAll(async () => {
      file = await upload(kind, "Notiz.md", source);
    });

    it("lies in the place of the file, once per key, and leaves the file", async () => {
      const before = await fileNow(file.id);
      const key = randomUUID();
      const page = await ok<Page>(convert(file.id, {}, "editor", key), 201);
      expect(page).toMatchObject({
        title: "Aus Frontmatter",
        projectId: kind === "project" ? project : null,
        teamspaceId: kind === "teamspace" ? teamspace : null,
        parentId: null,
      });
      expect(page.notes.map(({ code }) => code)).toEqual(
        expect.arrayContaining(["image_as_link", "html_as_text"]),
      );
      const content = await contentOf(page);
      expect(content).toContain("Text");
      expect(content).not.toContain("Aus Frontmatter");
      expect(
        (await ok<Page>(convert(file.id, {}, "editor", key), 201)).id,
      ).toBe(page.id);
      expect(
        (await pagesOf(kind)).filter((title) => title === "Aus Frontmatter"),
      ).toHaveLength(1);
      expect(await fileNow(file.id)).toMatchObject({
        version: before.version,
        sha256: before.sha256,
      });

      const child = await ok<Page>(
        convert(file.id, { parentId: page.id }),
        201,
      );
      expect(child.parentId).toBe(page.id);
    });

    it("takes the title from the heading, else from the name", async () => {
      const heading = await upload(kind, "a.markdown", "# Überschrift\n\nText");
      expect((await ok<Page>(convert(heading.id), 201)).title).toBe(
        "Überschrift",
      );
      const plain = await upload(kind, "Ohne Titel.md", "Nur Text");
      expect((await ok<Page>(convert(plain.id), 201)).title).toBe("Ohne Titel");
    });

    it("refuses what is no Markdown file of up to 1 MB in UTF-8", async () => {
      for (const [name, content] of [
        ["a.txt", "Text"],
        ["a.pdf", "%PDF-1.7\n"],
        ["bild.md", Buffer.from("\x89PNG\r\n\x1a\n0000IHDR", "latin1")],
        ["latin.md", Buffer.from("gr\xfcn", "latin1")],
      ] as const) {
        const refused = await upload(kind, name, content);
        await refusal(convert(refused.id), 400, "invalid_request");
      }
      const large = await upload(kind, "gross.md", "a\n".repeat(500_001));
      await refusal(convert(large.id), 413, "too_large");
    });

    it("needs the right to edit and hides the file from others", async () => {
      await refusal(convert(file.id, {}, "viewer"), 403, "forbidden");
      for (const who of ["outsider", "foreign", "stranger"] as const) {
        await refusal(convert(file.id, {}, who), 404, "not_found");
      }
    });

    it("takes no parent from another place", async () => {
      const elsewhere = kind === "project" ? "teamspace" : "project";
      const stranger = await upload(elsewhere, "fremd.md", "# Fremd");
      const parent = await ok<Page>(convert(stranger.id), 201);
      await refusal(
        convert(file.id, { parentId: parent.id }),
        400,
        "invalid_request",
      );
    });
  },
);
