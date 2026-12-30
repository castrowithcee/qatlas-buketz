import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
} from "node:crypto";
import {
  expect,
  test as base,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { baseUrl, compose, psqlSession } from "../integration/stack";

export { expect };

export type Member = {
  email: string;
  userId: string;
  workspace: { id: string; name: string };
  project: { id: string; name: string; path: string };
  /** Puts a session of this account into the browser, without the sign-in form. */
  signIn: () => Promise<void>;
  /**
   * Adds an open task and returns its address; `own`: assigned to this account, `to`: the ids of its
   * projects instead of the first one.
   */
  addTask: (
    title: string,
    options?: { own?: boolean; to?: string[] },
  ) => string;
  /** Puts a task into the trash, as somebody else would; `expired`: nobody can restore it. */
  deleteTask: (title: string, expired?: boolean) => void;
  /** Puts a page into the trash, as somebody else would. */
  deletePage: (title: string) => void;
  /** Changes the title of a task, as somebody else would. */
  renameTask: (title: string, next: string) => void;
  /** Adds a label of the workspace. */
  addLabel: (name: string) => void;
  /** Adds a text field for the tasks of the project. */
  addField: (name: string) => void;
  /** Archives a field, as somebody else would. */
  archiveField: (name: string) => void;
  /** Lets this account only read the project, or edit it again, as somebody else would. */
  mayEdit: (allowed: boolean) => void;
  /** Takes the project, or another one by its id, from this account, as somebody else would. */
  loseProject: (id?: string) => void;
  /** Adds another project this account may edit. */
  addProject: (name: string) => { id: string; path: string };
  /** Another workspace of this account with a project in it. */
  addWorkspace: () => { id: string; name: string; projectPath: string };
};

type Colleague = {
  name: string;
  email: string;
  userId: string;
  /** `into`: another context than the one of the member, so that both are signed in at once. */
  signIn: (into?: BrowserContext) => Promise<void>;
  /** Makes the account a guest of the workspace; it stays a member of the project. */
  becomeGuest: () => void;
  /** Adds later comments of the member to a task. */
  addComments: (title: string, count: number) => void;
};

export function sql(statements: string) {
  expect(psqlSession("postgres", statements)).not.toContain("ERROR");
}

let secret: string | undefined;

/** RFC 6238 with the authenticator defaults, over the secret as Better Auth stores it. */
function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

/** Makes the account the owner of the workspace, with an authenticator app whose codes it returns. */
export async function ownerWithTotp(userId: string, workspaceId: string) {
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const secret = randomBytes(20).toString("hex");
  const encrypt = (data: string) => symmetricEncrypt({ key, data });
  sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('${await encrypt(secret)}', '${await encrypt("[]")}', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';
UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner') WHERE workspace_id = '${workspaceId}' AND user_id = '${userId}';`);
  const step = () => Math.floor(Date.now() / 30_000);
  return {
    /** A code counts once, so the memory of used ones is cleared first. */
    right() {
      sql(
        `UPDATE app.auth_two_factor SET last_used_step = NULL WHERE user_id = '${userId}';`,
      );
      return totp(secret, step());
    },
    wrong() {
      const valid = [-1, 0, 1, 2].map((by) => totp(secret, step() + by));
      return ["000000", "111111", "222222", "333333", "444444"].find(
        (code) => !valid.includes(code),
      )!;
    },
  };
}

async function signInAs(context: BrowserContext, userId: string) {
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
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  await context.addCookies([
    {
      name: "qatlas-one.session_token",
      value: encodeURIComponent(`${token}.${signature}`),
      url: baseUrl,
    },
  ]);
}

/** A new account that may edit its own project, removed again after the test. */
export const test = base.extend<{ member: Member; colleague: Colleague }>({
  /**
   * Fails when the policy of a page refuses something that the app itself does. Scripts, images, connections and frames
   * from elsewhere are left out, because tests try them. A request that is still held when the test ends would fail it.
   */
  page: async ({ page, context }, provide) => {
    const refused: string[] = [];
    await page.exposeFunction("tellRefused", (what: string) => {
      if (!/^(script|img|connect|font|frame|worker)-src/.test(what)) {
        refused.push(what);
      }
    });
    await page.addInitScript(() => {
      if (window !== window.top) return;
      document.addEventListener("securitypolicyviolation", (event) => {
        const { tellRefused } = window as unknown as {
          tellRefused: (what: string) => void;
        };
        tellRefused(
          `${event.effectiveDirective} ${event.blockedURI} on ${location.pathname}`,
        );
      });
    });
    await provide(page);
    for (const routed of [context, ...context.pages()]) {
      await routed.unrouteAll({ behavior: "ignoreErrors" });
    }
    expect(refused).toEqual([]);
  },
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
    const email = `browser-${run}@qatlas-one.test`;
    const role = (key: string) =>
      `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
    sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${userId}', 'Browser', '${email}', true);
INSERT INTO app.workspace (id, name) VALUES ('${workspace.id}', '${workspace.name}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace.id}', '${userId}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${projectId}', '${workspace.id}', '${project.name}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${projectId}', '${workspace.id}', '${userId}', ${role("project_editor")});`);

    const others: string[] = [];

    await provide({
      email,
      userId,
      workspace,
      project,
      signIn: () => signInAs(context, userId),
      addTask(title, { own = false, to = [projectId] } = {}) {
        const id = randomUUID();
        const places = to.map(
          (place) => `('${id}', '${place}', '${workspace.id}')`,
        );
        sql(`BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ${places.join(",")} RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
  SELECT DISTINCT task_id, '${workspace.id}'::uuid, '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${workspace.id}' AND name = 'Offen'), ${own ? `'${userId}'` : "NULL"}::uuid FROM assigned;
COMMIT;`);
        return `/workspaces/${workspace.id}/projekte/${to[0]}/aufgaben/${id}`;
      },
      // Without the operations of the app, a change has to be told to the open pages here.
      deleteTask(title, expired = false) {
        sql(`BEGIN;
UPDATE app.task SET deleted_at = now() - interval '${expired ? 1000 : 0} days', deleted_with = id
 WHERE workspace_id = '${workspace.id}' AND title = '${title}';
SELECT app.append_change('${workspace.id}', '${projectId}', 'task', id, 'delete', NULL, NULL)
  FROM app.task WHERE workspace_id = '${workspace.id}' AND title = '${title}';
COMMIT;`);
      },
      deletePage(title) {
        sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${userId}', true);
UPDATE app.page SET deleted_at = now(), deleted_with = id
 WHERE workspace_id = '${workspace.id}' AND title = '${title}';
COMMIT;`);
      },
      renameTask(title, next) {
        sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${userId}', true);
UPDATE app.task SET title = '${next}'
 WHERE workspace_id = '${workspace.id}' AND title = '${title}';
COMMIT;`);
      },
      addLabel(name) {
        sql(
          `INSERT INTO app.label (workspace_id, name, position, color) VALUES ('${workspace.id}', '${name}', 1, 'red');`,
        );
      },
      addField(name) {
        const id = randomUUID();
        sql(`INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${id}', '${workspace.id}', '${name}', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES ('${workspace.id}', '${projectId}', '${id}', 'task', 1);`);
      },
      archiveField(name) {
        sql(`BEGIN;
UPDATE app.field_definition SET archived = true WHERE workspace_id = '${workspace.id}' AND name = '${name}';
SELECT app.append_change('${workspace.id}', NULL, 'field_definition', id, 'upsert', NULL, NULL)
  FROM app.field_definition WHERE workspace_id = '${workspace.id}' AND name = '${name}';
COMMIT;`);
      },
      mayEdit(allowed) {
        sql(
          `UPDATE app.project_member SET role_id = ${role(allowed ? "project_editor" : "project_viewer")} WHERE project_id = '${projectId}' AND user_id = '${userId}';`,
        );
      },
      loseProject(id = projectId) {
        sql(
          `DELETE FROM app.project_member WHERE project_id = '${id}' AND user_id = '${userId}';`,
        );
      },
      addProject(name) {
        const id = randomUUID();
        sql(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${workspace.id}', '${name}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${id}', '${workspace.id}', '${userId}', ${role("project_editor")});`);
        return { id, path: `/workspaces/${workspace.id}/projekte/${id}` };
      },
      addWorkspace() {
        const id = randomUUID();
        const inside = randomUUID();
        const name = `Zweiter ${run}`;
        sql(`INSERT INTO app.workspace (id, name) VALUES ('${id}', '${name}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${id}', '${userId}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${inside}', '${id}', 'Nebenan ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${inside}', '${id}', '${userId}', ${role("project_editor")});`);
        others.push(id);
        return {
          id,
          name,
          projectPath: `/workspaces/${id}/projekte/${inside}`,
        };
      },
    });
    for (const id of others) {
      sql(`DELETE FROM app.workspace WHERE id = '${id}';`);
    }

    sql(`DELETE FROM app.workspace WHERE id = '${workspace.id}';
DELETE FROM app.auth_user WHERE id = '${userId}';
DELETE FROM app.auth_rate_limit WHERE key LIKE '${userId}|%';`);
  },
  /** A second member of the project of `member`. */
  colleague: async ({ context, member }, provide) => {
    const userId = randomUUID();
    const name = `Kollegin ${userId.slice(0, 8)}`;
    sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${userId}', '${name}', '${userId}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${member.workspace.id}', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'));
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${member.project.id}', '${member.workspace.id}', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));`);
    await provide({
      name,
      email: `${userId}@qatlas-one.test`,
      userId,
      signIn: (into = context) => signInAs(into, userId),
      becomeGuest() {
        sql(
          `UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'guest') WHERE workspace_id = '${member.workspace.id}' AND user_id = '${userId}';`,
        );
      },
      addComments(title, count) {
        // The trigger takes the author from the acting account.
        sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${member.userId}', true);
INSERT INTO app.task_comment (task_id, workspace_id, body)
  SELECT id, workspace_id, 'Später ' || n FROM app.task, generate_series(1, ${count}) n
   WHERE workspace_id = '${member.workspace.id}' AND title = '${title}';
COMMIT;`);
      },
    });
    sql(`DELETE FROM app.auth_user WHERE id = '${userId}';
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

/** Chooses a place in a sheet, whose list opens at the button with this label. */
export async function choosePlace(
  sheet: Locator | Page,
  label: string,
  name: string,
) {
  const button = sheet.getByRole("button", { name: new RegExp(`^${label}`) });
  const place = sheet.getByRole("menuitemradio", { name, exact: true });
  await expect(async () => {
    // What others change may replace the form around it, and the open list goes with that.
    if (!(await place.isVisible())) {
      await hydrated(button);
      await button.click();
    }
    await place.click({ timeout: 5_000 });
  }).toPass();
  await expect(button).toContainText(name);
}

/** In a window of its own: WebKit takes back a navigation that cuts off the refresh of the view. */
export async function openBeside(page: Page, path: string) {
  const other = await page.context().newPage();
  await other.goto(path);
  return other;
}

/**
 * Adds a page with a button for it, which `press` uses, and gives it its title. Returns the address
 * of the page.
 */
export async function addPage(
  page: Page,
  press: () => Promise<void>,
  title: string,
) {
  await press();
  await expect(page).toHaveURL(/\/(seiten|dokumentation)\/[0-9a-f-]{36}$/);
  // The cursor is in the empty title.
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveText("");
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  // The head is drawn by the server, so it has the title once that is stored.
  await expect(
    page
      .locator("[data-single-page]")
      .getByRole("button", { name: `Aktionen für ${title}`, exact: true }),
  ).toBeVisible();
  return new URL(page.url()).pathname;
}

/** The button for a new top page in the pages of a place, given by its id. */
export const newPageButton = (page: Page, placeId: string) =>
  page.getByRole("main").locator(`[data-new-page="${placeId}"]`).first();

/** After a change: WebKit takes back a navigation that meets the refresh of the view, so it is tried again. */
export const goTo = (page: Page, path: string) =>
  expect(async () => {
    await page.goto(path);
  }).toPass();

/** The same for a reload. */
export const reload = (page: Page) =>
  expect(async () => {
    await page.reload();
  }).toPass();

/** Signs the account in through the form, with a password set for it, which it returns. */
export async function signInByForm(
  page: Page,
  { userId, email }: { userId: string; email: string },
) {
  const password = randomBytes(18).toString("base64url");
  const hash = await hashPassword(password);
  sql(
    `INSERT INTO app.auth_account (id, account_id, provider_id, user_id, password, updated_at) VALUES (gen_random_uuid(), '${userId}', 'credential', '${userId}', '${hash}', now());`,
  );
  // Sign-ins are limited per client address, and repeated runs share one stack: each run
  // comes from its own address.
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });

  await page.goto("/anmelden");
  const submit = page.getByRole("button", { name: "Anmelden" });
  await hydrated(submit);
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await submit.click();
  await expect(page).toHaveURL(/\/projekte$/);

  const account = createHash("sha256").update(email).digest("hex");
  sql(
    `DELETE FROM app.rate_limit_counter WHERE key LIKE '%:${ip}%' OR key = 'sign-in-account:${account}';`,
  );
  return password;
}

/** Lets the test take the service `collab` away and give it back, with everything else still there. */
export async function controlService(context: BrowserContext) {
  const cuts = new Set<() => Promise<unknown>>();
  let isGone = false;
  await context.routeWebSocket(/\/collab\//, (socket) => {
    if (isGone) return socket.close({ code: 1013, reason: "later" });
    const service = socket.connectToServer();
    cuts.add(() =>
      Promise.all([
        socket.close({ code: 1012, reason: "restart" }),
        service.close(),
      ]),
    );
  });
  return {
    async take() {
      isGone = true;
      for (const cut of cuts) await cut();
      cuts.clear();
    },
    giveBack: () => void (isGone = false),
  };
}
