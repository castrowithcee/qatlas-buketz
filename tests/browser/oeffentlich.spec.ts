import { randomBytes, randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

type Member = {
  project: { id: string; path: string };
  workspace: { id: string };
};

/** Adds a page to the project of the member and returns its id. */
async function addPage(
  page: Page,
  { project, workspace }: Member,
  title: string,
  content: string,
  parentId?: string,
): Promise<string> {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title, type, content, parentId },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

test("is read without an account until the share ends", async ({
  page,
  browser,
  member,
}) => {
  await member.signIn();
  const secret = `Intern ${member.workspace.id.slice(0, 8)}`;
  const hidden = await addPage(page, member, secret, "Nur für uns.");
  const top = await addPage(
    page,
    member,
    "Handbuch",
    `Der Anfang.\n\nMehr steht in :ref{page="${hidden}"}.`,
  );
  await addPage(page, member, "Ablauf", "So geht es.", top);
  const last = await addPage(page, member, "Kontakt", "Ruf an.", top);
  const token = randomBytes(24).toString("base64url");
  sql(`INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token)
VALUES (gen_random_uuid(), '${member.workspace.id}', '${member.project.id}', '${top}', '${token}');`);

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    const theirs = await context.newPage();
    const content = theirs.getByRole("article");
    const title = (name: string) =>
      theirs.getByRole("heading", { level: 1, name, exact: true });
    const tree = theirs.getByRole("navigation", { name: "Seiten" });

    // The text of a page follows its last change, which the worker takes a moment for.
    await expect(async () => {
      await theirs.goto(`/s/${token}`);
      await expect(content).toContainText("Der Anfang.", { timeout: 1_000 });
    }).toPass();
    await expect(title("Handbuch")).toBeVisible();
    await expect(content).toContainText("Mehr steht in Nicht öffentlich.");
    await expect(theirs.locator("body")).not.toContainText(secret);
    await expect(
      tree.getByRole("link", { name: "Handbuch", exact: true }),
    ).toHaveAttribute("aria-current", "page");

    await tree.getByRole("link", { name: "Ablauf", exact: true }).click();
    await expect(title("Ablauf")).toBeVisible();
    await content.getByRole("link", { name: "Weiter: Kontakt" }).click();
    await expect(theirs).toHaveURL(new RegExp(`/s/${token}/${last}$`));
    await expect(title("Kontakt")).toBeVisible();
    await expect(content.getByRole("link", { name: /^Weiter:/ })).toHaveCount(
      0,
    );

    // On a phone the tree lies behind its button.
    await theirs.setViewportSize({ width: 375, height: 740 });
    await expect(tree).toBeHidden();
    const toggle = theirs.getByRole("button", { name: "Seiten", exact: true });
    await hydrated(toggle);
    await toggle.click();
    await tree.getByRole("link", { name: "Handbuch", exact: true }).click();
    await expect(title("Handbuch")).toBeVisible();

    expect(await context.cookies()).toEqual([]);

    sql(`DELETE FROM app.public_share WHERE token = '${token}';`);
    const gone = title("Diese Seite ist nicht verfügbar");
    await theirs.goBack();
    await expect(gone).toBeVisible();
    await theirs.goto(`/s/${token}`);
    await expect(gone).toBeVisible();
  } finally {
    await context.close();
  }
});

test("is published, marked and switched off in the app", async ({
  page,
  browser,
  member,
}) => {
  const { userId, workspace, project } = member;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  // Owner with a second factor, for the switch of the workspace.
  sql(`UPDATE app.workspace_member SET role_id = ${role("owner")} WHERE workspace_id = '${workspace.id}' AND user_id = '${userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';`);
  await member.signIn();
  const id = await addPage(page, member, "Anleitung", "Der Anfang.");
  await page.goto(`${project.path}/dokumentation/${id}`);

  const head = page.getByRole("main").locator("header");
  const sheet = page.getByRole("dialog", {
    name: "„Anleitung“ teilen",
    exact: true,
  });
  const globe = head.getByRole("button", {
    name: "Öffentlich lesbar, Freigabe öffnen",
  });
  const publishButton = sheet.getByRole("button", {
    name: "Veröffentlichen",
    exact: true,
  });
  const link = sheet.getByRole("link", { name: "Ansehen" });
  async function publishIt() {
    await publishButton.click();
    await expect(
      sheet.getByText("Für alle im Internet lesbar machen?"),
    ).toBeVisible();
    await expect(sheet).toContainText("liest diese Seite, auch ohne Konto.");
    await publishButton.click();
    await expect(link).toBeVisible();
    return (await link.getAttribute("href"))!;
  }

  const menu = head.getByRole("button", {
    name: "Aktionen für Anleitung",
    exact: true,
  });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "Teilen", exact: true }).click();
  const first = await publishIt();

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    const theirs = await context.newPage();
    const title = (name: string) =>
      theirs.getByRole("heading", { level: 1, name, exact: true });
    const gone = title("Diese Seite ist nicht verfügbar");
    await theirs.goto(first);
    await expect(title("Anleitung")).toBeVisible();

    // Without a reload.
    await sheet.getByRole("button", { name: "Fertig" }).click();
    await expect(globe).toBeVisible();
    await globe.click();
    await sheet.getByRole("button", { name: "Freigabe beenden" }).click();
    await expect(publishButton).toBeFocused();
    await expect(globe).toHaveCount(0);
    await theirs.goto(first);
    await expect(gone).toBeVisible();

    const second = await publishIt();
    await theirs.goto(second);
    await expect(title("Anleitung")).toBeVisible();
    await goTo(page, `/workspaces/${workspace.id}/einstellungen/freigaben`);
    const allow = page.getByRole("switch", {
      name: "Öffentliche Freigaben erlauben",
    });
    await hydrated(allow);
    await allow.click();
    await page.getByRole("button", { name: "Abschalten", exact: true }).click();
    await expect(allow).toHaveAttribute("aria-checked", "false");
    await theirs.goto(second);
    await expect(gone).toBeVisible();
  } finally {
    await context.close();
  }
});
