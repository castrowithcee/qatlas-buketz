import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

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
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-liste-${run}@qatlas-one.test', true)`).join(",")};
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

/** What the list sends for a new task in the first section. */
const quickAdd = async (): Promise<Fields> => [
  ...hidden(await page(), "data-new-task"),
  ["section", section],
];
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
    // The filter menu names the field too; only the mark of a row counts.
    expect(html).not.toContain('data-tip="Blockiert');
    expect(html).not.toContain("Übernommen von");
  });
});

describe("a new task", () => {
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

  it("creates nothing without a required field that has no default", async () => {
    const before = count();
    const html = await submit(await quickAdd(), { title: "Ohne Kunde" });
    expect(html).toContain("ist ein Pflichtfeld");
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

/** The form that carries every change of the order. */
const arrangeForm = async () => hidden(await page(), "data-arrange");
const arrange = async (
  entered: Record<string, string>,
  form?: Fields,
  who?: Name,
) => submit(form ?? (await arrangeForm()), entered, who);
const sections = () =>
  psql(
    "postgres",
    `SELECT string_agg(name, ',' ORDER BY position, id) FROM app.project_section WHERE project_id = '${project}'`,
  );
const sectionOf = (name: string) => {
  const [id, version] = psql(
    "postgres",
    `SELECT id || ' ' || version FROM app.project_section WHERE project_id = '${project}' AND name = '${name}'`,
  ).split(" ");
  return { sectionId: id!, version: version! };
};
async function createSection(name: string) {
  expect(await arrange({ intent: "create-section", name })).toContain(
    `Abschnitt „${name}“ angelegt.`,
  );
  return sectionOf(name).sectionId;
}
/** A task at the end of the section, null for none. */
function addTask(title: string, into: string | null) {
  const id = randomUUID();
  const out = psqlSession(
    "postgres",
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${id}', '${project}', '${ws}', ${into ? `'${into}'` : "NULL"}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', '${title}',
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' ORDER BY position LIMIT 1)
    FROM assigned;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const titlesIn = (into: string | null) =>
  psql(
    "postgres",
    `SELECT string_agg(t.title, ',' ORDER BY tp.position, tp.task_id)
       FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id
      WHERE tp.project_id = '${project}' AND t.title LIKE 'M-%'
        AND tp.section_id IS NOT DISTINCT FROM ${into ? `'${into}'` : "NULL"}::uuid`,
  );
async function moveOf(taskId: string, into: string | null, after: string) {
  const version = psql(
    "postgres",
    `SELECT version FROM app.task_project WHERE task_id = '${taskId}' AND project_id = '${project}'`,
  );
  return {
    intent: "move-task",
    taskId,
    version,
    section: into ?? "ohne",
    after,
  };
}

// Sections and tasks of these cases carry their own names, so that each run starts afresh.
describe("the sections of the list", () => {
  it("are not created without a name", async () => {
    const before = sections();
    for (const name of [" ", "x".repeat(101)]) {
      expect(await arrange({ intent: "create-section", name })).toContain(
        "Der Name fehlt oder ist zu lang.",
      );
    }
    expect(sections()).toBe(before);
  });

  it("are created, renamed, moved and removed, and their tasks stay", async () => {
    const tag = randomBytes(3).toString("hex");
    const first = await createSection(`A-${tag}`);
    await createSection(`B-${tag}`);
    expect(sections()).toContain(`A-${tag},B-${tag}`);

    const old = sectionOf(`A-${tag}`);
    expect(
      await arrange({ intent: "rename-section", ...old, name: `C-${tag}` }),
    ).toContain("umbenannt");
    expect(
      await arrange({ intent: "rename-section", ...old, name: `D-${tag}` }),
    ).toContain("inzwischen geändert");
    expect(sections()).toContain(`C-${tag},B-${tag}`);

    await arrange({
      intent: "move-section",
      ...sectionOf(`C-${tag}`),
      after: sectionOf(`B-${tag}`).sectionId,
    });
    expect(sections()).toContain(`B-${tag},C-${tag}`);

    const kept = addTask(`K-${tag}`, first);
    expect(
      await arrange({ intent: "remove-section", ...sectionOf(`C-${tag}`) }),
    ).toContain("Abschnitt entfernt.");
    expect(sections()).not.toContain(`C-${tag}`);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.task_project WHERE task_id = '${kept}' AND section_id IS NULL`,
      ),
    ).toBe("1");
    await arrange({ intent: "remove-section", ...sectionOf(`B-${tag}`) });
  });
});

describe("moving a task", () => {
  it("places it within and between sections, and refuses an old version", async () => {
    const tag = randomBytes(3).toString("hex");
    const from = await createSection(`E-${tag}`);
    const to = await createSection(`F-${tag}`);
    const one = addTask("M-1", from);
    const two = addTask("M-2", from);
    const three = addTask("M-3", from);

    await arrange(await moveOf(three, from, "start"));
    expect(titlesIn(from)).toBe("M-3,M-1,M-2");
    await arrange(await moveOf(three, from, one));
    expect(titlesIn(from)).toBe("M-1,M-3,M-2");

    await arrange(await moveOf(one, to, "end"));
    await arrange(await moveOf(two, to, "start"));
    expect(titlesIn(to)).toBe("M-2,M-1");
    await arrange(await moveOf(three, null, "end"));
    expect(titlesIn(null)).toBe("M-3");

    const form = await arrangeForm();
    const stale = await moveOf(one, to, "start");
    await arrange(stale, form);
    expect(titlesIn(to)).toBe("M-1,M-2");
    const html = await arrange({ ...stale, section: from }, form);
    expect(html).toContain("inzwischen verschoben");
    expect(titlesIn(to)).toBe("M-1,M-2");

    for (const name of [`E-${tag}`, `F-${tag}`]) {
      await arrange({ intent: "remove-section", ...sectionOf(name) });
    }
  });
});

describe("readers and commenters", () => {
  it("cannot change sections or the order, and the actions refuse them", async () => {
    const form = await arrangeForm();
    const own = sectionOf("Planung");
    const move = await moveOf(existing, null, "end");
    const state = () =>
      psql(
        "postgres",
        `SELECT concat_ws('|',
          (SELECT string_agg(name || version, ',' ORDER BY position) FROM app.project_section WHERE project_id = '${project}'),
          (SELECT string_agg(concat_ws(' ', task_id, section_id, position), ',' ORDER BY task_id) FROM app.task_project WHERE project_id = '${project}'))`,
      );
    const before = state();
    const newSection = />Abschnitt<\/button>/;
    expect(await page()).toMatch(newSection);
    for (const who of ["reader", "commenter"] as const) {
      const html = await page(who);
      expect(html).not.toContain("data-arrange");
      expect(html).not.toContain("data-drag-item");
      expect(html).not.toContain("Aktionen für Vorhanden");
      expect(html).not.toMatch(newSection);
      expect(html).not.toContain("Abschnitt Planung bearbeiten");
      const attempts: Record<string, string>[] = [
        move,
        { intent: "create-section", name: "Verboten" },
        { intent: "rename-section", ...own, name: "Verboten" },
        { intent: "remove-section", ...own },
      ];
      for (const entered of attempts) {
        expect(visible(await arrange(entered, form, who))).not.toContain(
          "verschoben.",
        );
      }
    }
    expect(state()).toBe(before);
  });

  it("see no controls, and the actions refuse them", async () => {
    const add = await quickAdd();
    const check = hidden(await page(), "Erledigt: Vorhanden");
    const before = count();
    for (const who of ["reader", "commenter"] as const) {
      const html = await page(who);
      expect(html).toContain("Vorhanden");
      expect(html).not.toContain('role="checkbox"');
      expect(html).not.toContain('name="title"');
      expect(html).not.toContain('/aufgaben/neu"');
      expect(html).not.toContain("Aufgabe hinzufügen");
      expect(html).not.toContain("data-new-task");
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
