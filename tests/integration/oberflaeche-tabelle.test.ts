import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
const list = `/workspaces/${ws}/projekte/${project}`;
const table = `${list}/tabelle`;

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
      `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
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
  ) =>
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${id}', '${project}', '${ws}', ${into ? `'${into}'` : "NULL"}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, priority)
  SELECT task_id, '${ws}', '${title}', '${state}', '${priority}' FROM assigned;`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-tabelle-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Tabelle ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Tabelle');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section}', '${ws}', '${project}', 'Planung', 1);
INSERT INTO app.task_status (id, workspace_id, name, position, category) VALUES
  ('${status.open}', '${ws}', 'T-Neu', 101, 'open'),
  ('${status.done}', '${ws}', 'T-Fertig', 102, 'done');
INSERT INTO app.field_definition (id, workspace_id, name, type, archived) VALUES
  ('${field.number}', '${ws}', 'Aufwand', 'number', false),
  ('${field.check}', '${ws}', 'Freigabe', 'checkbox', false),
  ('${field.old}', '${ws}', 'Notiz', 'text', true);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ${Object.values(field)
    .map((id, index) => `('${ws}', '${project}', '${id}', 'task', ${index})`)
    .join(",")};
${add(task.high, `hoch-${run}`, "high", section)}
${add(task.low, `tief-${run}`, "low", null)}
${add(task.done, `fertig-${run}`, "none", null, status.done)}
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, number_value) VALUES
  ('${ws}', '${field.number}', 'number', '${task.high}', 0);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, boolean_value) VALUES
  ('${ws}', '${field.check}', 'checkbox', '${task.high}', false);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value) VALUES
  ('${ws}', '${field.old}', 'text', '${task.high}', 'alt-${run}');`,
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
    // No keep-alive, see zugriff-konten.test.ts.
    headers: { Cookie: cookies[who], Connection: "close" },
    redirect: "manual",
  });
  expect(response.status, path).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}
const textOf = (html: string) => html.replace(/<[^>]*>/g, "");
const headers = (html: string) =>
  [...html.matchAll(/<th[^>]*scope="col"[^>]*>([\s\S]*?)<\/th>/g)].map(
    ([, inner]) => textOf(inner!),
  );
const groupHeads = (html: string) =>
  [...html.matchAll(/<th[^>]*scope="rowgroup"[^>]*>([\s\S]*?)<\/th>/g)].map(
    ([, inner]) => textOf(inner!),
  );
/** The cells of the row of a task, beside its title. */
const cells = (html: string, id: string) => {
  const row = html
    .split("<tr")
    .find((part) => part.includes(`/aufgaben/${id}"`))!;
  return [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, inner]) =>
    textOf(inner!),
  );
};
const custom = (id: string) => `feld.${id}`;
const query = (...columns: string[]) =>
  columns.map((column) => `felder=${column}`).join("&");

describe("the table", () => {
  it("shows all details and active fields by default", async () => {
    expect(headers(await page())).toEqual([
      "Titel",
      "Status",
      "Zuständige Person",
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
    const html = await page(`${table}?${chosen}&sortierung=nichts`);
    expect(headers(html)).toEqual([
      "Titel",
      "Notiz (archiviert)",
      "Aufwand",
      "Priorität",
    ]);
    expect(cells(html, task.high)).toEqual([`alt-${run}`, "0", "Hoch"]);
    // The choice goes along to the other views.
    expect(html).toContain(
      `href="${list}?${query(custom(field.old), custom(field.number), "prioritaet").replaceAll("&", "&amp;")}"`,
    );
    expect(headers(await page(`${table}?felder=quatsch`))).toHaveLength(10);
    expect(headers(await page(`${table}?felder=`))).toEqual(["Titel"]);
  });

  it("tells empty, 0 and Nein apart, also for a reader", async () => {
    const chosen = query(custom(field.number), custom(field.check));
    for (const who of ["editor", "reader"] as const) {
      const html = await page(`${table}?${chosen}`, who);
      expect(cells(html, task.high)).toEqual(["0", "Nein"]);
      expect(cells(html, task.low)).toEqual(["–Ohne Wert", "–Ohne Wert"]);
      expect(html).toContain(`href="${list}/aufgaben/${task.low}"`);
    }
  });

  it("sorts by the heading of a column", async () => {
    const base = `${table}?gruppe=keine&felder=prioritaet&felder=status`;
    const order = (html: string) =>
      [task.high, task.low].sort((a, b) => html.indexOf(a) - html.indexOf(b));
    const plain = await page(base);
    expect(plain).not.toContain("aria-sort");
    expect(plain).toContain(
      `href="${table}?gruppe=keine&amp;sortierung=prioritaet&amp;felder=prioritaet&amp;felder=status"`,
    );
    const up = await page(`${base}&sortierung=prioritaet`);
    expect(up).toContain('aria-sort="ascending"');
    expect(order(up)).toEqual([task.low, task.high]);
    const down = await page(`${base}&sortierung=prioritaet&richtung=ab`);
    expect(down).toContain('aria-sort="descending"');
    expect(order(down)).toEqual([task.high, task.low]);
  });

  it("filters and groups like the list", async () => {
    const html = await page();
    expect(groupHeads(html)).toEqual(["Planung (1)", "Ohne Abschnitt (1)"]);
    expect(html).not.toContain(`fertig-${run}`);
    expect(await page(`${table}?zeige=erledigt`)).toContain(`fertig-${run}`);
    const filtered = await page(`${table}?prioritaet=high&gruppe=prioritaet`);
    expect(groupHeads(filtered)).toEqual(["Hoch (1)"]);
    expect(filtered).toContain(`hoch-${run}`);
    expect(filtered).not.toContain(`tief-${run}`);
    expect(groupHeads(await page(`${table}?gruppe=keine`))).toEqual([]);
  });
});
