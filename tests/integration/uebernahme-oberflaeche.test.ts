import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The import in the browser. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = {
  editor: randomUUID(),
  reader: randomUUID(),
  manager: randomUUID(),
  outsider: randomUUID(),
  stranger: randomUUID(),
};
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const otherWs = randomUUID();
const project = randomUUID();
const base = `/workspaces/${ws}/projekte/${project}`;
const settings = `${base}/einstellungen`;
const importPath = `${settings}/import`;
const csv = `Titel;Status\nUePapui ${run};Unklar ${run}\nkaputt\n`;

const get = (who: Name, path: string) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who], Connection: "close" },
    redirect: "manual",
  });
async function open(who: Name, path: string): Promise<string> {
  const response = await get(who, path);
  expect(response.status).toBe(200);
  return response.text();
}
const count = () =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.task_import WHERE project_id = '${project}'`,
  );

/** Sends the upload form with a file, as a browser without JavaScript does. */
function upload(who: Name, html: string, entered: Record<string, string>) {
  const body = new FormData();
  for (const [name, value] of formOf(html, 'name="file"')) {
    if (name !== "file" && !(name in entered)) body.append(name, value);
  }
  for (const [name, value] of Object.entries(entered)) body.append(name, value);
  body.append("file", new Blob([csv]), "tasks.csv");
  return fetch(new URL(importPath, baseUrl), {
    method: "POST",
    headers: {
      Origin: new URL(baseUrl).origin,
      Cookie: cookies[who],
      Connection: "close",
    },
    body,
    redirect: "manual",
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
  const names = Object.keys(ids) as Name[];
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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-uepapui-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'UePapUi ${run}'), ('${otherWs}', 'UePapUi other ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.editor}', ${role("member")}),
  ('${ws}', '${ids.reader}', ${role("member")}),
  ('${ws}', '${ids.manager}', ${role("member")}),
  ('${otherWs}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'A');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws}', '${ids.manager}', ${role("project_manager")});`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws}', '${otherWs}')`,
  );
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(ids)
      .map((id) => `'${id}'`)
      .join(",")})`,
  );
});

describe("the import in the browser up to the mapping", () => {
  let jobPath = "";
  let uploadPage = "";

  it("is offered to who may edit only", async () => {
    expect(await open("editor", settings)).toContain(`href="${importPath}"`);
    expect(await open("reader", settings)).not.toContain(importPath);
    uploadPage = await open("editor", importPath);
    expect(uploadPage).toContain('name="file"');
    for (const who of ["reader", "outsider", "stranger"] as const) {
      const page = await get(who, importPath);
      expect(await page.text()).not.toContain('name="file"');
    }
  });

  it("refuses the upload of who may not edit", async () => {
    for (const who of ["reader", "outsider", "stranger"] as const) {
      await (await upload(who, uploadPage, {})).text();
    }
    expect(count()).toBe("0");
  });

  it("analyses a CSV file and creates the import", async () => {
    const analysis = await (await upload("editor", uploadPage, {})).text();
    expect(analysis).toContain("Spalten zuordnen");
    expect(count()).toBe("0");

    const created = await upload("editor", analysis, {
      intent: "create",
      source: `tracker:${run}`,
      delimiter: ";",
      "to.1": "title",
      "to.2": "status",
    });
    expect(created.status).toBe(303);
    jobPath = new URL(created.headers.get("location")!, baseUrl).pathname;
    expect(jobPath.startsWith(`${importPath}/`)).toBe(true);
    const job = await open("editor", jobPath);
    expect(job).toContain("Ausgelassene Zeilen");
    expect(job).toContain("2 Werte erwartet, 1 gefunden.");
    expect(job).toContain("Offen");
    expect(await open("editor", importPath)).toContain(`href="${jobPath}"`);
  });

  it("hides the import from everybody else", async () => {
    for (const who of ["reader", "outsider", "stranger"] as const) {
      const page = await get(who, jobPath);
      expect(await page.text()).not.toContain(`tracker:${run}`);
    }
  });

  it("saves the mapping and requests the preview", async () => {
    const job = await open("editor", jobPath);
    const fields = formOf(job, 'name="target.0"');
    for (const who of ["reader", "outsider", "stranger"] as const) {
      await (
        await postForm(jobPath, cookies[who], fields, {
          "target.0": "-",
          intent: "preview",
        })
      ).text();
    }
    const state = () =>
      psql(
        "postgres",
        `SELECT status || ' ' || (mapping IS NOT NULL) FROM app.task_import WHERE project_id = '${project}'`,
      );
    expect(state()).toBe("uploaded false");

    const saved = await (
      await postForm(jobPath, cookies.editor, fields, {
        "target.0": "-",
        intent: "preview",
      })
    ).text();
    expect(saved).toContain("Die Vorschau ist angefordert.");
    expect(state()).toMatch(/^preview(ing|ed) true$/);
  });
});

// A task of the open format, imported once and then again with another title.
describe("the import in the browser up to the result", () => {
  const source = `alt:${run}`;
  const file = (title: string) =>
    JSON.stringify({
      formatVersion: 1,
      source,
      tasks: [{ id: "1", title: `${title} ${run}` }],
    });
  const title = () =>
    psql(
      "postgres",
      `SELECT t.title FROM app.task t JOIN app.task_origin o ON o.task_id = t.id
        WHERE o.project_id = '${project}' AND o.source = '${source}'`,
    );

  async function uploadJson(who: Name, content: string): Promise<string> {
    const body = new FormData();
    for (const [name, value] of formOf(
      await open(who, importPath),
      'name="file"',
    )) {
      if (name !== "file") body.append(name, value);
    }
    body.append("file", new Blob([content]), "tasks.json");
    const response = await fetch(new URL(importPath, baseUrl), {
      method: "POST",
      headers: {
        Origin: new URL(baseUrl).origin,
        Cookie: cookies[who],
        Connection: "close",
      },
      body,
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    return new URL(response.headers.get("location")!, baseUrl).pathname;
  }

  /** Reads the page until the worker is done with what it shows. */
  async function until(who: Name, path: string, text: string) {
    for (let tries = 0; tries < 60; tries += 1) {
      const page = await open(who, path);
      if (page.includes(text)) return page;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`the page never showed ${text}`);
  }

  async function preview(who: Name, content: string) {
    const path = await uploadJson(who, content);
    const job = await open(who, path);
    await (
      await postForm(path, cookies[who], formOf(job, 'value="preview"'), {
        intent: "preview",
      })
    ).text();
    return { path, page: await until(who, path, "Import starten") };
  }

  async function execute(
    who: Name,
    path: string,
    page: string,
    entered: Record<string, string> = {},
  ) {
    const response = await postForm(
      path,
      cookies[who],
      formOf(page, "Import starten"),
      entered,
    );
    return response.status === 303 ? "" : response.text();
  }

  it("creates the tasks and shows the result", async () => {
    const { path, page } = await preview("editor", file("Erster"));
    expect(page).toContain("Neu");
    await execute("editor", path, page);
    const result = await until("editor", path, "Abgleich");
    expect(result).toContain("Alle Aufgaben wurden ohne Hinweis bearbeitet.");
    expect(title()).toBe(`Erster ${run}`);
    expect(await open("editor", importPath)).toContain(
      "Abgeschlossene Importe",
    );
    for (const who of ["reader", "outsider", "stranger"] as const) {
      const hidden = await get(who, path);
      expect(await hidden.text()).not.toContain("Abgleich");
    }
  });

  it("lets an editor not overwrite, also with a forged call", async () => {
    const { path, page } = await preview("editor", file("Zweiter"));
    expect(page).toContain("Bisher:");
    expect(page).toContain("entscheidet ein Projektverwalter");
    expect(page).not.toContain('name="chosen"');
    const forged: Record<string, string>[] = [{ all: "on" }, { chosen: "1" }];
    for (const entered of forged) {
      const refused = await execute("editor", path, page, entered);
      expect(refused).toContain("Überschreiben darf nur ein Projektverwalter.");
    }
    for (const who of ["reader", "outsider", "stranger"] as const) {
      await (
        await postForm(path, cookies[who], formOf(page, "Import starten"), {
          all: "on",
        })
      ).text();
    }
    expect(title()).toBe(`Erster ${run}`);
  });

  it("lets a project manager overwrite", async () => {
    const { path, page } = await preview("manager", file("Zweiter"));
    expect(page).toContain('name="chosen"');
    await execute("manager", path, page, { chosen: "1" });
    const result = await until("manager", path, "Abgleich");
    expect(result).toContain("Überschrieben");
    expect(title()).toBe(`Zweiter ${run}`);
  });
});
