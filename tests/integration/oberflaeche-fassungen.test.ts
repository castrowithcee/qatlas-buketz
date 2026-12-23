import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The earlier versions of title and description in the task sheet: list, comparison, the way from
// the history and restoring. Tasks are written through the API, by a person or by an agent.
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
const roles = { auditor: randomUUID(), writer: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const sheet = (id: string) =>
  `/workspaces/${workspace}/projekte/${project}/aufgaben/${id}`;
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

/** Sends the form that holds the marker as a browser without JavaScript does. */
async function submit(
  path: string,
  marker: string,
  entered: Entered,
  who: Name = "anna",
  shown?: string,
) {
  const fields = formOf(shown ?? (await main(path, who)), marker);
  const response = await postForm(path, cookies[who], fields, entered);
  expect(response.status).toBe(200);
  return visible(await response.text());
}
const all = 'data-versions="all"';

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
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-ui-fassungen-${run}@buketz.test', true)`).join(",")};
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
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P ${run}');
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

describe("versions in the sheet", () => {
  it("brings back a description an agent has overwritten", async () => {
    const task = await create(`Titel ${run}`, "Ein alter Auftrag");
    await change(task, { description: "Ein neuer Auftrag" }, agent());
    const list = await submit(sheet(task.id), all, { do: "open" });
    expect(list).toContain("Fassung 2 (aktuell)");
    expect(list).toContain(`Agent ‚Nachtlauf ${run}‘ für Name anna`);

    const shown = await submit(sheet(task.id), all, { do: "show:1:current" });
    expect(shown).toContain("<del>Ein alter Auftrag</del>");
    expect(shown).toContain("<ins>Ein neuer Auftrag</ins>");

    const answer = await submit(
      sheet(task.id),
      all,
      { do: "restore:1" },
      "anna",
      shown,
    );
    expect(answer).toContain("Die Fassung ist wiederhergestellt.");
    expect((await current(task)).description).toBe("Ein alter Auftrag");
  });

  it("leads from the entry of the history to its version", async () => {
    const task = await create("Verlauf", "eins");
    await change(task, { description: "zwei" }, agent());
    const page = await main(sheet(task.id));
    expect(page).toContain('data-versions="2"');
    const shown = await submit(sheet(task.id), 'data-versions="2"', {
      do: "show:2:previous",
    });
    expect(shown).toContain("Vorher: Fassung 1. Nachher: Fassung 2.");
  });

  it("reports a conflict and overwrites nothing on a stale view", async () => {
    const task = await create("Konflikt", "eins");
    const second = await change(task, { description: "zwei" });
    const shown = await submit(sheet(task.id), all, { do: "show:1:current" });
    await change(second, { description: "drei" });
    const answer = await submit(
      sheet(task.id),
      all,
      { do: "restore:1" },
      "anna",
      shown,
    );
    expect(answer).toContain("Nichts wurde überschrieben.");
    expect((await current(task)).description).toBe("drei");
  });

  it("compares with what the task holds and no version yet", async () => {
    const task = await create("Offen", "eins");
    await change(task, { description: "zwei" });
    const list = await submit(sheet(task.id), all, { do: "open" });
    expect(list).toContain("Fassung 1");
    expect(list).not.toContain("(aktuell)");
    const shown = await submit(sheet(task.id), all, { do: "show:1:current" });
    expect(shown).toContain("Vorher: Fassung 1. Nachher: jetziger Stand.");
    expect(shown).toContain("<ins>zwei</ins>");
    const answer = await submit(
      sheet(task.id),
      all,
      { do: "restore:1" },
      "anna",
      shown,
    );
    expect(answer).toContain("Die Fassung ist wiederhergestellt.");
    expect((await current(task)).description).toBe("eins");
  });

  it("says so for a version that the task does not have", async () => {
    const task = await create("Unbekannt", "eins");
    for (const number of ["999", "x"]) {
      const shown = await submit(sheet(task.id), all, {
        do: `show:${number}:current`,
      });
      expect(shown).toContain(
        "Diese Fassung gibt es bei dieser Aufgabe nicht.",
      );
    }
  });
});

describe("access", () => {
  it("offers no way to the versions without the history", async () => {
    const task = await create("Geheim", "alt");
    await change(task, { description: "neu" });
    for (const who of ["reader", "writer"] as const) {
      const page = await main(sheet(task.id), who);
      expect(page, who).not.toContain("data-versions");
    }
    // The form of someone who may see it gives nothing to an account that may not.
    const fields = formOf(await main(sheet(task.id)), all);
    const response = await postForm(sheet(task.id), cookies.writer, fields, {
      do: "show:1:current",
    });
    expect(await response.text()).not.toContain("<del>alt</del>");
    expect((await current(task)).description).toBe("neu");
  });

  it("shows but does not restore without the right to edit", async () => {
    const task = await create("Nur lesen", "alt");
    await change(task, { description: "neu" });
    const shown = await submit(
      sheet(task.id),
      all,
      { do: "show:1:current" },
      "auditor",
    );
    expect(shown).toContain("<del>alt</del>");
    expect(shown).not.toContain("restore:1");
    await submit(sheet(task.id), all, { do: "restore:1" }, "auditor");
    expect((await current(task)).description).toBe("neu");
  });
});
