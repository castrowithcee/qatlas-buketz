import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import expected from "../data/uebernahme-github/expected-import.json";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The example of docs/import-github.md, imported twice with the worker of the stack. Everything in
// Qatlas One is named like in the source, so the mapping needs no decision.
const run = randomBytes(4).toString("hex");
const ids = {
  editor: randomUUID(),
  jonas: randomUUID(),
  mira: randomUUID(),
  workspace: randomUUID(),
  project: randomUUID(),
  team: randomUUID(),
  platforms: randomUUID(),
};
const userList = [ids.editor, ids.jonas, ids.mira]
  .map((id) => `'${id}'`)
  .join(",");
const token = createApiTokenValue();

async function send<T>(
  method: "GET" | "POST",
  url: string,
  body?: object,
  version?: number,
): Promise<T> {
  const response = await fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      // A pooled socket the server closed meanwhile fails the next request.
      Connection: "close",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json();
  expect(response.ok, JSON.stringify(answer)).toBe(true);
  return answer;
}

type Import = {
  id: string;
  status: string;
  version: number;
  summary: Record<string, number> | null;
  execution: Record<string, number> | null;
  reconciliation: object | null;
};
const reach = async (id: string, status: string) => {
  const found = await waitFor(
    () => send<Import>("GET", `/imports/${id}`),
    (state) => state.status === status,
    90_000,
    500,
  );
  expect(found.status).toBe(status);
  return found;
};
async function importExample() {
  const created = await send<Import>(
    "POST",
    `/projects/${ids.project}/imports`,
    expected,
  );
  await send(
    "POST",
    `/imports/${created.id}/preview`,
    undefined,
    created.version,
  );
  const previewed = await reach(created.id, "previewed");
  await send(
    "POST",
    `/imports/${created.id}/execution`,
    undefined,
    previewed.version,
  );
  return { previewed, executed: await reach(created.id, "executed") };
}

const both = (count: number) => ({ source: count, here: count });
const reconciled = {
  tasks: { ...both(8), different: 0, missing: 0, trashed: 0 },
  subtasks: both(2),
  dependencies: both(6),
  fieldValues: both(8),
  comments: { ...both(4), deleted: 0 },
  unmapped: 0,
  absentTasks: { tasks: 0, trashed: 0 },
};
const count = (table: string) =>
  Number(
    psql(
      "postgres",
      `SELECT count(*) FROM app.${table} WHERE workspace_id = '${ids.workspace}'`,
    ),
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const people = [
    [ids.editor, "editor"],
    [ids.jonas, "sample-jonas"],
    [ids.mira, "sample-mira"],
  ];
  const fields = [
    [ids.team, "Team", "single_select"],
    [randomUUID(), "Effort", "number"],
    [randomUUID(), "Target date", "date"],
    [ids.platforms, "Platforms", "multi_select"],
    [randomUUID(), "Customer note", "text"],
    [randomUUID(), "Additional assignees", "text"],
  ];
  const options = [
    [ids.team, "Outdoor"],
    [ids.platforms, "Web"],
    [ids.platforms, "Mobile"],
  ];
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${people.map(([id, name]) => `('${id}', '${name}', '${name}-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ids.workspace}', 'GitHub ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${people.map(([id]) => `('${ids.workspace}', '${id}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${ids.project}', '${ids.workspace}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${people.map(([id]) => `('${ids.project}', '${ids.workspace}', '${id}', ${role("project_editor")})`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only) VALUES
  ('${randomUUID()}', '${ids.editor}', 'github ${run}', '${token.hash}', '${token.displayPrefix}', false);
INSERT INTO app.task_status (workspace_id, name, position, category) VALUES
  ('${ids.workspace}', 'open', 10, 'open'),
  ('${ids.workspace}', 'closed:completed', 11, 'done'),
  ('${ids.workspace}', 'closed:not_planned', 12, 'discarded'),
  ('${ids.workspace}', 'closed:duplicate', 13, 'discarded');
INSERT INTO app.task_type (workspace_id, name, position) VALUES
  ('${ids.workspace}', 'Feature', 10), ('${ids.workspace}', 'Task', 11);
INSERT INTO app.label (workspace_id, name, position, color) VALUES
  ('${ids.workspace}', 'planning', 1, 'red'), ('${ids.workspace}', 'beds', 2, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ${fields.map(([id, name, type]) => `('${id}', '${ids.workspace}', '${name}', '${type}')`).join(",")};
INSERT INTO app.field_option (workspace_id, definition_id, name, color, position) VALUES
  ${options.map(([id, name], i) => `('${ids.workspace}', '${id}', '${name}', 'red', ${i + 1})`).join(",")};
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required) VALUES
  ${fields.map(([id], i) => `('${ids.workspace}', '${ids.project}', '${id}', 'task', ${i + 1}, false)`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});
afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE type LIKE 'imports.%' AND payload->'actor'->>'accountId' = '${ids.editor}';
DELETE FROM app.workspace WHERE id = '${ids.workspace}';
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the import of a project from GitHub", () => {
  it("takes over everything of the example", async () => {
    const { previewed, executed } = await importExample();
    expect(previewed.summary).toMatchObject({
      new: 8,
      unmapped: 0,
      errors: 0,
    });
    expect(executed.execution).toMatchObject({ created: 8, problems: 0 });
    expect(executed.reconciliation).toEqual(reconciled);
  });

  it("creates nothing twice the second time", async () => {
    const { previewed, executed } = await importExample();
    expect(previewed.summary).toMatchObject({ same: 8, newComments: 0 });
    expect(executed.execution).toMatchObject({
      created: 0,
      unchanged: 8,
      newComments: 0,
      problems: 0,
    });
    expect(executed.reconciliation).toEqual(reconciled);
    expect([count("task"), count("task_comment")]).toEqual([8, 4]);
  });
});
