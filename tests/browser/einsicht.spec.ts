import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import {
  choosePlace,
  expect,
  hydrated,
  openBeside,
  sql,
  test,
} from "./fixtures";

const TITLE = "Übergabe Halle 3";
const TEXT = "Der Schlüssel liegt bei Tarek";
const REASON = "Seit Montag krank, Übergabe fehlt";

async function send(
  page: Page,
  method: "POST" | "PUT",
  path: string,
  data?: object,
) {
  const answer = await page.request.fetch(`/api/v1/${path}`, {
    method,
    headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
    data,
  });
  expect(answer.ok(), await answer.text()).toBe(true);
  return (await answer.json()) as { id: string };
}

test("opens the area of a member with a reason, copies from it, tells the member and ends", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  const { workspace, project } = member;
  sql(`UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE workspace_id = '${workspace.id}' AND user_id = '${colleague.userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${colleague.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${colleague.userId}';`);
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  await member.signIn();
  const area = await send(
    page,
    "PUT",
    `workspaces/${workspace.id}/personal-area`,
  );
  await send(page, "POST", `personal-areas/${area.id}/pages`, {
    title: TITLE,
    type,
    content: TEXT,
  });

  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const owner = await context.newPage();
  const members = `/workspaces/${workspace.id}/mitglieder`;
  await owner.goto(members);
  const menu = owner.getByRole("button", {
    name: "Aktionen für Browser",
    exact: true,
  });
  await hydrated(menu);
  await menu.click();
  await owner
    .getByRole("menuitem", { name: "Persönlichen Bereich öffnen" })
    .click();
  const sheet = owner.getByRole("dialog", {
    name: "Persönlichen Bereich von Browser öffnen",
  });
  await sheet.getByLabel("Begründung").fill(REASON);
  await sheet.getByRole("button", { name: "Öffnen" }).click();
  await expect(owner).toHaveURL(/\/einsicht\/[0-9a-f-]{36}$/);

  await owner.getByRole("link", { name: TITLE }).click();
  await expect(owner.getByText(TEXT)).toBeVisible();
  const head = owner.getByRole("region", { name: "Zugriff" });
  await expect(head).toContainText("Persönlicher Bereich von Browser");
  await expect(head).toContainText("Nur zum Lesen, bis");

  const copy = owner.getByRole("button", {
    name: `${TITLE} ins Team kopieren`,
  });
  await hydrated(copy);
  await copy.click();
  const target = owner.getByRole("dialog", { name: `„${TITLE}“ kopieren` });
  await choosePlace(target, "Kopieren nach", project.name);
  await target.getByRole("button", { name: "Kopieren", exact: true }).click();
  const done = owner.getByRole("dialog", { name: "Kopiert" });
  await expect(done.getByRole("link", { name: "Zur Kopie" })).toHaveAttribute(
    "href",
    new RegExp(`${project.path}/dokumentation/[0-9a-f-]{36}$`),
  );
  await done.getByRole("button", { name: "Schließen" }).last().click();

  // Nothing was loaded ahead of time or twice: each object was opened once.
  expect(
    psql(
      "postgres",
      `SELECT string_agg(object_kind, ',' ORDER BY seq) FROM app.inspection_event WHERE workspace_id = '${workspace.id}' AND kind = 'object_opened'`,
    ),
  ).toBe("area,page");

  await page.goto("/hinweise");
  const note = page.getByRole("link", {
    name: /hat Zugriff auf deinen persönlichen Bereich/,
  });
  await hydrated(note);
  await note.click();
  await expect(page).toHaveURL(/\/persoenlich\/zugriffe$/);
  const log = page.getByRole("list", { name: "Protokoll" });
  await expect(log).toContainText(`Begründung: ${REASON}`);
  await expect(log).toContainText(
    `hat die Seite „${TITLE}“ aus deinem persönlichen Bereich ins Team kopiert`,
  );

  // It ends elsewhere while the page is open.
  const beside = await openBeside(owner, members);
  const end = beside.getByRole("button", { name: "Zugriff beenden" });
  await hydrated(end);
  await end.click();
  await expect(beside.getByText("Zugriff beendet.")).toBeVisible();
  // As a browser with a window tells it when somebody comes back to the tab.
  await owner.evaluate(() => window.dispatchEvent(new Event("focus")));
  const over = owner.getByRole("heading", {
    name: "Dieser Bereich ist nicht offen",
  });
  await expect(over).toBeVisible();
  await expect(owner.getByText(TEXT)).toHaveCount(0);
  await owner.goBack();
  await expect(over).toBeVisible();
  await expect(owner.getByText(TITLE)).toHaveCount(0);
  await context.close();

  // The workspace keeps an owner when the account of the colleague is removed.
  sql(`UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE workspace_id = '${workspace.id}' AND user_id = '${member.userId}';`);
});
