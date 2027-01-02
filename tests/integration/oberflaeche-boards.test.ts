import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// The boards of a workspace as the browser gets them. Data is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = ["editor", "viewer", "other", "stranger"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const hidden = randomUUID();
const archived = randomUUID();
const teamspace = randomUUID();
const own = randomUUID();
const theirs = randomUUID();

const inProject = `Ablauf ${run}`;
const inHidden = `Verborgen ${run}`;
const inArchived = `Abgelegt ${run}`;
const inTeamspace = `Handbuch ${run}`;
const inOwn = `Eigenes ${run}`;
const inTheirs = `Fremdes ${run}`;
const deleted = `Gelöscht ${run}`;
const boards = {} as Record<string, string>;

const area = `/workspaces/${ws}/boards`;
const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name = "editor"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
async function gone(path: string, ...accounts: Name[]) {
  for (const who of accounts) {
    expect((await get(path, who)).status, `${who} ${path}`).toBe(404);
  }
}
const execute = (statements: string) =>
  expect(psqlSession("postgres", statements)).not.toContain("ERROR");

function addBoard(place: string, name: string) {
  const id = randomUUID();
  execute(
    `INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${id}', '${ws}', '${place}', '${name}');`,
  );
  boards[name] = id;
}

beforeAll(() => {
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
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  execute(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-boards-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Boards ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["editor", "viewer", "other"] as const).map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws}', 'Projekt ${run}'), ('${hidden}', '${ws}', 'Geheim ${run}'), ('${archived}', '${ws}', 'Alt ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.viewer}', ${role("project_viewer")}),
  ('${archived}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${hidden}', '${ws}', '${ids.other}', ${role("project_editor")});
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws}', 'Team ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${teamspace}', '${ws}', 'teamspace', '${ids.editor}', ${role("project_editor")});
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES
  ('${own}', '${ws}', '${ids.editor}'), ('${theirs}', '${ws}', '${ids.other}');`);
  addBoard(project, inProject);
  addBoard(hidden, inHidden);
  addBoard(archived, inArchived);
  addBoard(teamspace, inTeamspace);
  addBoard(own, inOwn);
  addBoard(theirs, inTheirs);
  addBoard(project, deleted);
  execute(`UPDATE app.project SET archived_at = now() WHERE id = '${archived}';
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.editor}', true);
UPDATE app.board SET deleted_at = now() WHERE id = '${boards[deleted]}';
COMMIT;`);
});

afterAll(() => {
  psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws}'`);
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")})`,
  );
});

describe("the boards of a workspace", () => {
  it("are those of the places that the account sees", async () => {
    const all = await html(area);
    for (const name of [inProject, inArchived, inTeamspace, inOwn]) {
      expect(all).toContain(name);
    }
    for (const name of [inHidden, inTheirs, deleted, `Geheim ${run}`]) {
      expect(all).not.toContain(name);
    }
    expect(all).not.toContain(theirs);
    await gone(area, "stranger");
  });

  it("are narrowed down to the chosen places, also as a table", async () => {
    for (const view of ["", "&darstellung=tabelle"]) {
      const chosen = await html(`${area}?ort=${teamspace}&ort=${own}${view}`);
      expect(chosen).toContain(inTeamspace);
      expect(chosen).toContain(inOwn);
      expect(chosen).not.toContain(inProject);
    }
    // A place that the account does not see is like an unknown one.
    const unknown = await html(`${area}?ort=${hidden}`);
    expect(unknown).toContain(inProject);
    expect(unknown).not.toContain(inHidden);
  });

  it("offer nothing new to whoever may edit nowhere", async () => {
    const seen = await html(area, "viewer");
    expect(seen).toContain(inProject);
    expect(seen).not.toContain(inTeamspace);
    expect(visible(seen)).not.toContain("Board anlegen");
    expect(visible(await html(area))).toContain("Board anlegen");
  });

  it("open a board here, and none of a place that is not seen", async () => {
    expect(await html(`${area}/${boards[inProject]}`)).toContain(inProject);
    await gone(`${area}/${boards[inHidden]}`, "editor", "viewer", "stranger");
    await gone(`${area}/${boards[inTheirs]}`, "editor");
    await gone(`${area}/${boards[deleted]}`, "viewer");
    expect(await html(`${area}/${boards[deleted]}`)).toContain(
      "Dieses Board wurde gelöscht.",
    );
  });

  it("come with the last changed first, or by name", async () => {
    execute(
      `UPDATE app.board SET name = name WHERE id = '${boards[inOwn]}';
UPDATE app.board SET name = '${inOwn} neu' WHERE id = '${boards[inOwn]}';`,
    );
    const order = async (query: string) => {
      const page = await html(`${area}?darstellung=tabelle${query}`);
      return page.indexOf(inProject) < page.indexOf(inOwn);
    };
    expect(await order("")).toBe(false);
    expect(await order("&sortierung=name")).toBe(true);
  });

  it("come in parts", async () => {
    execute(`INSERT INTO app.board (workspace_id, place_id, name)
  SELECT '${ws}', '${teamspace}', 'Teil ' || lpad(n::text, 3, '0') FROM generate_series(1, 70) n;`);
    const path = `${area}?sortierung=name&ort=${teamspace}`;
    const first = await html(path);
    expect(first).toContain("Teil 059");
    expect(first).not.toContain("Teil 060");
    expect(first).toContain("seiten=2");
    const both = await html(`${path}&seiten=2`);
    expect(both).toContain("Teil 070");
    expect(both).not.toContain("Weitere laden");
  });
});
