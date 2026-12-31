import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { callWithValues, formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The page with the history of a task: what was done, the comparison of versions, restoring and who
// may see it. Tasks are written through the API, by a person or by an agent.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // edits the project
  "reader", // reads the project without its history
  "writer", // edits without seeing the history
  "auditor", // reads the project and its history
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const token = createApiTokenValue(); // agent of anna
const cookies = {} as Record<Name, string>;
const workspace = randomUUID();
const project = randomUUID();
const secretProject = randomUUID(); // of nobody here
const roles = { auditor: randomUUID(), writer: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const sheet = (id: string) =>
  `/workspaces/${workspace}/projekte/${project}/aufgaben/${id}`;
const history = (id: string, query = "") => `${sheet(id)}/verlauf${query}`;
const request = (
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
) =>
  fetch(new URL(path, baseUrl), {
    method,
    headers: { ...headers, Connection: "close" },
    body,
    redirect: "manual",
  });
const person = (who: Name) => ({
  Cookie: cookies[who],
  Origin: new URL(baseUrl).origin,
});
const agent = () => ({ Authorization: `Bearer ${token.token}` });

/** The main part, without what is only data for scripts. */
const visible = (html: string) =>
  html
    .replaceAll("<!-- -->", "")
    .match(/<main[\s\S]*<\/main>/)![0]
    .replace(/<script[\s\S]*?<\/script>/g, "");
async function main(path: string, who: Name = "anna"): Promise<string> {
  const response = await request("GET", path, person(who));
  expect(response.status, `${who} ${path}`).toBe(200);
  return visible(await response.text());
}

type Task = { id: string; version: number; description: string; title: string };
async function api<T>(
  method: string,
  url: string,
  body: object | undefined,
  headers: Record<string, string>,
  status = 200,
): Promise<T> {
  const response = await request(
    method,
    url,
    {
      ...headers,
      "Content-Type": "application/json",
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body && JSON.stringify(body),
  );
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(status);
  return answer as T;
}
const create = (title: string, description: string) =>
  api<Task>(
    "POST",
    `/api/v1/projects/${project}/tasks`,
    { title, description },
    person("anna"),
    201,
  );
const change = (
  task: Task,
  body: object,
  headers: Record<string, string> = person("anna"),
) =>
  api<Task>(
    "PATCH",
    `/api/v1/tasks/${task.id}`,
    { version: task.version, ...body },
    headers,
  );
const current = (task: Task) =>
  api<Task>("GET", `/api/v1/tasks/${task.id}`, undefined, person("anna"));

/** Sends the form that restores a version as a browser without JavaScript does. */
async function restore(
  path: string,
  number: number,
  entered: Entered = {},
  shown?: string,
) {
  const fields = formOf(
    shown ?? (await main(path)),
    `data-restore="${number}"`,
  );
  const response = await postForm(path, cookies.anna, fields, entered);
  expect(response.status).toBe(200);
  return visible(await response.text());
}

type Part = {
  items: { id: string; isHidden?: true; replaces?: string; kind?: string }[];
  next: string | null;
};
/** A part of the history as the button for older entries loads it. */
async function part(
  id: string,
  after: string,
  { who = "anna" as Name, filter = null as string | null } = {},
): Promise<Part | null> {
  const answer = await callWithValues(
    "olderHistoryAction",
    history(id),
    cookies[who],
    [{ workspaceId: workspace, projectId: project, taskId: id }, filter, after],
  );
  const line = answer.split("\n").find((it) => /^\w+:\{"items":/.test(it));
  return line ? JSON.parse(line.slice(line.indexOf(":") + 1)) : null;
}
const BEGIN = '{"versions":null,"comments":null,"entries":null}';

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
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-ui-fassungen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Fassungen UI ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${workspace}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${roles.auditor}', '${workspace}', 'auditor_${run}', 'Pruefer', 'project'),
  ('${roles.writer}', '${workspace}', 'writer_${run}', 'Schreiber', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${roles.auditor}', 'project.view'), ('${roles.auditor}', 'project.history'),
  ('${roles.writer}', 'project.view'), ('${roles.writer}', 'project.edit');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${workspace}', 'P ${run}'), ('${secretProject}', '${workspace}', 'Verborgen ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${workspace}', '${ids.anna}', ${role("project_editor")}),
  ('${project}', '${workspace}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${workspace}', '${ids.writer}', '${roles.writer}'),
  ('${project}', '${workspace}', '${ids.auditor}', '${roles.auditor}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.anna}', 'Nachtlauf ${run}', '${token.hash}', 'x');`,
  );
  expect(out).not.toContain("ERROR");
});

// The calls of one minute are limited per token and per account in the browser.
beforeEach(() => {
  psql(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
       (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]))`,
  );
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]));
DELETE FROM app.project_member WHERE role_id IN ('${roles.auditor}', '${roles.writer}');
DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("versions of a task", () => {
  it("brings back a description an agent has overwritten", async () => {
    const task = await create(`Titel ${run}`, "Ein alter Auftrag");
    await change(task, { description: "Ein neuer Auftrag" }, agent());
    expect(await main(sheet(task.id))).toContain(`href="${history(task.id)}"`);
    const list = await main(history(task.id));
    expect(list).toContain(`Agent ‚Nachtlauf ${run}‘ für Name anna`);
    expect(list).toContain(`href="${history(task.id, "?von=1")}"`);

    const path = history(task.id, "?von=1");
    const shown = await main(path);
    expect(shown).toContain("<del>Ein alter Auftrag</del>");
    expect(shown).toContain("<ins>Ein neuer Auftrag</ins>");

    const answer = await restore(path, 1, {}, shown);
    expect(answer).toContain("Die Fassung ist wiederhergestellt.");
    expect((await current(task)).description).toBe("Ein alter Auftrag");
  });

  it("compares any two of them and shows what one says", async () => {
    let task = await create("Auswahl", "eins");
    for (const description of ["zwei", "drei"]) {
      task = await change(task, { description }, agent());
    }
    const shown = await main(history(task.id, "?von=1&bis=2"));
    expect(shown).toContain("<del>eins</del>");
    expect(shown).toContain("<ins>zwei</ins>");
    expect(shown).toContain('data-restore="1"');
    expect(shown).toContain('data-restore="2"');
    const old = await main(history(task.id, "?von=1&bis=2&ansicht=vorher"));
    expect(old).toContain(">eins<");
    expect(old).not.toContain("<del>");
  });

  it("reports a conflict and overwrites nothing on a stale view", async () => {
    const task = await create("Konflikt", "eins");
    const second = await change(task, { description: "zwei" });
    const path = history(task.id, "?von=1");
    const shown = await main(path);
    await change(second, { description: "drei" });
    const answer = await restore(path, 1, {}, shown);
    expect(answer).toContain("Nichts wurde überschrieben.");
    expect((await current(task)).description).toBe("drei");
  });

  it("compares with what the task holds and no version yet", async () => {
    const task = await create("Offen", "eins");
    await change(task, { description: "zwei" });
    const path = history(task.id, "?von=1");
    const shown = await main(path);
    expect(shown).toContain("Jetziger Stand");
    expect(shown).toContain("Noch nicht als Fassung gesichert");
    expect(shown).toContain("<ins>zwei</ins>");
    const answer = await restore(path, 1, {}, shown);
    expect(answer).toContain("Die Fassung ist wiederhergestellt.");
    expect((await current(task)).description).toBe("eins");
  });

  it("answers 404 for a version that the task does not have", async () => {
    const task = await create("Unbekannt", "eins");
    for (const query of ["?von=999", "?bis=999", "?von=x", "?von=1&von=1"]) {
      const response = await request(
        "GET",
        history(task.id, query),
        person("anna"),
      );
      expect(response.status, query).toBe(404);
    }
  });
});

describe("the list of what was done", () => {
  it("gives everything once over many parts, also when something is added meanwhile", async () => {
    const task = await create("Lang", "eins");
    const at = (minutes: string) => `now() - interval '400 days' + ${minutes}`;
    psql(
      "postgres",
      `INSERT INTO app.task_history (task_id, workspace_id, field, new_value, created_at)
       SELECT '${task.id}', '${workspace}', 'milestone', 'true', ${at("n * interval '7 minutes'")}
         FROM generate_series(1, 1000) n`,
    );
    psql(
      "postgres",
      `INSERT INTO app.task_comment (task_id, workspace_id, body, created_at)
       SELECT '${task.id}', '${workspace}', 'Notiz ' || n, ${at("n * interval '70 minutes'")}
         FROM generate_series(1, 60) n`,
    );
    const known = psql(
      "postgres",
      `SELECT string_agg(id::text, ',') FROM (
         SELECT id FROM app.task_history WHERE task_id = '${task.id}'
         UNION ALL SELECT id FROM app.task_comment WHERE task_id = '${task.id}') x`,
    ).split(",");
    expect(known.length).toBeGreaterThan(1060);

    const ids: string[] = [];
    let after: string | null = BEGIN;
    let parts = 0;
    while (after !== null) {
      const next: Part | null = await part(task.id, after);
      expect(next).not.toBeNull();
      ids.push(...next!.items.map(({ id }) => id));
      after = next!.next;
      parts += 1;
      if (parts === 2) await change(task, { title: "Lang neu" }, agent());
    }
    expect(parts).toBeGreaterThan(30);
    expect(new Set(ids).size).toBe(ids.length);
    // Beside the entries and comments there is the one version of the new task.
    expect(ids.filter((id) => id !== "version-1").toSorted()).toEqual(
      known.toSorted(),
    );

    const comments = await main(history(task.id, "?filter=kommentare"));
    expect(comments).toContain("Notiz 60");
    expect(comments).not.toContain('data-kind="details"');
    const content = await main(history(task.id, "?filter=inhalt"));
    expect(content).toContain("Lang neu");
    expect(content).not.toContain("Notiz 60");
  });

  it("tells of a hidden project only that there is something", async () => {
    const task = await create("Zwei Orte", "eins");
    psql(
      "postgres",
      `INSERT INTO app.task_project (task_id, project_id, workspace_id)
       VALUES ('${task.id}', '${secretProject}', '${workspace}')`,
    );
    psql(
      "postgres",
      `INSERT INTO app.task_history (task_id, workspace_id, project_id, field, new_value) VALUES
         ('${task.id}', '${workspace}', NULL, 'projects', '"${secretProject}"'),
         ('${task.id}', '${workspace}', '${secretProject}', 'milestone', 'true')`,
    );
    const shown = await main(history(task.id));
    expect(shown).toContain("1 Eintrag ist verborgen");
    expect(shown).not.toContain("Meilenstein");
    const whole = await (
      await request("GET", history(task.id), person("anna"))
    ).text();
    expect(whole).not.toContain(`Verborgen ${run}`);
    expect(whole).not.toContain(secretProject);
    const { items } = (await part(task.id, BEGIN))!;
    expect(items.filter(({ isHidden }) => isHidden)).toEqual([
      { id: expect.any(String), isHidden: true },
    ]);
  });
});

describe("access", () => {
  it("has no way to the history without the right and tells nothing by address", async () => {
    const task = await create("Geheim", "alt");
    await change(task, { description: "neu" }, agent());
    const path = history(task.id, "?von=1");
    const fields = formOf(await main(path), 'data-restore="1"');
    for (const who of ["reader", "writer"] as const) {
      expect(await main(sheet(task.id), who), who).not.toContain("/verlauf");
      for (const address of [path, history(randomUUID()), history("neu")]) {
        const response = await request("GET", address, person(who));
        expect(response.status, `${who} ${address}`).toBe(404);
        expect(await response.text()).not.toContain("Geheim");
      }
      for (const filter of [null, "content", "details", "comments"]) {
        expect(await part(task.id, BEGIN, { who, filter })).toBeNull();
      }
      await postForm(path, cookies[who], fields);
    }
    expect((await current(task)).description).toBe("neu");
  });

  it("shows but does not restore without the right to edit", async () => {
    const task = await create("Nur lesen", "alt");
    await change(task, { description: "neu" }, agent());
    const path = history(task.id, "?von=1");
    const shown = await main(path, "auditor");
    expect(shown).toContain("<del>alt</del>");
    expect(shown).not.toContain("data-restore");
    await postForm(
      path,
      cookies.auditor,
      formOf(await main(path), 'data-restore="1"'),
    );
    expect((await current(task)).description).toBe("neu");
  });
});
