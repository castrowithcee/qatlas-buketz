import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callWithValues,
  formOf,
  postForm,
  valueFormOf,
  type Entered,
} from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The two ways to a task: the address as a whole page, and the route that the router intercepts
// when the task is opened from within the project. Data is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = {
  member: randomUUID(),
  second: randomUUID(),
  reader: randomUUID(),
  foreign: randomUUID(),
};
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const task = randomUUID();
const gone = randomUUID();
const archivedField = randomUUID();
const title = `Blatt Aufgabe ${run}`;
const goneTitle = `Gelöschte Aufgabe ${run}`;

const projectPath = `/workspaces/${ws.own}/projekte/${projects[0]}`;
const taskPath = `${projectPath}/aufgaben/${task}`;

const get = (path: string, who: Name, headers: Record<string, string> = {}) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who], ...headers },
    redirect: "manual",
  });

/** What the router asks for on a click in a view of the project `from`. */
async function intercepted(path: string, from: string, who: Name) {
  const headers = { RSC: "1", "Next-Url": from };
  let response = await get(path, who, headers);
  // Next first redirects a request without its cache key.
  if (response.status === 307) {
    response = await get(response.headers.get("location")!, who, headers);
  }
  return { status: response.status, body: await response.text() };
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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-blatt-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Blatt 1 ${run}'), ('${ws.other}', 'Blatt 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["member", "second", "reader"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")}, ('${ws.other}', '${ids.foreign}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${projects[0]}', '${ws.own}', '${ids.member}', ${role("project_editor")}),
  ('${projects[1]}', '${ws.own}', '${ids.member}', ${role("project_editor")}),
  ('${projects[0]}', '${ws.own}', '${ids.second}', ${role("project_editor")}),
  ('${projects[0]}', '${ws.own}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.field_definition (id, workspace_id, name, type, archived) VALUES
  ('${archivedField}', '${ws.own}', 'Altes Feld', 'text', true);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${projects[0]}', '${archivedField}', 'task', 1);
${[
  [task, title],
  [gone, goneTitle],
]
  .map(
    ([id, name]) => `BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${projects[0]}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${name}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' LIMIT 1) FROM assigned;
COMMIT;`,
  )
  .join("\n")}
-- Empty own fields do not show, so the archived one has a value.
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value)
  VALUES ('${ws.own}', '${archivedField}', 'text', '${task}', 'Alt');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}')`,
  );
  psql("postgres", `DELETE FROM app.auth_user WHERE id IN (${list})`);
});

/** The task as `title|priority|planned|deadline|status category|version`. */
const stored = () =>
  psql(
    "postgres",
    `SELECT concat_ws('|', t.title, t.priority, coalesce(t.planned_date::text, '-'),
                     coalesce(t.deadline_date::text, '-'), s.category, t.version)
       FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = '${task}'`,
  );
async function open(who: Name): Promise<string> {
  const response = await get(taskPath, who);
  expect(response.status).toBe(200);
  return response.text();
}
/** Sends one value from a page that was loaded before, and returns the page of the answer. */
const save = async (
  html: string,
  control: string,
  entered: Entered,
  who: Name,
) =>
  (
    await postForm(taskPath, cookies[who], valueFormOf(html, control), entered)
  ).text();
const SAVED = 'data-save="confirmed"';

describe("the sheet of a task", () => {
  it("is a whole page on a direct call, and closing leads to the tasks of the project", async () => {
    const response = await get(taskPath, "member");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(title);
    expect(html).toContain(`Erledigt: ${title}`);
    expect(html).toMatch(
      new RegExp(`<a(?=[^>]*aria-label="Schließen")[^>]*href="${projectPath}"`),
    );
    expect(html).not.toContain("<dialog");
  });

  it("is intercepted when opened from within the project", async () => {
    const { status, body } = await intercepted(taskPath, projectPath, "member");
    expect(status).toBe(200);
    expect(body).toContain("(.)aufgaben");
    expect(body).toContain(title);
  });

  it("leaves the form for a new task alone", async () => {
    const path = `${projectPath}/aufgaben/neu`;
    const { status, body } = await intercepted(path, projectPath, "member");
    expect(status).toBe(200);
    expect(body).not.toContain("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("is not found for a foreign account and in another project, on both ways", async () => {
    const elsewhere = `/workspaces/${ws.own}/projekte/${projects[1]}`;
    const inOtherWorkspace = `/workspaces/${ws.other}/projekte/${projects[0]}`;
    for (const [project, who] of [
      [projectPath, "foreign"],
      [elsewhere, "member"],
      [inOtherWorkspace, "member"],
    ] as const) {
      const path = `${project}/aufgaben/${task}`;
      expect((await get(path, who)).status, path).toBe(404);
      const { status, body } = await intercepted(path, project, who);
      expect(body, path).not.toContain(title);
      // A response that has started streaming carries the 404 in its payload. Within an open project the sheet says it.
      expect(
        status === 404 ||
          body.includes("NEXT_HTTP_ERROR_FALLBACK;404") ||
          /"found":false,"controls":\[\],"trash":null/.test(body),
        path,
      ).toBe(true);
    }
  });
});

describe("what an account opens its tasks as", () => {
  const choose = (who: Name, openAs: unknown) =>
    callWithValues("saveOpenAsAction", taskPath, cookies[who], [openAs]);
  const kept = (who: Name) =>
    psql(
      "postgres",
      `SELECT open_as FROM app.account_open_as WHERE account_id = '${ids[who]}'`,
    );
  /** What a page tells the browser, before anything else is asked for. */
  const served = async (who: Name) =>
    /initial\\?":\\?"(\w+)/.exec(
      await (await get(projectPath, who)).text(),
    )?.[1];

  it("is beside the view at first, and what it chose from the next page on", async () => {
    expect(await served("member")).toBe("side");
    for (const openAs of ["popup", "whole"]) {
      await choose("member", openAs);
      expect(kept("member")).toBe(openAs);
      expect(await served("member")).toBe(openAs);
    }
    expect(kept("second")).toBe("");
    expect(await served("second")).toBe("side");
  });

  it("is only what there is", async () => {
    await choose("member", "popup");
    for (const openAs of ["", "Popup", "sheet", null, ["whole"]]) {
      await choose("member", openAs);
      expect(kept("member")).toBe("popup");
    }
  });

  it("goes with the account", async () => {
    await choose("second", "whole");
    const out = psqlSession(
      "postgres",
      `BEGIN;
UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.second}';
SELECT 'left: ' || count(*) FROM app.account_open_as WHERE account_id = '${ids.second}';
ROLLBACK;`,
    );
    expect(out).toContain("left: 0");
    expect(kept("second")).toBe("whole");
  });
});

describe("what the bar of a phone holds", () => {
  const choose = (who: Name, areas: unknown) =>
    callWithValues("savePhoneBarAction", taskPath, cookies[who], [areas]);
  const kept = (who: Name) =>
    psql(
      "postgres",
      `SELECT array_to_string(areas, ',') FROM app.account_phone_bar WHERE account_id = '${ids[who]}'`,
    );
  /** The links of the bar in the first answer of a page, before any script runs. */
  const served = async (who: Name) => {
    const html = await (await get(projectPath, who)).text();
    const bar = /aria-label="Menüleiste".*?<\/ul>/s.exec(html)?.[0] ?? "";
    return [...bar.matchAll(/href="([^"]+)"/g)].map(([, href]) =>
      href!.split("/").at(-1),
    );
  };
  const byDefault = ["aufgaben", "projekte", "wissen", "chat", "bases"];

  it("is the default at first, and what it chose from the next page on", async () => {
    expect(await served("member")).toEqual(byDefault);
    await choose("member", ["boards", "tasks"]);
    expect(kept("member")).toBe("boards,tasks");
    expect(await served("member")).toEqual(["boards", "aufgaben"]);
    expect(kept("second")).toBe("");
    expect(await served("second")).toEqual(byDefault);
  });

  it("is only what can be", async () => {
    await choose("member", ["files"]);
    for (const areas of [
      [],
      ["files", "files"],
      ["trash"],
      ["tasks", "projects", "knowledge", "chat", "bases", "boards"],
      "boards",
      null,
    ]) {
      await choose("member", areas);
      expect(kept("member")).toBe("files");
    }
  });

  it("skips a kept name that is no longer known", async () => {
    await choose("member", ["files"]);
    psql(
      "postgres",
      `UPDATE app.account_phone_bar SET areas = '{gone,boards}' WHERE account_id = '${ids.member}'`,
    );
    expect(await served("member")).toEqual(["boards"]);
  });

  it("goes with the account", async () => {
    await choose("second", ["boards"]);
    const out = psqlSession(
      "postgres",
      `BEGIN;
UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.second}';
SELECT 'left: ' || count(*) FROM app.account_phone_bar WHERE account_id = '${ids.second}';
ROLLBACK;`,
    );
    expect(out).toContain("left: 0");
  });
});

describe("a deleted task", () => {
  const trash = (ago: string) =>
    psql(
      "postgres",
      `UPDATE app.task SET deleted_at = now() - interval '${ago}', deleted_with = id WHERE id = '${gone}'`,
    );
  const at = (project: string, id: string) =>
    `/workspaces/${ws.own}/projekte/${project}/aufgaben/${id}`;
  // The address the click comes from names the project, not the one that is asked for.
  const inSheet = (path: string, who: Name) =>
    intercepted(path, path.replace(/\/aufgaben\/.*/, ""), who);

  it("is told to an open page only where the account can restore it", async () => {
    trash("1 day");
    const path = at(projects[0], gone);
    const { body } = await inSheet(path, "member");
    expect(body).toMatch(/"trash":\{"version":\d+\}/);
    expect(body).not.toContain(goneTitle);
    // The sheet says it, and the view behind it stays. Without a view there is no page.
    expect(body).not.toContain("NEXT_HTTP_ERROR_FALLBACK;404");
    expect((await get(path, "member")).status).toBe(404);

    const others = [
      [path, "reader"],
      [path, "foreign"],
      [at(projects[0], randomUUID()), "member"],
      [at(projects[0], randomUUID()), "reader"],
      [at(projects[1], gone), "member"],
    ] as const;
    for (const [address, who] of others) {
      const answer = await inSheet(address, who);
      expect(answer.body, `${who} ${address}`).not.toMatch(
        /"trash":\{"version"/,
      );
      expect(answer.body).not.toContain(goneTitle);
    }
    // Over for good, whether the worker has been there already or not.
    trash("1000 days");
    const late = await inSheet(path, "member");
    expect(late.body).not.toMatch(/"trash":\{"version"/);
  });
});

describe("changing single values", () => {
  it("keeps what two people change in different values at the same time", async () => {
    const [mine, theirs] = await Promise.all([open("member"), open("second")]);
    const answers = await Promise.all([
      save(mine, "priority", { priority: "high" }, "member"),
      save(theirs, "planned", { "planned.date": "2027-03-01" }, "second"),
    ]);
    for (const answer of answers) expect(answer).toContain(SAVED);
    expect(stored()).toBe(`${title}|high|2027-03-01|-|open|3`);

    // Several changes from one page do not get in the way of each other, nor does the checkbox.
    const done = formOf(mine, `Erledigt: ${title}`);
    const ticked = await postForm(taskPath, cookies.member, done);
    expect(await ticked.text()).toContain(SAVED);
    const deadline = { "deadline.date": "2027-04-01" };
    expect(await save(mine, "deadline", deadline, "member")).toContain(SAVED);
    expect(stored()).toBe(`${title}|high|2027-03-01|2027-04-01|done|5`);
  });

  it("never replaces a value of somebody else without a choice", async () => {
    const [mine, theirs] = [await open("member"), await open("second")];
    expect(
      await save(theirs, "title", { title: "Von ihr" }, "second"),
    ).toContain(SAVED);
    const refused = await save(mine, "title", { title: "Von mir" }, "member");
    expect(refused).toContain("wurde inzwischen geändert");
    for (const text of [
      "Aktueller Stand",
      "Von ihr",
      "Deine Eingabe",
      "Von mir",
    ]) {
      expect(refused).toContain(text);
    }
    expect(stored()).toContain("Von ihr|");
    // Once more from the old page: still no choice, so still nothing is replaced.
    await save(mine, "title", { title: "Von mir" }, "member");
    expect(stored()).toContain("Von ihr|");

    // The answer shows both, sending from there is the choice.
    expect(await save(refused, "title", {}, "member")).toContain(SAVED);
    expect(stored()).toContain("Von mir|");
    // Entering what is stored already is no conflict.
    expect(
      await save(theirs, "title", { title: "Von mir" }, "second"),
    ).toContain(SAVED);
    await save(await open("member"), "title", { title }, "member");
    expect(stored()).toContain(`${title}|`);
  });

  it("shows everything to a reader and archived fields to everybody, without inputs", async () => {
    const seen = await open("reader");
    expect(seen).toContain("Priorität");
    expect(seen).toContain("Altes Feld");
    expect(seen).not.toContain("<form");
    const html = await open("member");
    expect(html).toContain("Altes Feld");
    expect(html).not.toContain(`name="field.${archivedField}"`);

    const before = stored();
    const form = valueFormOf(html, "title");
    for (const who of ["reader", "foreign"] as const) {
      await postForm(taskPath, cookies[who], form, { title: "X" });
    }
    const name = `field.${archivedField}`;
    const answer = await postForm(taskPath, cookies.member, form, {
      control: name,
      [name]: "X",
    });
    expect(await answer.text()).toContain("lässt sich nicht mehr ändern");
    expect(stored()).toBe(before);
  });
});
