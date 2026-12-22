import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Tasks through the pages and server actions, as a browser without JavaScript uses them, next to
// the API. Everything is created and removed with SQL, so the stack stays free of test data.
const origin = new URL(baseUrl).origin;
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

const decode = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const attribute = (tag: string, name: string) =>
  decode(tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "");

type Fields = [string, string][];
/** What a browser sends for the form that holds the marker, when nothing is entered. */
function formOf(html: string, marker: string): Fields {
  const form = html
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => candidate.includes(marker));
  if (!form) throw new Error(`no form with ${marker}`);
  const fields: Fields = [];
  for (const [tag] of form.matchAll(
    /<input[^>]*>|<textarea[^>]*>[\s\S]*?<\/textarea>|<select[^>]*>[\s\S]*?<\/select>/g,
  )) {
    const name = attribute(tag, "name");
    if (tag.startsWith("<input")) {
      if (attribute(tag, "type") === "checkbox" && !/\schecked=/.test(tag)) {
        continue;
      }
      fields.push([name, attribute(tag, "value")]);
    } else if (tag.startsWith("<textarea")) {
      fields.push([name, decode(tag.replace(/<[^>]*>/g, ""))]);
    } else {
      const options = tag.match(/<option[^>]*>/g) ?? [];
      const chosen = options.find((o) => /\sselected=/.test(o)) ?? options[0];
      if (chosen) fields.push([name, attribute(chosen, "value")]);
    }
  }
  return fields;
}

/** Sends a form with some inputs replaced by what a person enters. */
function submit(
  pathname: string,
  fields: Fields,
  entered: Record<string, string | string[]> = {},
  who: Name = "editor",
): Promise<Response> {
  const body = new FormData();
  for (const [name, value] of fields) {
    if (!(name in entered)) body.append(name, value);
  }
  for (const [name, value] of Object.entries(entered)) {
    for (const entry of [value].flat()) body.append(name, entry);
  }
  return fetch(new URL(pathname, baseUrl), {
    method: "POST",
    headers: { Origin: origin, Cookie: cookies[who] },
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
  const sessions = names.map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-seiten-${run}@buketz.test', true)`).join(",")};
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

  it("changes a task of the API with its field values, and shows what the API changes", async () => {
    const task = await create({ title: "Aus der API", priority: "low" });
    const path = taskPath(task.id);
    const form = formOf(await page(path), "Speichern");
    const saved = await submit(path, form, {
      title: "Geändert",
      description: "Zeile 1\r\nZeile 2",
      priority: "high",
      labels: [label],
      assignee: ids.editor,
      "planned.date": "2027-01-31",
      "deadline.date": "2027-07-01",
      "deadline.time": "09:30",
      [`field.${field.number}`]: "1.5",
      [`field.${field.checkbox}`]: "true",
      [`field.${field.many}`]: [option.a, option.b],
    });
    expect(await saved.text()).toContain("Gespeichert.");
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
      version: 2,
    });

    // Sending the form as it is changes nothing.
    await submit(path, formOf(await page(path), "Speichern"));
    expect((await read(task.id)).version).toBe(2);

    await api("PATCH", `/tasks/${task.id}`, {
      version: 2,
      title: "Über die API",
      customFields: { [field.number]: 0, [field.checkbox]: null },
    });
    await api("POST", `/tasks/${task.id}/claim`, {});
    const html = await page(path);
    expect(html).toContain("Über die API");
    expect(html).toContain("Übernommen von Agent");
    const now = formOf(html, "Speichern");
    expect(now).toContainEqual([`field.${field.number}`, "0"]);
    expect(now).toContainEqual([`field.${field.checkbox}`, ""]);
  });

  it("keeps what was entered when the task changed meanwhile", async () => {
    const task = await create({ title: "Konflikt" });
    const path = taskPath(task.id);
    const form = formOf(await page(path), "Speichern");
    await api("PATCH", `/tasks/${task.id}`, {
      version: 1,
      title: "Titel der API",
      priority: "urgent",
    });
    const entered = {
      title: "Mein Titel",
      description: "Meine Beschreibung",
      [`field.${field.number}`]: "8",
    };
    const refused = await (await submit(path, form, entered)).text();
    expect(refused).toContain("inzwischen geändert");
    expect(refused).toContain("Auch dort geändert: „Titel“.");
    expect(await read(task.id)).toMatchObject({
      title: "Titel der API",
      description: "",
      version: 2,
    });
    const again = formOf(refused, "Speichern");
    for (const pair of Object.entries(entered)) {
      expect(again).toContainEqual(pair);
    }
    // Saving once more takes over what was entered and only that.
    expect(await (await submit(path, again)).text()).toContain("Gespeichert.");
    expect(await read(task.id)).toMatchObject({
      title: "Mein Titel",
      description: "Meine Beschreibung",
      priority: "urgent",
      customFields: { [field.number]: 8 },
      version: 3,
    });
  });

  it("names what is not valid and keeps the rest", async () => {
    const task = await create({ title: "Prüfung" });
    const path = taskPath(task.id);
    const form = formOf(await page(path), "Speichern");
    for (const [entered, message] of [
      [{ "planned.time": "10:00" }, "„Geplant“ ist kein gültiger Termin"],
      [
        {
          "planned.date": "2027-01-31",
          "planned.time": "10:00",
          "planned.zone": "Nirgendwo",
        },
        "„Geplant“ ist kein gültiger Termin",
      ],
      [{ [`field.${field.number}`]: "viel" }, "„Aufwand“ ist nicht gültig"],
      [{ assignee: ids.reader }, "„Zuständig“ ist nicht gültig"],
      [{ status: "x" }, "„Status“ ist nicht gültig"],
    ] as const) {
      const html = await (
        await submit(path, form, { title: "Neu", ...entered })
      ).text();
      expect(html).toContain(message);
      expect(formOf(html, "Speichern")).toContainEqual(["title", "Neu"]);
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
    const html = await page(taskPath(task.id), "reader");
    expect(html).toContain("<h1>Auftrag</h1>");
    expect(html).toContain("<strong>fett</strong>");
    const body = html.replace(/<script[\s\S]*?<\/script>/g, "");
    expect(body).not.toContain("<img");
    expect(body).not.toContain("javascript:");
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
    expect(list).toContain("Nur lesen");
    expect(list).not.toContain("Erledigt: ");
    expect(list).not.toContain("Neue Aufgabe");
    expect((await get(newPath, "reader")).status).toBe(404);

    const save = formOf(await page(path), "Speichern");
    const check = formOf(await page(projectPath), "Erledigt: Nur lesen");
    const make = formOf(await page(newPath), "Aufgabe anlegen");
    const count = () =>
      psql(
        "postgres",
        `SELECT count(*) || ' ' || sum(version) FROM app.task WHERE workspace_id = '${ws.own}'`,
      );
    const before = count();
    for (const who of ["reader", "outsider"] as const) {
      await submit(path, save, { title: "X" }, who);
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
