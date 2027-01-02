import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  choosePlace,
  expect,
  goTo,
  hydrated,
  type Member,
  reload,
  sql,
  test,
} from "./fixtures";
import { chooseOption, choosePerson } from "./choose-option";
import { RULE_COLUMNS, ruleValues } from "../integration/rule-samples";

function makeManager({ project, userId }: Member) {
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );
}

function addWebhook({ workspace, project, userId }: Member) {
  sql(
    `INSERT INTO app.webhook (workspace_id, project_id, account_id, url, events, secret) VALUES ('${workspace.id}', '${project.id}', '${userId}', 'https://webhook.invalid/make', '{task.deleted}', 'x');`,
  );
}

const rulesPath = ({ project }: Member) =>
  `${project.path}/einstellungen/regeln`;

const rows = (page: Page) =>
  page.getByRole("list", { name: "Regeln" }).getByRole("listitem");

const choice = (page: Page, name: string) =>
  page.getByRole("dialog").getByRole("combobox", { name, exact: true });

async function openCreate(page: Page) {
  const button = page.getByRole("button", { name: "Regel", exact: true });
  await hydrated(button);
  await button.click();
  await expect(
    page.getByRole("dialog", { name: "Regel anlegen" }),
  ).toBeVisible();
}

const save = (page: Page, name = "Anlegen") =>
  page.getByRole("dialog").getByRole("button", { name, exact: true }).click();

async function fits(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);
}

test("creates the examples, one of which takes effect", async ({
  page,
  member,
  colleague,
}) => {
  makeManager(member);
  addWebhook(member);
  const title = `Regel ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(rulesPath(member));
  await expect(
    page.getByRole("heading", { name: "Noch keine Regeln" }),
  ).toBeVisible();

  await openCreate(page);
  await chooseOption(choice(page, "Neuer Status"), "In Arbeit");
  await choosePerson(choice(page, "Person"), colleague.name);
  await save(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Status wird „In Arbeit“");
  await expect(rows(page).first()).toContainText(
    `${colleague.name} benachrichtigen`,
  );

  await openCreate(page);
  await chooseOption(choice(page, "Wenn"), "Deadline erreicht");
  await chooseOption(choice(page, "Dann"), "Feld setzen");
  await chooseOption(choice(page, "Feld, das gesetzt wird"), "Priorität");
  await chooseOption(choice(page, "Neuer Wert"), "Dringend");
  await save(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1)).toContainText(
    "Priorität auf „Dringend“ setzen",
  );

  await openCreate(page);
  await chooseOption(choice(page, "Neuer Status"), "Erledigt");
  await chooseOption(choice(page, "Dann"), "Webhook auslösen");
  await save(page);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(2)).toContainText(
    "Webhook „https://webhook.invalid/make“ auslösen",
  );

  // The first one is carried out by the worker.
  await goTo(page, member.project.path);
  const actions = page.getByRole("button", { name: `Aktionen für ${title}` });
  await hydrated(actions);
  await actions.click();
  await page.getByRole("menuitem", { name: "Status", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "In Arbeit" }).click();
  await expect(
    page.getByRole("main").locator('[data-tip="Status: In Arbeit"]'),
  ).toBeVisible();

  await goTo(page, rulesPath(member));
  const menu = rows(page)
    .first()
    .getByRole("button", { name: /^Aktionen für Regel/ });
  await hydrated(menu);
  await expect(async () => {
    await menu.click();
    await page.getByRole("menuitem", { name: "Protokoll" }).click();
    const log = page.getByRole("dialog", { name: "Protokoll" });
    try {
      await expect(log.getByText("Ausgeführt", { exact: true })).toBeVisible({
        timeout: 2000,
      });
      await expect(log.getByRole("link", { name: title })).toBeVisible();
    } finally {
      await log.getByRole("button", { name: "Schließen" }).click();
    }
  }).toPass();
  await reload(page);
  await expect(rows(page).first()).toContainText("Zuletzt ausgeführt");
});

test("switches off and on, edits and deletes with the keyboard", async ({
  page,
  member,
  colleague,
}) => {
  makeManager(member);
  sql(
    `INSERT INTO app.automation (workspace_id, place_id, account_id, token_name, ${RULE_COLUMNS}, paused_at, pause_reason) VALUES ('${member.workspace.id}', '${member.project.id}', '${colleague.userId}', 'Nachtlauf', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })}, now(), 'manual');`,
  );
  await member.signIn();
  await page.goto(rulesPath(member));
  const toggle = page.getByRole("switch", { name: /^Regel aktiv/ });
  await hydrated(toggle);

  // Switched on, it acts for this account instead of the one of the colleague.
  await expect(rows(page).first()).toContainText(
    `handelt für ${colleague.name}`,
  );
  await expect(rows(page).first()).toContainText(
    `Eingerichtet von Agent ‚Nachtlauf‘ für ${colleague.name}`,
  );
  const said = (text: string) =>
    expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await said("deinen Rechten");
  await page.keyboard.press("Space");
  await expect(toggle).not.toBeChecked();
  await said("Regel ausgeschaltet");
  await expect(rows(page).first()).toContainText("Ausgeschaltet.");

  const menu = page.getByRole("button", { name: /^Aktionen für Regel/ });
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Bearbeiten" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(choice(page, "Wenn")).toBeFocused();
  await chooseOption(choice(page, "Wenn"), "Termin erreicht");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Speichern" })
    .focus();
  await page.keyboard.press("Enter");
  await expect(rows(page).first()).toContainText("Wenn Termin erreicht");

  // The window that closes gives the focus back first.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Bearbeiten" }),
  ).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Löschen" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Löschen" })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Noch keine Regeln" }),
  ).toBeVisible();
});

test("names the next step without a webhook, on a phone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  makeManager(member);
  await member.signIn();
  await page.goto(rulesPath(member));
  await openCreate(page);
  await chooseOption(choice(page, "Dann"), "Webhook auslösen");
  const dialog = page.getByRole("dialog", { name: "Regel anlegen" });
  await expect(dialog.getByRole("button", { name: "Anlegen" })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Webhooks" })).toBeVisible();
  await fits(page);

  await chooseOption(choice(page, "Dann"), "Aufgabe anlegen");
  await choosePlace(dialog, "Projekt", member.project.name);
  await dialog
    .getByLabel("Name der Aufgabe")
    .fill("{Name} nachfassen und Rechnung prüfen");
  await save(page);
  await expect(rows(page)).toHaveCount(1);
  await fits(page);
});

test("says that the field of a rule is gone", async ({ page, member }) => {
  makeManager(member);
  const field = randomUUID();
  sql(
    `INSERT INTO app.automation (workspace_id, place_id, account_id, ${RULE_COLUMNS}) VALUES ('${member.workspace.id}', '${member.project.id}', '${member.userId}', ${ruleValues({ trigger: { type: "task.field_changed", field: `customFields.${field}` }, action: { type: "notify", accountId: null } })});`,
  );
  await member.signIn();
  await page.goto(rulesPath(member));
  await expect(rows(page).first()).toContainText("Gelöschtes Feld geändert");
  const toggle = page.getByRole("switch", { name: /^Regel aktiv/ });
  await hydrated(toggle);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Bearbeite die Regel" }),
  ).toBeVisible();
  await expect(toggle).not.toBeChecked();

  await page.getByRole("button", { name: /^Aktionen für Regel/ }).click();
  await page.getByRole("menuitem", { name: "Bearbeiten" }).click();
  await save(page, "Speichern");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Wähle das Feld",
  );
  await chooseOption(choice(page, "Feld"), "Priorität");
  await save(page, "Speichern");
  await expect(rows(page).first()).toContainText("Priorität geändert");
});

test("keeps the input when the right goes while the window is open", async ({
  page,
  member,
  colleague,
}) => {
  makeManager(member);
  // The last manager could not lose the right.
  makeManager({ ...member, userId: colleague.userId });
  await member.signIn();
  await page.goto(rulesPath(member));
  await openCreate(page);
  await chooseOption(choice(page, "Dann"), "Aufgabe anlegen");
  const name = page.getByRole("dialog").getByLabel("Name der Aufgabe");
  await name.fill("Bleibt stehen");
  member.mayEdit(true);
  await save(page);
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "nicht (mehr) verwalten",
  );
  await expect(name).toHaveValue("Bleibt stehen");
  // Else the colleague, as the last manager, could not be deleted.
  makeManager(member);
});
