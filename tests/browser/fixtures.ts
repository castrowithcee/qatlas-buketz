import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect, test as base, type Locator } from "@playwright/test";
import { baseUrl, compose, psqlSession } from "../integration/stack";

export { expect };

type Member = {
  email: string;
  userId: string;
  workspace: { id: string; name: string };
  project: { id: string; name: string; path: string };
  /** Puts a session of this account into the browser, without the sign-in form. */
  signIn: () => Promise<void>;
  /** Adds an open task to the project. */
  addTask: (title: string) => void;
};

function sql(statements: string) {
  expect(psqlSession("postgres", statements)).not.toContain("ERROR");
}

let secret: string | undefined;

/** A new account that may edit its own project, removed again after the test. */
export const test = base.extend<{ member: Member }>({
  member: async ({ context }, provide) => {
    const run = randomBytes(4).toString("hex");
    const userId = randomUUID();
    const workspace = { id: randomUUID(), name: `Browser ${run}` };
    const projectId = randomUUID();
    const project = {
      id: projectId,
      name: `Projekt ${run}`,
      path: `/workspaces/${workspace.id}/projekte/${projectId}`,
    };
    const email = `browser-${run}@buketz.test`;
    const role = (key: string) =>
      `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
    sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${userId}', 'Browser', '${email}', true);
INSERT INTO app.workspace (id, name) VALUES ('${workspace.id}', '${workspace.name}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace.id}', '${userId}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${projectId}', '${workspace.id}', '${project.name}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${projectId}', '${workspace.id}', '${userId}', ${role("project_editor")});`);

    await provide({
      email,
      userId,
      workspace,
      project,
      async signIn() {
        secret ??= compose([
          "exec",
          "-T",
          "app",
          "printenv",
          "BETTER_AUTH_SECRET",
        ]).trim();
        const token = randomBytes(24).toString("hex");
        sql(
          `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${userId}');`,
        );
        const signature = createHmac("sha256", secret)
          .update(token)
          .digest("base64");
        await context.addCookies([
          {
            name: "buketz.session_token",
            value: encodeURIComponent(`${token}.${signature}`),
            url: baseUrl,
          },
        ]);
      },
      addTask(title) {
        const id = randomUUID();
        sql(`BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${projectId}', '${workspace.id}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${workspace.id}', '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${workspace.id}' AND name = 'Offen') FROM assigned;
COMMIT;`);
      },
    });

    sql(`DELETE FROM app.workspace WHERE id = '${workspace.id}';
DELETE FROM app.auth_user WHERE id = '${userId}';
DELETE FROM app.auth_rate_limit WHERE key LIKE '${userId}|%';`);
  },
});

/** Waits until React has taken over the element: before that, a click or key does the plain HTML thing. */
export async function hydrated(element: Locator) {
  await expect
    .poll(() =>
      element.evaluate((node) =>
        Object.keys(node).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);
}
