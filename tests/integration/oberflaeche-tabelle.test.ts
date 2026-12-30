import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callAction, postForm, valueFormOf } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The table of a project. Data is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const section = randomUUID();
const status = { open: randomUUID(), done: randomUUID() };
const field = {
  number: randomUUID(),
  check: randomUUID(),
  old: randomUUID(),
};
const task = { high: randomUUID(), low: randomUUID(), done: randomUUID() };
/** A second project, whose task is changed in the table. */
const other = randomUUID();
const edited = randomUUID();
const option = { a: randomUUID(), b: randomUUID(), m: randomUUID() };
const kinds = {
  text: randomUUID(),
  number: randomUUID(),
  date: randomUUID(),
  checkbox: randomUUID(),
  single_select: randomUUID(),
  multi_select: randomUUID(),
  person: randomUUID(),
};
const list = `/workspaces/${ws}/projekte/${project}`;
const table = `${list}?darstellung=tabelle`;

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
  const add = (
    id: string,
    title: string,
    priority: string,
    into: string | null,
    state = status.open,
    within = project,
  ) =>
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${id}', '${within}', '${ws}', ${into ? `'${into}'` : "NULL"}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, priority)
  SELECT task_id, '${ws}', '${title}', '${state}', '${priority}' FROM assigned;`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-tabelle-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Tabelle ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws}', 'Tabelle'), ('${other}', '${ws}', 'Ändern');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${other}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${other}', '${ws}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section}', '${ws}', '${project}', 'Planung', 1);
INSERT INTO app.task_status (id, workspace_id, name, position, category) VALUES
  ('${status.open}', '${ws}', 'T-Neu', 101, 'open'),
  ('${status.done}', '${ws}', 'T-Fertig', 102, 'done');
INSERT INTO app.field_definition (id, workspace_id, name, type, archived) VALUES
  ('${field.number}', '${ws}', 'Aufwand', 'number', false),
  ('${field.check}', '${ws}', 'Freigabe', 'checkbox', false),
  ('${field.old}', '${ws}', 'Notiz', 'text', true),
  ${Object.entries(kinds)
    .map(([type, id]) => `('${id}', '${ws}', 'F-${type}', '${type}', false)`)
    .join(",")};
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
  ('${option.a}', '${ws}', '${kinds.multi_select}', 'Alpha', 'red', 1),
  ('${option.b}', '${ws}', '${kinds.multi_select}', 'Beta', 'red', 2),
  ('${option.m}', '${ws}', '${kinds.single_select}', 'Mail', 'red', 1);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ${Object.values(field)
    .map((id, index) => `('${ws}', '${project}', '${id}', 'task', ${index})`)
    .join(",")},
  ${[...Object.values(kinds), field.old]
    .map((id, index) => `('${ws}', '${other}', '${id}', 'task', ${index})`)
    .join(",")};
${add(task.high, `hoch-${run}`, "high", section)}
${add(task.low, `tief-${run}`, "low", null)}
${add(task.done, `fertig-${run}`, "none", null, status.done)}
${add(edited, `offen-${run}`, "none", null, status.open, other)}
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, number_value) VALUES
  ('${ws}', '${field.number}', 'number', '${task.high}', 0);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, boolean_value) VALUES
  ('${ws}', '${field.check}', 'checkbox', '${task.high}', false);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value) VALUES
  ('${ws}', '${field.old}', 'text', '${task.high}', 'alt-${run}'),
  ('${ws}', '${field.old}', 'text', '${edited}', 'fest-${run}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws}'`);
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")})`,
  );
});

async function page(path = table, who: Name = "editor"): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  expect(response.status, path).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}
const textOf = (html: string) => html.replace(/<[^>]*>/g, "");
const headers = (html: string) =>
  [...html.matchAll(/<th[^>]*data-column="[^"]*"[^>]*>/g)].map(
    ([tag]) => tag.match(/aria-label="([^"]*)"/)![1]!,
  );
const groupHeads = (html: string) =>
  [...html.matchAll(/<th[^>]*scope="rowgroup"[^>]*>([\s\S]*?)<\/th>/g)].map(
    ([, inner]) => textOf(inner!),
  );
/** The cells of the row of a task, between its title and its menu. */
const cells = (html: string, id: string) => {
  const row = html
    .split("<tr")
    .find((part) => part.includes(`/aufgaben/${id}"`))!;
  return [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)]
    .slice(0, -1)
    .map(([, inner]) => textOf(inner!));
};
const custom = (id: string) => `feld.${id}`;
const query = (...columns: string[]) =>
  columns.map((column) => `felder=${column}`).join("&");

describe("the table", () => {
  it("shows all details and active fields by default", async () => {
    expect(headers(await page())).toEqual([
      "Aufgabe",
      "Status",
      "Zuständig",
      "Priorität",
      "Typ",
      "Etiketten",
      "Termin",
      "Deadline",
      "Aufwand",
      "Freigabe",
    ]);
  });

  it("takes columns and their order from the address and ignores the rest", async () => {
    const chosen = query(
      custom(field.old),
      custom(field.number),
      "gibtsnicht",
      "prioritaet",
      custom(randomUUID()),
    );
    const html = await page(`${table}&${chosen}&sortierung=nichts`);
    expect(headers(html)).toEqual([
      "Aufgabe",
      "Notiz (archiviert)",
      "Aufwand",
      "Priorität",
    ]);
    expect(cells(html, task.high)).toEqual([`alt-${run}`, "0", "Hoch"]);
    expect(headers(await page(`${table}&felder=quatsch`))).toHaveLength(10);
    expect(headers(await page(`${table}&felder=`))).toEqual(["Aufgabe"]);
  });

  it("tells empty, 0 and Nein apart, also for a reader", async () => {
    const chosen = query(custom(field.number), custom(field.check));
    for (const who of ["editor", "reader"] as const) {
      const html = await page(`${table}&${chosen}`, who);
      expect(cells(html, task.high)).toEqual(["0", "Nein"]);
      expect(cells(html, task.low)).toEqual(["–Ohne Wert", "–Ohne Wert"]);
      expect(html).toContain(`href="${list}/aufgaben/${task.low}"`);
    }
  });

  it("says in the heading what it is sorted by", async () => {
    const base = `${table}&gruppe=keine&felder=prioritaet&felder=status`;
    const order = (html: string) =>
      [task.high, task.low].sort((a, b) => html.indexOf(a) - html.indexOf(b));
    expect(await page(base)).not.toContain("aria-sort");
    const up = await page(`${base}&sortierung=prioritaet`);
    expect(up).toContain('aria-sort="ascending"');
    expect(order(up)).toEqual([task.low, task.high]);
    const down = await page(`${base}&sortierung=prioritaet&richtung=ab`);
    expect(down).toContain('aria-sort="descending"');
    expect(order(down)).toEqual([task.high, task.low]);
  });

  it("filters and groups like the list", async () => {
    const html = await page();
    expect(groupHeads(html)).toEqual(["Planung 1", "Ohne Abschnitt 1"]);
    expect(html).not.toContain(`fertig-${run}`);
    expect(await page(`${table}&zeige=erledigt`)).toContain(`fertig-${run}`);
    const filtered = await page(`${table}&prioritaet=high&gruppe=prioritaet`);
    expect(groupHeads(filtered)).toEqual(["Hoch 1"]);
    expect(filtered).toContain(`hoch-${run}`);
    expect(filtered).not.toContain(`tief-${run}`);
    expect(groupHeads(await page(`${table}&gruppe=keine`))).toEqual([]);
  });

  it("takes widths from the address, and offers the fields to nobody else", async () => {
    const html = await page(
      `${table}&felder=status&breite=status:208&breite=status:7&breite=x:99`,
    );
    expect(html).toMatch(/data-column="status"[^>]*style="--width:13rem"/);
    // Only who manages them gets to the fields.
    expect(await page()).not.toContain("Feld bearbeiten");
  });

  it("adds tasks in its groups, but not for a reader", async () => {
    const add = "Aufgabe hinzufügen: Planung";
    expect(await page()).toContain(add);
    expect(await page(table, "reader")).not.toContain(add);
  });
});

describe("changing values in the table", () => {
  const project = `/workspaces/${ws}/projekte/${other}`;
  const path = `${project}?darstellung=tabelle`;
  /** The form of one value, as the task shows it now. */
  const form = async (control: string) =>
    valueFormOf(await page(`${project}/aufgaben/${edited}`), control);
  const shown = async (column: string) =>
    cells(await page(`${path}&felder=${column}`), edited)[0];

  it("offers an input for each value that can be changed, and none to a reader", async () => {
    const all = query(
      "status",
      ...Object.values({ ...kinds, old: field.old }).map(custom),
    );
    const buttons = (html: string) =>
      [...html.matchAll(/<button[^>]*data-cell="[^":]*:([^"]*)"/g)].map(
        ([, column]) => column,
      );
    expect(buttons(await page(`${path}&${all}`))).toEqual([
      "status",
      ...Object.values(kinds).map(custom),
    ]);
    const read = await page(`${path}&${all}`, "reader");
    expect(buttons(read)).toEqual([]);
    expect(cells(read, edited).at(-1)).toBe(`fest-${run}`);
  });

  it("changes and empties every type of field", async () => {
    const values: Record<keyof typeof kinds, [string | string[], string]> = {
      text: ["Zeile", "Zeile"],
      number: ["0", "0"],
      date: ["2027-03-04", "04.03.2027"],
      checkbox: ["false", "Nein"],
      single_select: [option.m, "Mail"],
      multi_select: [[option.a, option.b], "Alpha, Beta"],
      person: [ids.reader, "reader"],
    };
    for (const [type, [value, text]] of Object.entries(values)) {
      const id = kinds[type as keyof typeof kinds];
      const name = `field.${id}`;
      const send = async (entered: string | string[]) => {
        const answer = await postForm(
          `${path}&felder=${custom(id)}`,
          cookies.editor,
          await form(name),
          { [name]: entered },
        );
        expect(answer.status, type).toBe(200);
        return cells(await answer.text(), edited);
      };
      expect((await send(value))[0], type).toContain(text);
      expect(await send([]), type).toEqual(["–Ohne Wert"]);
    }
  });

  it("answers with both values when somebody changed the same one in between", async () => {
    const name = `field.${kinds.number}`;
    const [mine, theirs, elsewhere] = [
      await form(name),
      await form(name),
      await form("priority"),
    ];
    const send = (fields: typeof mine, entered: Record<string, string>) =>
      callAction(path, cookies.editor, fields, entered);
    // Another value of the task is no conflict.
    expect(await send(elsewhere, { priority: "high" })).toContain(
      '"status":"saved"',
    );
    expect(await send(theirs, { [name]: "8" })).toContain('"status":"saved"');
    const refused = await send(mine, { [name]: "9" });
    expect(refused).toContain('"status":"refused"');
    expect(refused).toContain("wurde inzwischen geändert");
    expect(refused).toContain(`"entered":{"${name}":["9"]}`);
    expect(refused).toContain(`"current":{"${name}":["8"]}`);
    expect(await shown(custom(kinds.number))).toBe("8");
    // The choice for the own value is based on the other one.
    expect(
      await send(mine, { [name]: "9", base: `{"${name}":["8"]}` }),
    ).toContain('"status":"saved"');
    expect(await shown(custom(kinds.number))).toBe("9");
  });

  it("refuses a value that is not valid, an archived field and a reader", async () => {
    const name = `field.${kinds.person}`;
    const fields = await form(name);
    const old = `field.${field.old}`;
    const invalid = await callAction(path, cookies.editor, fields, {
      [name]: randomUUID(),
    });
    expect(invalid).toContain("ist nicht gültig");
    const archived = await callAction(path, cookies.editor, fields, {
      control: old,
      [old]: "X",
    });
    expect(archived).toContain("lässt sich nicht mehr ändern");
    const reader = await callAction(path, cookies.reader, fields, {
      [name]: ids.editor,
    });
    expect(reader).toContain("fehlt dir die Berechtigung");
    expect(await shown(custom(kinds.person))).toBe("–Ohne Wert");
    expect(await shown(custom(field.old))).toBe(`fest-${run}`);
  });
});
