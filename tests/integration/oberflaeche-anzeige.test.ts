import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Grouping, sorting and filters of the task list on the project page. Data is created and removed
// with SQL.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader", "mate", "foreign", "outside"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const other = randomUUID();
const section = { plan: randomUUID(), empty: randomUUID() };
const label = randomUUID();
const field = {
  text: randomUUID(),
  select: randomUUID(),
  person: randomUUID(),
};
const option = { old: randomUUID(), current: randomUUID() };
const path = `/workspaces/${ws}/projekte/${project}`;

type Task = {
  title: string;
  id: string;
  section?: string;
  status?: "open" | "done" | "discarded";
  priority?: string;
  assignee?: Name;
  deadline?: string;
};
const task = (title: string, rest: Omit<Task, "title" | "id"> = {}): Task => ({
  title,
  id: randomUUID(),
  ...rest,
});
const alpha = task("T-alpha", {
  section: section.plan,
  priority: "high",
  assignee: "editor",
  deadline: "2020-01-01",
});
const beta = task("T-beta", { section: section.plan, priority: "low" });
const gamma = task("T-gamma", { assignee: "mate" });
const done = task("T-done", { status: "done" });
const dropped = task("T-dropped", { status: "discarded" });
// Enough to need a second page, in two groups.
const many = Array.from({ length: 55 }, (_, i) =>
  task(`T-many-${i}`, { priority: "urgent" }),
);
const lots = Array.from({ length: 52 }, (_, i) =>
  task(`T-lots-${i}`, { priority: "medium" }),
);
const all = [alpha, beta, gamma, done, dropped, ...many, ...lots];

function insert(tasks: Task[]): string {
  return tasks
    .map(
      (t) => `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${t.id}', '${project}', '${ws}', ${t.section ? `'${t.section}'` : "NULL"}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, priority, assignee_id, deadline_date)
  SELECT task_id, '${ws}', '${t.title}',
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = '${t.status ?? "open"}' ORDER BY position LIMIT 1),
         '${t.priority ?? "none"}', ${t.assignee ? `'${ids[t.assignee]}'` : "NULL"},
         ${t.deadline ? `'${t.deadline}'` : "NULL"} FROM assigned;`,
    )
    .join("\n");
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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-anzeige-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Anzeige ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.editor}', ${role("member")}), ('${ws}', '${ids.reader}', ${role("member")}),
  ('${ws}', '${ids.mate}', ${role("member")}), ('${ws}', '${ids.outside}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Anzeige'), ('${other}', '${ws}', 'Andere');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws}', '${ids.mate}', ${role("project_editor")}),
  ('${other}', '${ws}', '${ids.outside}', ${role("project_editor")});
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section.plan}', '${ws}', '${project}', 'Planung', 1), ('${section.empty}', '${ws}', '${project}', 'Leer', 2);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${label}', '${ws}', 'Web', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type, archived) VALUES
  ('${field.text}', '${ws}', 'Notiz', 'text', true), ('${field.select}', '${ws}', 'Kanal', 'single_select', false),
  ('${field.person}', '${ws}', 'Freigabe', 'person', false);
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position, active) VALUES
  ('${option.old}', '${ws}', '${field.select}', 'Fax', 'red', 1, false),
  ('${option.current}', '${ws}', '${field.select}', 'Mail', 'red', 2, true);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws}', '${project}', '${field.text}', 'task', 1), ('${ws}', '${project}', '${field.select}', 'task', 2),
  ('${ws}', '${project}', '${field.person}', 'task', 3);
${insert(all)}
INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${beta.id}', '${label}', '${ws}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value, option_id) VALUES
  ('${ws}', '${field.text}', 'text', '${alpha.id}', 'alt', NULL),
  ('${ws}', '${field.select}', 'single_select', '${beta.id}', NULL, '${option.old}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, account_id) VALUES
  ('${ws}', '${field.person}', 'person', '${beta.id}', '${ids.outside}');
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${done.id}', '${other}', '${ws}');
UPDATE app.task SET assignee_id = '${ids.outside}' WHERE id = '${done.id}';`,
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

const get = (query: string, who: Name) =>
  fetch(new URL(`${path}${query}`, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
/** The page without its scripts, which repeat names that are not on screen. */
async function page(query = "", who: Name = "editor"): Promise<string> {
  const response = await get(query, who);
  expect(response.status, query).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}
const titles = (html: string) =>
  [...html.matchAll(/>(T-[^<]*)</g)].map(([, title]) => title);
/** Name and number of a heading, without its sign. */
const heading = (inner: string) =>
  inner
    .replace(/<span aria-hidden="true"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]*>/g, "");
/** Heading to the titles below it. */
const groups = (html: string) =>
  Object.fromEntries(
    html
      .split("<h3")
      .slice(1)
      .map((part) => [
        heading(part.match(/>([\s\S]*?)<\/h3>/)![1]!),
        titles(part),
      ]),
  );
/** Titles of the other tasks: without the bulk ones that fill the pages. */
const small = (query: string, who: Name = "editor") =>
  page(
    `?gruppe=keine&prioritaet=none&prioritaet=low&prioritaet=high&${query}`,
    who,
  ).then((html) => titles(html).sort());

describe("the display of the tasks", () => {
  it("groups by section by default, hides finished ones and keeps empty sections", async () => {
    const shown = groups(await page());
    expect(Object.keys(shown)).toEqual([
      "Planung 2",
      "Leer 0",
      "Ohne Abschnitt 108",
    ]);
    expect(shown["Planung 2"]).toEqual(["T-alpha", "T-beta"]);
    expect(await page()).not.toContain("T-done");
  });

  it("applies each filter of the address", async () => {
    const cases: [string, string[]][] = [
      ["zustaendig=ich", ["T-alpha"]],
      ["zustaendig=niemand", ["T-beta"]],
      ["zustaendig=" + ids.mate, ["T-gamma"]],
      ["etikett=" + label, ["T-beta"]],
      ["deadline=ueberfaellig", ["T-alpha"]],
      ["deadline=ohne", ["T-beta", "T-gamma"]],
      ["blockiert=nein", ["T-alpha", "T-beta", "T-gamma"]],
      ["inarbeit=ja", []],
      ["typ=ohne", ["T-alpha", "T-beta", "T-gamma"]],
      [
        "zeige=erledigt&zeige=verworfen",
        ["T-alpha", "T-beta", "T-done", "T-dropped", "T-gamma"],
      ],
    ];
    for (const [query, expected] of cases) {
      expect(await small(query), query).toEqual(expected);
    }
  });

  it("keeps a filter on an archived field or a deactivated option usable", async () => {
    expect(await small(`feld.${field.text}=alt`)).toEqual(["T-alpha"]);
    expect(await small(`feld.${field.select}=${option.old}`)).toEqual([
      "T-beta",
    ]);
    expect(await page(`?feld.${field.text}=alt`)).toContain(
      "Filter Notiz (archiviert): alt entfernen",
    );
  });

  it("sorts and groups as the address says", async () => {
    const html = await page(
      "?gruppe=keine&sortierung=prioritaet&richtung=ab&prioritaet=low&prioritaet=high",
    );
    expect(titles(html)).toEqual(["T-alpha", "T-beta"]);
    const byPriority = groups(
      await page("?gruppe=prioritaet&zustaendig=ich&zustaendig=niemand"),
    );
    expect(Object.keys(byPriority)).toEqual([
      "Dringend 55",
      "Hoch 1",
      "Mittel 52",
      "Niedrig 1",
    ]);
  });

  it("names people outside the project and filters by them", async () => {
    const shown = await page("?gruppe=zustaendig&zeige=erledigt");
    expect(groups(shown)["outside 1"]).toEqual(["T-done"]);
    expect(shown).not.toContain("Unbekannt");
    expect(
      await small(`zustaendig=${ids.outside}&zeige=erledigt`, "reader"),
    ).toEqual(["T-done"]);
    expect(await small(`feld.${field.person}=${ids.outside}`)).toEqual([
      "T-beta",
    ]);
  });

  it("ignores what is invalid or unknown", async () => {
    expect(
      await small(
        `status=${randomUUID()}&sortierung=x&deadline=morgen&feld.${randomUUID()}=1`,
      ),
    ).toEqual(["T-alpha", "T-beta", "T-gamma"]);
    expect(Object.keys(groups(await page("?gruppe=x")))).toContain("Planung 2");
    // A status would have left tasks out, so it is told.
    const said = "Beim Öffnen übergangen";
    expect(await page(`?status=${randomUUID()}`)).toContain(said);
    expect(await page("")).not.toContain(said);
  });

  it("loads more for each group on its own", async () => {
    const query = "?gruppe=prioritaet";
    const size = async (more: string) => {
      const shown = groups(await page(`${query}${more}`));
      return [shown["Dringend 55"]!.length, shown["Mittel 52"]!.length];
    };
    expect(await size("")).toEqual([50, 50]);
    expect(await size("&mehr=urgent")).toEqual([55, 50]);
    expect(await size("&mehr=urgent&mehr=medium")).toEqual([55, 52]);
    expect(await size("&mehr=medium&mehr=medium&mehr=x")).toEqual([50, 52]);
    const first = await page(query);
    expect(first).toContain(`href="${path}?mehr=urgent&amp;gruppe=prioritaet"`);
    expect(await page(`${query}&mehr=urgent&mehr=medium`)).not.toContain(
      "Weitere Aufgaben laden",
    );
  });

  it("shows readers the same, without a time of the last change", async () => {
    const query = "?gruppe=keine&sortierung=geaendert&prioritaet=high";
    const html = await page(query, "reader");
    expect(titles(html)).toEqual(["T-alpha"]);
    expect(html).not.toMatch(/\d\d:\d\d|\d{4}-\d\d-\d\dT/);
    expect(await small(`zustaendig=${ids.mate}`, "reader")).toEqual([
      "T-gamma",
    ]);
  });

  it("does not exist for a foreign account", async () => {
    expect((await get("?mehr=ohne", "foreign")).status).toBe(404);
  });
});
