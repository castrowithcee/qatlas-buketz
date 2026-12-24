import { randomBytes, randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCsv } from "@/lib/import/csv";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Downloads of a project through the API and the way back through the CSV import. Everything is
// created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits all projects
  "reader", // reads the source project
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const project = {
  source: randomUUID(),
  target: randomUUID(),
  hidden: randomUUID(),
  foreign: randomUUID(),
};
const teamspace = randomUUID();
const field = { note: randomUUID(), effort: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const send = (
  method: "GET" | "POST" | "PUT",
  url: string,
  who: Name = "editor",
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

const RISKY = '=HYPERLINK("x";"y")';
const DESCRIPTION = 'Zeile "eins", zwei;\n- Punkt\n@drei';
let child = "";
let parent = "";
let hidden = "";

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const bound = [project.source, project.target].flatMap((id) =>
    [field.note, field.effort].map(
      (definition, position) =>
        `('${ws.own}', '${id}', '${definition}', 'task', ${position + 1})`,
    ),
  );
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-export-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Export 1 ${run}'), ('${ws.other}', 'Export 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "editor"),
    member(ws.own, "reader"),
    member(ws.own, "member"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.source}', '${ws.own}', 'Quelle'), ('${project.target}', '${ws.own}', 'Ziel'),
  ('${project.hidden}', '${ws.own}', 'Verborgen'), ('${project.foreign}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project.source, ws.own, "editor", "project_editor"),
    projectMember(project.target, ws.own, "editor", "project_editor"),
    projectMember(project.hidden, ws.own, "editor", "project_editor"),
    projectMember(project.source, ws.own, "reader", "project_viewer"),
    projectMember(project.foreign, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${teamspace}', '${ws.own}', 'teamspace', '${ids.editor}', ${role("project_editor")}),
  ('${teamspace}', '${ws.own}', 'teamspace', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'export ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${field.note}', '${ws.own}', '=Notiz', 'text'),
  ('${field.effort}', '${ws.own}', 'Aufwand', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ${bound.join(",")};`,
  );
  expect(out).not.toContain("ERROR");

  const task = async (projectId: string, body: object) =>
    (
      await ok<{ id: string }>(
        await send("POST", `/projects/${projectId}/tasks`, "editor", body),
        201,
      )
    ).id;
  parent = await task(project.source, { title: RISKY });
  child = await task(project.source, {
    title: "-Kind",
    description: DESCRIPTION,
    priority: "high",
    customFields: { [field.note]: "'+1", [field.effort]: -2 },
  });
  hidden = await task(project.hidden, { title: "Geheim" });
  await ok(
    await send("PUT", `/tasks/${child}/parent`, "editor", { parent }, 1),
  );
  for (const blocker of [parent, hidden]) {
    await ok(await send("PUT", `/tasks/${child}/blocked-by/${blocker}`));
  }
  for (const title of ["Plan/A", "Plan/A"]) {
    await ok(
      await send("POST", `/projects/${project.source}/pages`, "editor", {
        title,
        type: psql(
          "postgres",
          `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
        ),
        content: "# Kopf\n\nText",
      }),
      201,
    );
  }
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE type LIKE 'imports.%' AND payload->'actor'->>'accountId' IN (${userList});
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

async function download(url: string, who: Name = "editor") {
  const response = await send("GET", url, who);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-disposition")).toContain("attachment");
  return Buffer.from(await response.arrayBuffer());
}
const tasksCsv = `/projects/${project.source}/export/tasks?delimiter=%3B`;

/** The rows of a CSV file of Buketz by the names of its columns. */
function read(file: Buffer) {
  const { header, rows } = openCsv(file.toString().slice(1), ";");
  return [...rows].map(({ fields }) =>
    Object.fromEntries(header.map((name, i) => [name, fields[i]!])),
  );
}

function unzip(zip: Buffer) {
  const files = new Map<string, string>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const name = zip.readUInt16LE(at + 26);
    const start = at + 30 + name;
    files.set(
      zip.toString("utf8", at + 30, start),
      inflateRawSync(zip.subarray(start, start + size)).toString(),
    );
    at = start + size;
  }
  return files;
}

/** A board of the place with a text on it, and one whose content is damaged. */
async function addBoards(place: string) {
  for (const name of ["Skizze", "Defekt"]) {
    const { id } = await ok<{ id: string }>(
      await send("POST", `/${place}/boards`, "editor", { name }),
      201,
    );
    await ok(
      await send("POST", `/boards/${id}/elements`, "editor", {
        add: [{ type: "text", text: "Entwurf" }],
      }),
    );
    if (name === "Skizze") continue;
    psql(
      "postgres",
      `UPDATE app.board_state SET state = '\\xffff' WHERE board_id = '${id}'`,
    );
  }
}
const BOARDS = ["Defekt (nicht lesbar).txt", "Skizze.excalidraw"];
function showsBoards(files: Map<string, string>) {
  expect(JSON.parse(files.get("Skizze.excalidraw")!)).toMatchObject({
    type: "excalidraw",
    elements: [{ type: "text", text: "Entwurf" }],
    files: {},
  });
  expect(files.get("Defekt (nicht lesbar).txt")).toContain("nicht lesen");
}

describe("the export of a teamspace", () => {
  it("holds its pages and boards, for both members and nobody else", async () => {
    const pages = `/teamspaces/${teamspace}/export/pages`;
    await ok(
      await send("POST", `/teamspaces/${teamspace}/pages`, "editor", {
        title: "Ablauf",
        type: psql(
          "postgres",
          `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
        ),
        content: "Schritt eins",
      }),
      201,
    );
    await addBoards(`teamspaces/${teamspace}`);
    for (const who of ["editor", "reader"] as const) {
      const files = unzip(await download(pages, who));
      expect([...files.keys()]).toEqual(["Ablauf.md", ...BOARDS]);
      showsBoards(files);
      expect(files.get("Ablauf.md")).toContain("Schritt eins");
    }
    for (const who of ["member", "outsider"] as const) {
      expect((await send("GET", pages, who)).status).toBe(404);
    }
    // A project is no teamspace, nor the other way round.
    for (const url of [
      `/teamspaces/${project.source}/export/pages`,
      `/projects/${teamspace}/export/pages`,
    ]) {
      expect((await send("GET", url)).status).toBe(404);
    }
  });
});

describe("the export of a project", () => {
  it("is for those who read it", async () => {
    for (const who of ["member", "outsider"] as const) {
      for (const url of [
        tasksCsv,
        `/projects/${project.source}/export/pages`,
      ]) {
        expect((await send("GET", url, who)).status).toBe(404);
      }
    }
    const row = read(await download(tasksCsv, "reader")).find(
      (r) => r.Titel === "-Kind",
    )!;
    expect(row["Blockiert von"]).toBe(parent);
    expect(row["Verborgene Abhängigkeiten"]).toBe("1");
    const text = (await download(tasksCsv, "reader")).toString();
    expect(text).not.toContain(hidden);
    expect(text).not.toContain("Geheim");
    expect(text).toContain(`"'=HYPERLINK`);
  });

  it("comes back through the CSV import", async () => {
    const file = await download(tasksCsv);
    const { header } = openCsv(file.toString().slice(1), ";");
    const column = (name: string) => header.indexOf(name) + 1;
    const to = (name: string, target: string) => ({
      column: column(name),
      to: target,
    });
    const created = await ok<{ id: string; version: number }>(
      await send("POST", `/projects/${project.target}/imports/csv`, "editor", {
        file: file.toString("base64"),
        source: "export",
        columns: [
          { column: 1, to: "originId" },
          to("Titel", "title"),
          to("Beschreibung", "description"),
          to("Status", "status"),
          to("Priorität", "priority"),
          to("Hauptaufgabe", "parent"),
          to("Blockiert von", "blockedBy"),
          to("=Notiz", "customField"),
          { ...to("Aufwand", "customField"), type: "number" },
        ],
      }),
      201,
    );
    const settle = async (step: string, running: string, version: number) => {
      await ok(
        await send(
          "POST",
          `/imports/${created.id}/${step}`,
          "editor",
          undefined,
          version,
        ),
      );
      return waitFor(
        async () =>
          ok<{ status: string; version: number }>(
            await send("GET", `/imports/${created.id}`),
          ),
        ({ status }) => status !== running,
        90_000,
        // Within the rate limit of the token.
        2000,
      );
    };
    const previewed = await settle("preview", "previewing", created.version);
    const executed = await settle("execution", "executing", previewed.version);
    expect(executed.status).toBe("executed");

    const copy = read(
      await download(`/projects/${project.target}/export/tasks?delimiter=%3B`),
    );
    const byTitle = (title: string) => copy.find((r) => r.Titel === title)!;
    expect(copy).toHaveLength(2);
    expect(byTitle("-Kind")).toMatchObject({
      Beschreibung: DESCRIPTION,
      Priorität: "high",
      "=Notiz": "'+1",
      Aufwand: "-2",
      Hauptaufgabe: byTitle(RISKY)["ID (Buketz CSV 1)"],
      "Blockiert von": byTitle(RISKY)["ID (Buketz CSV 1)"],
    });
  });

  it("holds every page as a Markdown file of its own, and the boards", async () => {
    await addBoards(`projects/${project.source}`);
    const zip = await download(
      `/projects/${project.source}/export/pages`,
      "reader",
    );
    const files = unzip(zip);
    expect([...files.keys()]).toEqual([
      "Projekt.md",
      "Plan-A.md",
      "Plan-A (2).md",
      ...BOARDS,
    ]);
    showsBoards(files);
    expect(files.get("Projekt.md")).toMatch(
      /^---\ntitle: "Quelle"\nid: "[0-9a-f-]{36}"\nstatus: null\n/,
    );
    const [, first] = files.values();
    expect(first).toMatch(
      /^---\ntitle: "Plan\/A"\ntype: "Notiz"\nid: "[0-9a-f-]{36}"\n---\n\n# Kopf/,
    );

    const id = first!.match(/id: "(.+)"/)![1]!;
    expect((await download(`/pages/${id}/export`, "reader")).toString()).toBe(
      first,
    );
    expect((await send("GET", `/pages/${id}/export`, "outsider")).status).toBe(
      404,
    );
  });
});
