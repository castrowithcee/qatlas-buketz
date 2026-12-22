import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Rows, quick add and status change of the task list, sent as a browser without JavaScript does.
// Data is created and removed with SQL.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const names = ["editor", "mate", "reader", "commenter"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const section = randomUUID();
const field = { asked: randomUUID(), preset: randomUUID() };
const label = randomUUID();
const existing = randomUUID();
const path = `/workspaces/${ws}/projekte/${project}`;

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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-liste-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Liste ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Liste');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.mate}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws}', '${ids.commenter}', ${role("project_commenter")});
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section}', '${ws}', '${project}', 'Planung', 1);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${label}', '${ws}', 'Web', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${field.asked}', '${ws}', 'Kunde', 'text'), ('${field.preset}', '${ws}', 'Aufwand', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required, default_value) VALUES
  ('${ws}', '${project}', '${field.asked}', 'task', 1, true, NULL),
  ('${ws}', '${project}', '${field.preset}', 'task', 2, true, '3');
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${existing}', '${project}', '${ws}', '${section}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, priority, assignee_id, deadline_date)
  SELECT task_id, '${ws}', 'Vorhanden',
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' ORDER BY position LIMIT 1),
         'high', '${ids.mate}', '2020-01-01' FROM assigned;
INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${existing}', '${label}', '${ws}');`,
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

async function page(who: Name = "editor"): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  expect(response.status).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}

type Fields = [string, string][];
const attribute = (tag: string, name: string) =>
  (tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
/** The hidden inputs, server action reference included, of the form that holds the marker. */
function hidden(html: string, marker: string): Fields {
  const form = html
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => candidate.includes(marker));
  if (!form) throw new Error(`no form with ${marker}`);
  return (form.match(/<input[^>]*type="hidden"[^>]*>/g) ?? []).map((tag) => [
    attribute(tag, "name"),
    attribute(tag, "value"),
  ]);
}

async function submit(
  form: Fields,
  entered: Record<string, string>,
  who: Name = "editor",
): Promise<string> {
  const body = new FormData();
  for (const [name, value] of form) {
    if (!(name in entered)) body.append(name, value);
  }
  for (const [name, value] of Object.entries(entered)) body.append(name, value);
  const response = await fetch(new URL(path, baseUrl), {
    method: "POST",
    headers: { Origin: origin, Cookie: cookies[who] },
    body,
    redirect: "manual",
  });
  return response.text();
}

/** The quick add of the first section. */
const quickAdd = async () => hidden(await page(), `value="${section}"`);
const stored = (title: string) =>
  psql(
    "postgres",
    `SELECT concat_ws('|', tp.section_id, t.assignee_id, t.priority, t.deadline_date,
            (SELECT string_agg(COALESCE(v.text_value, v.number_value::text), ',' ORDER BY v.number_value NULLS FIRST)
               FROM app.field_value v WHERE v.task_id = t.id))
       FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
      WHERE t.workspace_id = '${ws}' AND t.title = '${title}'`,
  );
const count = () =>
  psql(
    "postgres",
    `SELECT count(*) || ' ' || sum(version) FROM app.task WHERE workspace_id = '${ws}'`,
  );

describe("a row of the list", () => {
  it("shows what the task has", async () => {
    const html = await page("reader");
    for (const text of [
      "Deadline: 01.01.2020, überfällig",
      "Priorität: Hoch",
      "Zuständig: mate",
      ">Web<",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Blockiert<");
    expect(html).not.toContain("Übernommen von");
  });
});

describe("the quick add", () => {
  it("creates a task in the section, with what was chosen and the defaults", async () => {
    const html = await submit(await quickAdd(), {
      title: "Schnell",
      assignee: ids.mate,
      priority: "low",
      "deadline.date": "2027-05-01",
      [`field.${field.asked}`]: "ACME",
    });
    expect(html).toContain("„Schnell“ angelegt.");
    expect(stored("Schnell")).toBe(
      `${section}|${ids.mate}|low|2027-05-01|ACME,3`,
    );
  });

  it("asks for a required field without a default and keeps the title", async () => {
    const before = count();
    const html = await submit(await quickAdd(), { title: "Ohne Kunde" });
    expect(html).toContain("ist ein Pflichtfeld");
    expect(html).toContain('value="Ohne Kunde"');
    expect(count()).toBe(before);
  });

  it("creates nothing for a section that is gone", async () => {
    const before = count();
    const html = await submit(await quickAdd(), {
      title: "Verwaist",
      section: randomUUID(),
      [`field.${field.asked}`]: "ACME",
    });
    expect(html).toContain("Diesen Abschnitt gibt es nicht mehr");
    expect(count()).toBe(before);
  });
});

describe("changing the status from the row", () => {
  it("takes any active status and reports a conflict", async () => {
    const discarded = psql(
      "postgres",
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'discarded' AND active
        ORDER BY position LIMIT 1`,
    );
    // The status menu sends what the checkbox sends, with another status.
    const form = hidden(await page(), "Erledigt: Vorhanden");
    psql(
      "postgres",
      `UPDATE app.task SET title = 'Vorhanden', priority = 'urgent' WHERE id = '${existing}'`,
    );
    expect(await submit(form, { status: discarded })).toContain(
      "inzwischen geändert",
    );
    await submit(hidden(await page(), "Erledigt: Vorhanden"), {
      status: discarded,
    });
    expect(
      psql(
        "postgres",
        `SELECT status_id FROM app.task WHERE id = '${existing}'`,
      ),
    ).toBe(discarded);
    psql(
      "postgres",
      `UPDATE app.task SET status_id = (SELECT id FROM app.task_status
         WHERE workspace_id = '${ws}' AND category = 'open' ORDER BY position LIMIT 1)
        WHERE id = '${existing}'`,
    );
  });
});

describe("readers and commenters", () => {
  it("see no controls, and the actions refuse them", async () => {
    const add = await quickAdd();
    const check = hidden(await page(), "Erledigt: Vorhanden");
    const before = count();
    for (const who of ["reader", "commenter"] as const) {
      const html = await page(who);
      expect(html).toContain("Vorhanden");
      expect(html).not.toContain('role="checkbox"');
      expect(html).not.toContain('name="title"');
      expect(html).not.toContain("Neue Aufgabe");
      expect(html).not.toContain("Aufgabe hinzufügen");
      expect(html).not.toContain("Status von");
      await submit(
        add,
        { title: "Verboten", [`field.${field.asked}`]: "x" },
        who,
      );
      await submit(check, {}, who);
    }
    expect(count()).toBe(before);
  });
});
