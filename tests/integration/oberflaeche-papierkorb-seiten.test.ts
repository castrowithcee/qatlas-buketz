import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callAction,
  formOf,
  postForm,
  type Entered,
  type Fields,
} from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Deleting pages in the browser and getting them back: from the menu of a page, at the address of a
// deleted one and from the trash of a project. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = { editor: randomUUID(), reader: randomUUID() };
type Name = keyof typeof ids;
const names = Object.keys(ids) as Name[];
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const teamspace = randomUUID();
/** In the project: a, b with b1 (b2 below it) and c. In the teamspace: t. */
const pages = {
  a: randomUUID(),
  b: randomUUID(),
  b1: randomUUID(),
  b2: randomUUID(),
  c: randomUUID(),
  t: randomUUID(),
};
type Key = keyof typeof pages;
const inProject = `/workspaces/${ws}/projekte/${project}`;
const docs = `${inProject}/dokumentation`;
const trashPath = `${inProject}/einstellungen/papierkorb`;
const room = `/workspaces/${ws}/wissen/${teamspace}`;
const DONE = '"status":"done"';

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who], Connection: "close" },
    redirect: "manual",
  });
const text = async (path: string, who: Name = "editor") =>
  (await (await get(path, who)).text()).replaceAll("<!-- -->", "");
/** The main part, without what is only data for scripts. */
const main = (html: string) =>
  html
    .match(/<main[\s\S]*<\/main>/)![0]
    .replace(/<script[\s\S]*?<\/script>/g, "");
const version = (key: Key) =>
  psql("postgres", `SELECT version FROM app.page WHERE id = '${pages[key]}'`);
/** The pages in use of the project, each behind the one above it. */
const tree = () =>
  psql(
    "postgres",
    `SELECT string_agg(coalesce(q.title, '') || '/' || p.title, ' ' ORDER BY q.title NULLS FIRST, p.position)
       FROM app.page p LEFT JOIN app.page q ON q.id = p.parent_id
      WHERE p.place_id = '${project}' AND p.deleted_at IS NULL`,
  );
const ALL = "/A /B /C B/B1 B1/B2";

let fields: Fields;
const ask = (
  intent: string,
  key: Key,
  entered: Entered = {},
  who: Name = "editor",
) =>
  callAction(docs, cookies[who], fields, {
    intent,
    pageId: pages[key],
    version: version(key),
    ...entered,
  });

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const type = randomUUID();
  const page = (key: Key, place: string, parent: Key | null, at: number) =>
    `('${pages[key]}', '${ws}', '${place}', ${parent ? `'${pages[parent]}'` : "NULL"}, ${at}, '${key.toUpperCase()}', '${type}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-papseiten-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'PapSeiten ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Projekt ${run}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws}', 'Raum ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    [project, "project"],
    [teamspace, "teamspace"],
  ]
    .flatMap(([place, kind]) => [
      `('${place}', '${ws}', '${kind}', '${ids.editor}', ${role("project_editor")})`,
      `('${place}', '${ws}', '${kind}', '${ids.reader}', ${role("project_viewer")})`,
    ])
    .join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws}', 'Blatt', 9, true);
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title, type_id) VALUES
    ${[
      page("a", project, null, 1),
      page("b", project, null, 2),
      page("b1", project, "b", 1),
      page("b2", project, "b1", 1),
      page("c", project, null, 3),
      page("t", teamspace, null, 1),
    ].join(",\n    ")}
  RETURNING id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, '${ws}', 1, title, '${type}', '' FROM added;`,
  );
  expect(out).not.toContain("ERROR");
  fields = formOf(await text(docs), "data-page-commands");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws}');
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`,
  );
});

describe("deleting a page", () => {
  it("asks with the number of subpages and undoes it in the same order", async () => {
    const asked = await ask("remove", "b");
    expect(asked).toContain('"status":"deletion"');
    expect(asked).toContain('"subpages":2');
    expect(asked).toMatch(/"until":"\d\d\.\d\d\.\d\d, /);
    // Another number than what is confirmed is asked again.
    expect(await ask("remove", "b", { subpages: "1" })).toContain(
      "hat sich inzwischen geändert",
    );
    expect(tree()).toBe(ALL);

    const deleted = await ask("remove", "b", { subpages: "2" });
    expect(deleted).toContain("„B“ mit 2 Unterseiten gelöscht.");
    expect(tree()).toBe("/A /C");
    const undo = Number(deleted.match(/"deleted":(\d+)/)![1]);
    const back = await ask("restore", "b", { version: String(undo) });
    expect(back).toContain(DONE);
    expect(tree()).toBe(ALL);
  });

  it("deletes one without subpages at once", async () => {
    expect(await ask("remove", "a")).toContain(DONE);
    expect(tree()).toBe("/B /C B/B1 B1/B2");
    expect(await ask("restore", "a")).toContain(DONE);
    expect(await ask("restore", "a")).toContain("nicht mehr wiederherstellen");
    expect(tree()).toBe(ALL);
  });

  it("leads away from an open page that goes along, and only then", async () => {
    /** Where the answer leads. The page that comes with a refresh holds links, too. */
    const leadsTo = async (
      openPageId: string,
      key: Key = "b1",
      subpages = "1",
    ) => {
      const answer = await ask("remove", key, { openPageId, subpages });
      expect(answer).toContain(DONE);
      return answer.match(
        /"status":"done","message":"[^"]*","href":"([^"]*)"/,
      )?.[1];
    };
    expect(await leadsTo(pages.c)).toBeUndefined();
    await ask("restore", "b1");
    expect(await leadsTo(pages.b2)).toBe(`${docs}/${pages.b}`);
    await ask("restore", "b1");
    expect(await leadsTo(pages.b2, "b", "2")).toBe(docs);
    await ask("restore", "b");
    expect(tree()).toBe(ALL);
  });

  it("refuses an old version, a page of another place and who only reads", async () => {
    for (const [answer, reason] of [
      [await ask("remove", "a", { version: "7" }), "inzwischen geändert"],
      [await ask("remove", "t"), "gibt es hier nicht mehr"],
      [await ask("remove", "a", {}, "reader"), "fehlt dir die Berechtigung"],
    ] as const) {
      expect(answer).not.toContain(DONE);
      expect(answer).toContain(reason);
    }
    expect(tree()).toBe(ALL);
  });
});

describe("a deleted page", () => {
  it("says so at its address to who may restore it, and does", async () => {
    await ask("remove", "b", { subpages: "2" });
    const at = `${docs}/${pages.b1}`;
    const html = await text(at);
    expect(main(html)).toContain("Diese Seite wurde gelöscht.");
    expect(main(html)).toContain("Gelöscht von Konto editor am ");
    expect(main(html)).toContain("zusammen mit einer übergeordneten Seite");
    expect(main(html)).toContain(`href="/papierkorb?ort=${project}"`);

    const reader = await text(at, "reader");
    expect(reader).not.toContain("Diese Seite wurde gelöscht.");
    expect(reader).toContain("oder du hast keinen Zugriff");
    // Nor under the address of another place.
    expect(await text(`${room}/seiten/${pages.b1}`)).not.toContain(
      "Diese Seite wurde gelöscht.",
    );
    const own = `${docs}/${pages.b}`;
    await postForm(
      own,
      cookies.editor,
      formOf(await text(own), 'value="restore"'),
    );
    expect(tree()).toBe(ALL);
  });
});

describe("the trash of a place", () => {
  it("is linked for who may edit, on its own page of the trash", async () => {
    for (const [path, place] of [
      [docs, project],
      [room, teamspace],
      [trashPath, project],
    ] as const) {
      const link = `href="/papierkorb?ort=${place}"`;
      expect(main(await text(path)), path).toContain(link);
      expect(await text(path, "reader"), path).not.toContain(link);
    }
  });

  it("lists the pages in the settings of the project and restores them", async () => {
    await ask("remove", "b", { subpages: "2" });
    await ask("remove", "a");
    const html = await text(trashPath);
    expect(html).toContain("Gelöschte Seiten");
    expect(html).toContain("Zusammen mit „B“ gelöscht");
    expect(html).toContain("Keine gelöschten Aufgaben.");
    expect(await text(trashPath, "reader")).not.toContain("Gelöschte Seiten");

    for (const key of ["b", "a"] as const) {
      const form = formOf(html, `data-control="restore-${pages[key]}"`);
      const response = await postForm(trashPath, cookies.editor, form);
      expect(await response.text()).toContain("ist wiederhergestellt");
    }
    expect(tree()).toBe(ALL);
    expect(await text(trashPath)).toContain("Keine gelöschten Seiten.");
  });
});
