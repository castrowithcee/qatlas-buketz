import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm, type Entered, type Fields } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The board of a project, with moves and new tasks sent as a browser without JavaScript does. Data
// is created and removed with SQL; every case works on tasks of its own.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader", "commenter"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const other = randomUUID();
const section = { plan: randomUUID(), build: randomUUID() };
const status = {
  open: randomUUID(),
  next: randomUUID(),
  old: randomUUID(),
  empty: randomUUID(),
  done: randomUUID(),
};
const list = `/workspaces/${ws}/projekte/${project}`;
const board = `${list}?darstellung=kanban`;
const bySection = `${board}&spalten=abschnitt`;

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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-board-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Board ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws}', 'Board'), ('${other}', '${ws}', 'Anderes');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${other}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws}', '${ids.commenter}', ${role("project_commenter")});
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section.plan}', '${ws}', '${project}', 'Planung', 1),
  ('${section.build}', '${ws}', '${project}', 'Umsetzung', 2);
INSERT INTO app.task_status (id, workspace_id, name, position, category, active) VALUES
  ('${status.open}', '${ws}', 'B-Neu', 101, 'open', true),
  ('${status.next}', '${ws}', 'B-Weiter', 102, 'open', true),
  ('${status.old}', '${ws}', 'B-Alt', 103, 'open', false),
  ('${status.empty}', '${ws}', 'B-Leer', 104, 'open', false),
  ('${status.done}', '${ws}', 'B-Fertig', 105, 'done', true);`,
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

const tag = () => randomBytes(3).toString("hex");
type Made = {
  into?: string;
  status?: string;
  priority?: string;
  project?: string;
};
const insert = (id: string, title: string, made: Made) =>
  `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${id}', '${made.project ?? project}', '${ws}', ${made.into ? `'${made.into}'` : "NULL"}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, priority)
  SELECT task_id, '${ws}', '${title}', '${made.status ?? status.open}', '${made.priority ?? "none"}' FROM assigned;`;
function addTask(title: string, made: Made = {}) {
  const id = randomUUID();
  expect(psqlSession("postgres", insert(id, title, made))).not.toContain(
    "ERROR",
  );
  return id;
}
const removeTasks = (...tasks: string[]) =>
  psql(
    "postgres",
    `DELETE FROM app.task WHERE id IN (${tasks.map((id) => `'${id}'`).join(",")})`,
  );
const versionOf = (id: string) =>
  psql("postgres", `SELECT version FROM app.task WHERE id = '${id}'`);
const placementOf = (id: string) =>
  psql(
    "postgres",
    `SELECT version FROM app.task_project WHERE task_id = '${id}' AND project_id = '${project}'`,
  );
const statusOf = (id: string) =>
  psql("postgres", `SELECT status_id FROM app.task WHERE id = '${id}'`);
/** Titles in the section, in the order of the project. */
const titlesIn = (into: string | null, marker: string) =>
  psql(
    "postgres",
    `SELECT string_agg(t.title, ',' ORDER BY tp.position, tp.task_id)
       FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id
      WHERE tp.project_id = '${project}' AND t.title LIKE '%${marker}'
        AND tp.section_id IS NOT DISTINCT FROM ${into ? `'${into}'` : "NULL"}::uuid`,
  );

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
const withoutScripts = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, "");
async function page(path = board, who: Name = "editor"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, path).toBe(200);
  return withoutScripts(await response.text());
}
const submit = async (
  path: string,
  form: Fields,
  entered: Entered,
  who: Name = "editor",
) =>
  withoutScripts(
    await (await postForm(path, cookies[who], form, entered)).text(),
  );

/** The markup of each column by its key. */
const columns = (html: string) =>
  Object.fromEntries(
    html
      .split('<section id="spalte-')
      .slice(1)
      .map((part) => [part.slice(0, part.indexOf('"')), part]),
  );
const headings = (html: string) =>
  [...html.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map(([, inner]) =>
    inner!.replace(/<[^>]*>/g, ""),
  );

const moveForm = async () => formOf(await page(), "data-status-move");
const arrangeForm = async () => formOf(await page(bySection), "data-arrange");
const toStatus = (id: string, to: string) => ({
  taskId: id,
  version: versionOf(id),
  status: to,
});
const toSection = (id: string, into: string | null, after: string) => ({
  intent: "move-task",
  taskId: id,
  version: placementOf(id),
  section: into ?? "ohne",
  after,
});

describe("the columns of the board", () => {
  it("are the active statuses, and a deactivated one only while it holds tasks", async () => {
    const name = `alt-${tag()}`;
    const task = addTask(name, { status: status.old });
    const html = await page();
    const shown = columns(html);
    expect(Object.keys(shown)).toEqual(
      expect.arrayContaining([
        status.open,
        status.next,
        status.old,
        status.done,
      ]),
    );
    expect(shown[status.empty]).toBeUndefined();
    const old = shown[status.old]!;
    expect(old).toContain(name);
    expect(headings(html)).toContain("B-Alt (deaktiviert) (1)");
    // Takes no tasks, neither new nor moved ones.
    expect(old).not.toContain("Aufgabe hinzufügen");
    expect(old).not.toContain("data-drag-list");
    expect(shown[status.open]).toContain("Aufgabe hinzufügen: B-Neu");
    expect(shown[status.open]).toContain(`data-drag-list="${status.open}"`);

    // The task can leave, and then the column goes.
    await submit(board, await moveForm(), toStatus(task, status.next));
    expect(statusOf(task)).toBe(status.next);
    expect(columns(await page())[status.old]).toBeUndefined();
    removeTasks(task);
  });

  it("are the sections and the tasks without one", async () => {
    const mark = tag();
    const inside = addTask(`in-${mark}`, { into: section.plan });
    const outside = addTask(`out-${mark}`);
    const shown = columns(await page(bySection));
    expect(Object.keys(shown)).toEqual([section.plan, section.build, "ohne"]);
    expect(shown[section.plan]).toContain(`in-${mark}`);
    expect(shown.ohne).toContain(`out-${mark}`);
    removeTasks(inside, outside);
  });

  it("hide finished tasks until they are asked for", async () => {
    const name = `fertig-${tag()}`;
    const task = addTask(name, { status: status.done });
    const html = await page();
    expect(html).not.toContain(name);
    expect(columns(html)[status.done]).toContain("ausgeblendet");
    expect(html).toContain(`href="${board}&amp;zeige=erledigt"`);
    expect(
      columns(await page(`${board}&zeige=erledigt`))[status.done],
    ).toContain(name);
    removeTasks(task);
  });

  it("load more each on its own", async () => {
    const mark = tag();
    const many = Array.from({ length: 104 }, (_, i) => ({
      id: randomUUID(),
      title: `viel-${mark}-${i}`,
      status: i % 2 ? status.open : status.next,
    }));
    psqlSession(
      "postgres",
      many
        .map((one) =>
          insert(one.id, one.title, { status: one.status, priority: "urgent" }),
        )
        .join("\n"),
    );
    const query = `${board}&prioritaet=urgent`;
    const size = async (more: string) => {
      const shown = columns(await page(`${query}${more}`));
      return [status.open, status.next].map(
        (key) => shown[key]!.match(new RegExp(`>viel-${mark}-`, "g"))!.length,
      );
    };
    expect(await size("")).toEqual([50, 50]);
    expect(await size(`&mehr=${status.open}`)).toEqual([52, 50]);
    expect(await page(query)).toContain(
      `href="${list}?mehr=${status.open}&amp;darstellung=kanban&amp;prioritaet=urgent"`,
    );
    removeTasks(...many.map(({ id }) => id));
  });
});

describe("the board as a presentation", () => {
  it("applies filter and sorting of the project address", async () => {
    const mark = tag();
    const high = addTask(`hoch-${mark}`, { priority: "high" });
    const low = addTask(`tief-${mark}`, { priority: "low" });
    const html = await page(`${board}&sortierung=deadline&prioritaet=high`);
    expect(html).toContain(`hoch-${mark}`);
    expect(html).not.toContain(`tief-${mark}`);
    removeTasks(high, low);
  });

  it("is where the former addresses of board and table lead to", async () => {
    for (const [old, shown] of [
      ["board", "kanban"],
      ["tabelle", "tabelle"],
    ] as const) {
      const response = await get(
        `${list}/${old}?prioritaet=high&zeige=erledigt`,
        "editor",
      );
      expect(response.status, old).toBe(308);
      const target = new URL(response.headers.get("location")!, baseUrl);
      expect(target.pathname).toBe(list);
      expect(target.searchParams.get("darstellung")).toBe(shown);
      expect(target.searchParams.get("prioritaet")).toBe("high");
      expect(target.searchParams.get("zeige")).toBe("erledigt");
    }
  });

  it("does not exist for an unknown project", async () => {
    expect(
      (
        await get(
          `/workspaces/${ws}/projekte/${randomUUID()}?darstellung=kanban`,
          "editor",
        )
      ).status,
    ).toBe(404);
  });
});

describe("moving a card", () => {
  it("sets the status, and an old version reports the conflict", async () => {
    const task = addTask(`status-${tag()}`);
    const form = await moveForm();
    const stale = toStatus(task, status.next);
    await submit(board, form, stale);
    expect(statusOf(task)).toBe(status.next);
    const html = await submit(board, form, { ...stale, status: status.open });
    expect(html).toContain("inzwischen geändert");
    expect(html).toContain("versuche es erneut");
    expect(statusOf(task)).toBe(status.next);
    expect(columns(html)[status.next]).toContain(`data-drag-item="${task}"`);
    removeTasks(task);
  });

  it("refuses a deactivated status and a task of another project", async () => {
    const task = addTask(`inaktiv-${tag()}`);
    const foreign = addTask(`fremd-${tag()}`, { project: other });
    const form = await moveForm();
    expect(await submit(board, form, toStatus(task, status.old))).toContain(
      "Dieser Status ist nicht mehr wählbar. Wähle einen anderen.",
    );
    expect(statusOf(task)).toBe(status.open);
    expect(await submit(board, form, toStatus(foreign, status.next))).toContain(
      "gibt es hier nicht mehr",
    );
    expect(statusOf(foreign)).toBe(status.open);
    removeTasks(task, foreign);
  });

  it("sets section and place, and an old version reports the conflict", async () => {
    const mark = tag();
    const one = addTask(`1-${mark}`, { into: section.plan });
    const two = addTask(`2-${mark}`, { into: section.build });
    const three = addTask(`3-${mark}`, { into: section.build });
    const form = await arrangeForm();
    const stale = toSection(one, section.build, two);
    await submit(bySection, form, stale);
    expect(titlesIn(section.build, mark)).toBe(`2-${mark},1-${mark},3-${mark}`);
    const html = await submit(bySection, form, {
      ...stale,
      section: "ohne",
      after: "end",
    });
    expect(html).toContain("inzwischen verschoben");
    expect(columns(html)[section.build]).toContain(`data-drag-item="${one}"`);
    expect(titlesIn(section.build, mark)).toBe(`2-${mark},1-${mark},3-${mark}`);
    removeTasks(one, two, three);
  });

  it("offers places only in the order of the project", async () => {
    const task = addTask(`platz-${tag()}`, { into: section.plan });
    expect(await page(bySection)).not.toContain("data-drag-whole");
    expect(await page(bySection)).toContain("Nach oben");
    const sorted = await page(`${bySection}&sortierung=prioritaet`);
    expect(sorted).toContain("data-drag-whole");
    expect(sorted).not.toContain("Nach oben");
    expect(sorted).toContain("In „Umsetzung“");
    expect(await page()).not.toContain("Nach oben");
    removeTasks(task);
  });
});

describe("a new task in a column", () => {
  // The quick add of the list and that of the columns are the same form.
  const addForm = async () =>
    formOf(await page(list), `value="${section.plan}"`);
  const stored = (title: string) =>
    psql(
      "postgres",
      `SELECT t.status_id || '|' || COALESCE(tp.section_id::text, '')
         FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
        WHERE t.workspace_id = '${ws}' AND t.title = '${title}'`,
    );

  it("gets its status or its section", async () => {
    const title = `neu-${tag()}`;
    await submit(list, await addForm(), {
      title,
      status: status.next,
      section: "",
    });
    expect(stored(title)).toBe(`${status.next}|`);
    const inside = `neu-${tag()}`;
    await submit(list, await addForm(), {
      title: inside,
      section: section.build,
    });
    expect(stored(inside).split("|")[1]).toBe(section.build);
  });

  it("is refused for a deactivated status and keeps the title", async () => {
    const title = `verwaist-${tag()}`;
    const html = await submit(list, await addForm(), {
      title,
      status: status.old,
    });
    expect(html).toContain("Dieser Status ist nicht mehr wählbar.");
    expect(html).toContain(`value="${title}"`);
    expect(stored(title)).toBe("");
  });
});

describe("readers and commenters", () => {
  it("see the board without any control, and the actions refuse them", async () => {
    const mark = tag();
    const task = addTask(`lesen-${mark}`, { into: section.plan });
    const moving = await moveForm();
    const arrange = await arrangeForm();
    for (const who of ["reader", "commenter"] as const) {
      for (const path of [board, bySection]) {
        const html = await page(path, who);
        expect(html).toContain(`lesen-${mark}`);
        for (const control of [
          "data-drag-item",
          "data-drag-list",
          "Verschieben",
          "Aufgabe hinzufügen",
          "Status von",
          "data-status-move",
          "data-arrange",
        ]) {
          expect(html, `${who} ${path}`).not.toContain(control);
        }
      }
      await submit(board, moving, toStatus(task, status.next), who);
      await submit(
        bySection,
        arrange,
        toSection(task, section.build, "end"),
        who,
      );
    }
    expect(statusOf(task)).toBe(status.open);
    expect(titlesIn(section.plan, mark)).toBe(`lesen-${mark}`);
    removeTasks(task);
  });
});
