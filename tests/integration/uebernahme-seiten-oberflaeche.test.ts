import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The import of a Markdown collection in the browser, in a project and in a teamspace. The upload
// goes through the API with a session, as the script of the page does.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader", "manager", "outsider", "stranger"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const otherWs = randomUUID();
const project = randomUUID();
const teamspace = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (query: string) => psql("postgres", query);

const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN (${userList})`,
  );
const get = (who: Name, path: string) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who], Connection: "close" },
    redirect: "manual",
  });
async function open(who: Name, path: string): Promise<string> {
  const response = await get(who, path);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
async function until(who: Name, path: string, text: string) {
  for (let tries = 0; tries < 120; tries += 1) {
    const page = await open(who, path);
    if (page.includes(text)) return page;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the page never showed ${text}`);
}

async function api(
  who: Name,
  path: string,
  body: string,
  headers: Record<string, string> = {},
) {
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    method: "POST",
    headers: {
      Cookie: cookies[who],
      Origin: new URL(baseUrl).origin,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      Connection: "close",
      ...headers,
    },
    body,
  });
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
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const inPlace = [
    ["editor", "project_editor"],
    ["reader", "project_viewer"],
    ["manager", "project_manager"],
  ] as const;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-uesei-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'UeSei ${run}'), ('${otherWs}', 'UeSei other ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.editor}', ${role("member")}),
  ('${ws}', '${ids.reader}', ${role("member")}),
  ('${ws}', '${ids.manager}', ${role("member")}),
  ('${otherWs}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${inPlace.map(([n, key]) => `('${project}', '${ws}', '${ids[n]}', ${role(key)})`).join(",")};
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${inPlace.map(([n, key]) => `('${teamspace}', '${ws}', 'teamspace', '${ids[n]}', ${role(key)})`).join(",")};
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  forgetRequests();
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws}', '${otherWs}')`,
  );
  psql("postgres", `DELETE FROM app.auth_user WHERE id IN (${userList})`);
});

const places = [
  {
    kind: "project",
    id: project,
    settings: `/workspaces/${ws}/projekte/${project}/einstellungen`,
    api: `/projects/${project}/page-imports`,
  },
  {
    kind: "teamspace",
    id: teamspace,
    settings: `/workspaces/${ws}/wissen/${teamspace}/einstellungen`,
    api: `/teamspaces/${teamspace}/page-imports`,
  },
] as const;

describe.each(places)("the import of pages in a $kind", (place) => {
  const area = `${place.settings}/seiten-import`;
  const source = `vault-${place.kind}-${run}`;
  const pages = () =>
    sql(
      `SELECT string_agg(p.title, ',' ORDER BY p.title) FROM app.page p
         JOIN app.page_import_origin o ON o.page_id = p.id
        WHERE o.place_id = '${place.id}' AND o.source = '${source}'`,
    );

  /** Creates, fills and reads an import as the upload form does, and gives its page. */
  async function upload(who: Name, title: string) {
    forgetRequests();
    const created = await api(who, place.api, JSON.stringify({ source }));
    expect(created.status).toBe(201);
    const { id, version } = (await created.json()) as {
      id: string;
      version: number;
    };
    const files: [string, string][] = [
      ["a.md", `# ${title} ${run}\n\n[[b]] und [[fehlt]]\n`],
      ["b.md", `# Zwei ${run}\n`],
    ];
    for (const [path, text] of files) {
      const sent = await api(
        who,
        `/page-imports/${id}/files?path=${path}`,
        text,
        { "Content-Type": "text/markdown" },
      );
      expect(sent.status).toBe(201);
    }
    const reading = await api(who, `/page-imports/${id}/reading`, "", {
      "If-Match": `"${version}"`,
    });
    expect(reading.status).toBe(200);
    return `${area}/${id}`;
  }

  async function send(
    who: Name,
    path: string,
    page: string,
    marker: string,
    entered: Entered = {},
  ) {
    const response = await postForm(
      path,
      cookies[who],
      formOf(page, marker),
      entered,
    );
    return response.status === 303 ? "" : response.text();
  }

  async function preview(who: Name, title: string) {
    const path = await upload(who, title);
    const job = await until(who, path, "Vorschau anfordern");
    await send(who, path, job, 'value="preview"', { intent: "preview" });
    return { path, page: await until(who, path, "Import starten") };
  }

  it("is offered to who may edit, and to nobody else", async () => {
    for (const who of ["editor", "manager"] as const) {
      expect(await open(who, place.settings)).toContain(`href="${area}"`);
      expect(await open(who, area)).toContain("Sammlung hochladen");
    }
    expect(await open("reader", place.settings)).not.toContain(area);
    for (const who of ["reader", "outsider", "stranger"] as const) {
      const page = await get(who, area);
      expect(await page.text()).not.toContain("Sammlung hochladen");
    }
  });

  it("goes from the preview to the result, and hides the import from others", async () => {
    const { path, page } = await preview("editor", "Erste");
    expect(page).toContain("Links ohne Ziel");
    expect(page).toContain(`Erste ${run}`);
    expect(await open("editor", area)).toContain(`href="${path}"`);
    for (const who of ["reader", "manager", "outsider", "stranger"] as const) {
      const hidden = await get(who, path);
      expect(await hidden.text()).not.toContain(source);
    }
    await send("editor", path, page, "Import starten");
    const result = await until("editor", path, "Abgleich");
    expect(result).toContain("Neu angelegt");
    expect(pages()).toBe(`Erste ${run},Zwei ${run}`);
  });

  it("lets only who manages the place overwrite", async () => {
    const own = await preview("editor", "Zweite");
    expect(own.page).toContain("Abweichend");
    expect(own.page).toContain("wer diesen Ort");
    expect(own.page).not.toContain('name="chosen"');
    const refused = await send("editor", own.path, own.page, "Import starten", {
      all: "on",
    });
    expect(refused).toContain("Überschreiben darf nur");
    expect(pages()).toBe(`Erste ${run},Zwei ${run}`);

    const managed = await preview("manager", "Zweite");
    expect(managed.page).toContain('name="chosen"');
    expect(managed.page).toContain("als Version erhalten");
    await send("manager", managed.path, managed.page, "Import starten", {
      all: "on",
    });
    const result = await until("manager", managed.path, "Abgleich");
    expect(result).toContain("Überschrieben");
    expect(pages()).toBe(`Zwei ${run},Zweite ${run}`);
  });

  it("takes no upload once archived", async () => {
    const table = place.kind === "project" ? "project" : "teamspace";
    sql(`UPDATE app.${table} SET archived_at = now() WHERE id = '${place.id}'`);
    const page = await open("manager", area);
    expect(page).toContain("ist archiviert");
    expect(page).not.toContain("Sammlung hochladen");
  });
});
