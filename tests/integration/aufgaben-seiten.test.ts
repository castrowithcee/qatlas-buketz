import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  formOf,
  postForm,
  valueFormOf,
  type Entered,
  type Fields,
} from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// Tasks through the pages and server actions, as a browser without JavaScript uses them, next to
// the API. Everything is created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader", "outsider"] as const;
type Name = (typeof names)[number];
const ids = {
  editor: randomUUID(),
  reader: randomUUID(),
  outsider: randomUUID(),
};
const cookies = {} as Record<Name, string>;
const token = createApiTokenValue(); // the editor
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const field = {
  number: randomUUID(),
  checkbox: randomUUID(),
  many: randomUUID(),
};
const option = { a: randomUUID(), b: randomUUID() };
const label = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const projectPath = `/workspaces/${ws.own}/projekte/${projects[0]}`;
const newPath = `${projectPath}/aufgaben/neu`;
const taskPath = (id: string) => `${projectPath}/aufgaben/${id}`;

type Task = {
  id: string;
  version: number;
  customFields: Record<string, unknown>;
  [key: string]: unknown;
};

async function api(
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: object,
): Promise<Task> {
  const response = await fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      "Content-Type": "application/json",
      ...(body ? { "Idempotency-Key": randomUUID() } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  expect(response.ok, JSON.stringify(result)).toBe(true);
  return result;
}
const create = (body: object, project: string = projects[0]) =>
  api("POST", `/projects/${project}/tasks`, body);
const read = (id: string) => api("GET", `/tasks/${id}`);

const get = (pathname: string, who: Name) =>
  fetch(new URL(pathname, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(pathname: string, who: Name = "editor"): Promise<string> {
  const response = await get(pathname, who);
  expect(response.status, pathname).toBe(200);
  return response.text();
}

/** Sends a form of a page with some inputs replaced by what a person enters. */
const submit = (
  pathname: string,
  fields: Fields,
  entered: Entered = {},
  who: Name = "editor",
) => postForm(pathname, cookies[who], fields, entered);
/** Sends one value of a task from a fresh page, or from the given one, and returns the answer. */
async function save(
  pathname: string,
  control: string,
  entered: Entered,
  html?: string,
): Promise<string> {
  const form = valueFormOf(html ?? (await page(pathname)), control);
  return (await submit(pathname, form, entered)).text();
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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-seiten-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Seiten 1 ${run}'), ('${ws.other}', 'Seiten 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.editor}', ${role("member")}), ('${ws.own}', '${ids.reader}', ${role("member")}),
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${projects[0]}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${projects[1]}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${projects[0]}', '${ws.own}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${label}', '${ws.own}', 'Dringlich', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${field.number}', '${ws.own}', 'Aufwand', 'number'), ('${field.checkbox}', '${ws.own}', 'Geprüft', 'checkbox'),
  ('${field.many}', '${ws.own}', 'Kanäle', 'multi_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
  ('${option.a}', '${ws.own}', '${field.many}', 'Web', 'red', 1), ('${option.b}', '${ws.own}', '${field.many}', 'Druck', 'red', 2);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, default_value) VALUES
  ('${ws.own}', '${projects[0]}', '${field.number}', 'task', 1, '3'),
  ('${ws.own}', '${projects[0]}', '${field.checkbox}', 'task', 2, NULL),
  ('${ws.own}', '${projects[0]}', '${field.many}', 'task', 3, NULL);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.editor}', 'seiten ${run}', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.task WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("editing a task", () => {
  it("creates one with default values and opens it", async () => {
    const form = formOf(await page(newPath), "Aufgabe anlegen");
    expect(form).toContainEqual([`field.${field.number}`, "3"]);
    const missing = await submit(newPath, form, { description: "Text" });
    const html = await missing.text();
    expect(html).toContain("Der Titel fehlt");
    expect(formOf(html, "Aufgabe anlegen")).toContainEqual([
      "description",
      "Text",
    ]);

    const created = await submit(newPath, form, {
      title: "Aus der Oberfläche",
      [`field.${field.checkbox}`]: "false",
    });
    expect([303, 307]).toContain(created.status);
    const path = new URL(created.headers.get("location")!, baseUrl).pathname;
    const task = await read(path.split("/").pop()!);
    expect(path).toBe(taskPath(task.id));
    expect(task).toMatchObject({
      title: "Aus der Oberfläche",
      description: "",
      statusCategory: "open",
      createdBy: ids.editor,
      createdByToken: null,
      customFields: { [field.number]: 3, [field.checkbox]: false },
    });
    expect(await page(projectPath)).toContain("Aus der Oberfläche");

    // An emptied default stays empty.
    const second = await submit(newPath, form, {
      title: "Ohne Aufwand",
      [`field.${field.number}`]: "",
    });
    const id = second.headers.get("location")!.split("/").pop()!;
    expect((await read(id)).customFields).toEqual({});
  });

  it("changes a task of the API value by value, and shows what the API changes", async () => {
    const task = await create({ title: "Aus der API", priority: "low" });
    const path = taskPath(task.id);
    // Every form comes from the page before the first change: other values are no conflict.
    const html = await page(path);
    for (const [control, entered] of [
      ["title", { title: "Geändert" }],
      ["description", { description: "Zeile 1\r\nZeile 2" }],
      ["priority", { priority: "high" }],
      ["labels", { labels: [label] }],
      ["assignee", { assignee: ids.editor }],
      ["planned", { "planned.date": "2027-01-31" }],
      ["deadline", { "deadline.date": "2027-07-01", "deadline.time": "09:30" }],
      [`field.${field.number}`, { [`field.${field.number}`]: "1.5" }],
      [`field.${field.checkbox}`, { [`field.${field.checkbox}`]: "true" }],
      [
        `field.${field.many}`,
        { [`field.${field.many}`]: [option.a, option.b] },
      ],
    ] as const) {
      const answer = await save(path, control, entered as Entered, html);
      expect(answer, control).toContain('data-save="confirmed"');
    }
    const changed = await read(task.id);
    expect(changed).toMatchObject({
      title: "Geändert",
      description: "Zeile 1\nZeile 2",
      priority: "high",
      labels: [label],
      assignee: ids.editor,
      planned: { date: "2027-01-31" },
      deadline: { at: "2027-07-01T07:30:00.000Z", timeZone: "Europe/Berlin" },
      customFields: {
        [field.number]: 1.5,
        [field.checkbox]: true,
        [field.many]: [option.a, option.b],
      },
      version: 11,
    });

    // Sending a form as it is changes nothing.
    await save(path, "title", {});
    expect((await read(task.id)).version).toBe(11);

    await api("PATCH", `/tasks/${task.id}`, {
      version: 11,
      title: "Über die API",
      customFields: { [field.number]: 0, [field.checkbox]: null },
    });
    await api("POST", `/tasks/${task.id}/claim`, {});
    const later = await page(path);
    expect(later).toContain("Über die API");
    expect(later).toContain("Übernommen von Agent");
    const shown = (id: string) => valueFormOf(later, `field.${id}`);
    expect(shown(field.number)).toContainEqual([`field.${field.number}`, "0"]);
    expect(shown(field.checkbox)).toContainEqual([
      `field.${field.checkbox}`,
      "",
    ]);
  });

  it("keeps what was entered when the same value changed meanwhile", async () => {
    const task = await create({ title: "Konflikt" });
    const path = taskPath(task.id);
    const html = await page(path);
    await api("PATCH", `/tasks/${task.id}`, {
      version: 1,
      title: "Titel der API",
      priority: "urgent",
    });
    const refused = await save(path, "title", { title: "Mein Titel" }, html);
    expect(refused).toContain("„Titel“ wurde inzwischen geändert");
    expect(refused).toContain("Aktueller Stand");
    expect(await read(task.id)).toMatchObject({
      title: "Titel der API",
      version: 2,
    });
    const again = valueFormOf(refused, "title");
    expect(again).toContainEqual(["title", "Mein Titel"]);

    // Another value that nobody touched is no conflict on the same old page.
    const number = { [`field.${field.number}`]: "8" };
    expect(await save(path, `field.${field.number}`, number, html)).toContain(
      'data-save="confirmed"',
    );

    // The form now knows the current title, so that sending it once more is the choice.
    expect(await (await submit(path, again)).text()).toContain(
      'data-save="confirmed"',
    );
    expect(await read(task.id)).toMatchObject({
      title: "Mein Titel",
      priority: "urgent",
      customFields: { [field.number]: 8 },
      version: 4,
    });
  });

  it("joins a description with what others wrote since the page was read", async () => {
    const task = await create({
      title: "Gemeinsam",
      description: "Eins.\r\n\r\nZwei.",
    });
    const path = taskPath(task.id);
    const html = await page(path);
    await api("PATCH", `/tasks/${task.id}`, {
      description: "Eins.\r\n\r\nZwei, neu.",
      descriptionRevision: task.descriptionRevision,
    });
    const joined = await save(
      path,
      "description",
      { description: "Eins, neu.\r\n\r\nZwei." },
      html,
    );
    expect(joined).toContain('data-save="confirmed"');
    const { description } = await read(task.id);
    expect(description).toBe("Eins, neu.\r\n\r\nZwei, neu.");

    // What others changed is not rebuilt without a choice.
    const refused = await save(
      path,
      "description",
      { description: "Eins.\r\n\r\n# Zwei." },
      html,
    );
    expect(refused).toContain("wurde inzwischen geändert");
    expect((await read(task.id)).description).toBe(description);
    const chosen = valueFormOf(refused, "description");
    expect(await (await submit(path, chosen)).text()).toContain(
      'data-save="confirmed"',
    );
    expect((await read(task.id)).description).toBe("Eins.\r\n\r\n# Zwei.");
  });

  it("names what is not valid and keeps what was entered", async () => {
    const task = await create({ title: "Prüfung" });
    const path = taskPath(task.id);
    const html = await page(path);
    for (const [control, entered, message] of [
      ["title", { title: " " }, "Der Titel fehlt"],
      [
        "planned",
        { "planned.time": "10:00" },
        "„Geplant“ ist kein gültiger Termin",
      ],
      [
        "planned",
        {
          "planned.date": "2027-01-31",
          "planned.time": "10:00",
          "planned.zone": "Nirgendwo",
        },
        "„Geplant“ ist kein gültiger Termin",
      ],
      [
        `field.${field.number}`,
        { [`field.${field.number}`]: "viel" },
        "„Aufwand“ ist nicht gültig",
      ],
      ["assignee", { assignee: ids.reader }, "„Zuständig“ ist nicht gültig"],
      ["status", { status: "x" }, "„Status“ ist nicht gültig"],
    ] as const) {
      const answer = await save(path, control, { ...entered }, html);
      expect(answer).toContain(message);
      expect(answer).toContain("sende sie erneut");
      if (control === "planned" || control.startsWith("field.")) {
        for (const pair of Object.entries(entered)) {
          expect(valueFormOf(answer, control)).toContainEqual(pair);
        }
      }
    }
    expect((await read(task.id)).version).toBe(1);
  });

  it("finishes and reopens with the checkbox", async () => {
    const task = await create({ title: "Haken" });
    // Done tasks only show when asked for.
    const shown = `${projectPath}?zeige=erledigt`;
    const form = formOf(await page(shown), "Erledigt: Haken");
    await submit(shown, form);
    expect(await read(task.id)).toMatchObject({
      statusCategory: "done",
      version: 2,
    });
    // Based on the version before.
    const outdated = await submit(shown, form);
    expect(await outdated.text()).toContain("inzwischen geändert");
    await submit(shown, formOf(await page(shown), "Erledigt: Haken"));
    expect(await read(task.id)).toMatchObject({
      statusCategory: "open",
      version: 3,
    });
  });
});

describe("who sees and changes what", () => {
  it("renders the description without HTML, scripts and foreign images", async () => {
    const task = await create({
      title: "Markdown",
      description:
        "# Auftrag\n\n**fett** <img src=x onerror=alert(1)>\n\n[böse](javascript:alert(2)) ![Bild](https://example.com/zaehler.png)",
    });
    for (const who of ["reader", "editor"] as const) {
      const html = await page(taskPath(task.id), who);
      expect(html).toContain("<h1>Auftrag</h1>");
      expect(html).toContain("<strong>fett</strong>");
      // The inputs of an editor hold the text itself, escaped.
      const body = html
        .replace(/<script[\s\S]*?<\/script>/g, "")
        .replace(/<textarea[\s\S]*?<\/textarea>|<input[^>]*>/g, "");
      expect(body).not.toContain("<img");
      expect(body).not.toContain("javascript:");
    }
  });

  it("a reader sees the values, but cannot change anything", async () => {
    const task = await create({
      title: "Nur lesen",
      customFields: { [field.number]: 2.5 },
    });
    const path = taskPath(task.id);
    const html = await page(path, "reader");
    expect(html).toContain("Aufwand");
    expect(html).toContain("2,5");
    expect(html).not.toContain("<form");
    const list = await page(projectPath, "reader");
    expect(visible(list)).toContain("Nur lesen");
    expect(list).not.toContain("Erledigt: ");
    expect(list).not.toContain("Neue Aufgabe");
    expect((await get(newPath, "reader")).status).toBe(404);

    const title = valueFormOf(await page(path), "title");
    const check = formOf(await page(projectPath), "Erledigt: Nur lesen");
    const make = formOf(await page(newPath), "Aufgabe anlegen");
    const count = () =>
      psql(
        "postgres",
        `SELECT count(*) || ' ' || sum(version) FROM app.task WHERE workspace_id = '${ws.own}'`,
      );
    const before = count();
    for (const who of ["reader", "outsider"] as const) {
      await submit(path, title, { title: "X" }, who);
      await submit(projectPath, check, {}, who);
      await submit(newPath, make, { title: "X" }, who);
    }
    expect(count()).toBe(before);
  });

  it("exists only for members and only in its project", async () => {
    const task = await create({ title: "Hier" });
    const other = await create({ title: "Dort" }, projects[1]);
    for (const path of [taskPath(task.id), newPath, projectPath]) {
      expect((await get(path, "outsider")).status, path).toBe(404);
    }
    for (const id of [other.id, randomUUID(), "x"]) {
      expect((await get(taskPath(id), "editor")).status, id).toBe(404);
    }
    expect((await get(taskPath(other.id), "reader")).status).toBe(404);
  });
});
