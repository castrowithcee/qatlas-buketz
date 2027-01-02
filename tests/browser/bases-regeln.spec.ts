import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psqlSession } from "../integration/stack";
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
import { chooseOption } from "./choose-option";
import { RULE_COLUMNS, ruleValues } from "../integration/rule-samples";

/** A base the account manages, with the wines of the design: a name and the stock. */
function addWines({ workspace, userId }: Member) {
  const [base, table, name, stock, entry] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace.id}', '${base}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${name}', ${place}, 'Name', 'text', 1, NULL), ('${stock}', ${place}, 'Bestand', 'number', 2, 'plain');
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entry}', ${place}, '${JSON.stringify({ [name!]: "Riesling", [stock!]: 13 })}', 1);`);
  const path = `/workspaces/${workspace.id}/bases/${base}`;
  return {
    path,
    table: `${path}/tabellen/${table}`,
    cell: (page: Page, field: string) =>
      page.locator(`[data-cell="${entry}:${field}"]`),
    name: name!,
    /** A button that has its rule already. */
    addButton(project: string) {
      const id = randomUUID();
      const action = {
        type: "create_task" as const,
        projectId: project,
        title: "{Name} nachbestellen",
      };
      sql(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${id}', ${place}, 'Nachbestellung', 'button', 3);
INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${id}', ${place}, 'Nachbestellen');
INSERT INTO app.automation (workspace_id, place_id, account_id, ${RULE_COLUMNS})
  VALUES ('${workspace.id}', '${base}', '${userId}', ${ruleValues({ trigger: { type: "entry.button_pressed", tableId: table!, fieldId: id }, action: action })});`);
      return id;
    },
    /** As an agent would, through the API. */
    async setStock(page: Page, value: number, version: number) {
      const response = await page.request.patch(
        `/api/v1/bases/${base}/tables/${table}/entries/${entry}`,
        {
          headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
          data: { version, values: { [stock!]: value } },
        },
      );
      expect(response.status(), await response.text()).toBe(200);
    },
  };
}

const tasks = ({ workspace }: Member) =>
  psqlSession(
    "postgres",
    `SELECT 'tasks=' || count(*) FROM app.task WHERE workspace_id = '${workspace.id}' AND title = 'Riesling nachbestellen';`,
  );

const choice = (page: Page, name: string) =>
  page.getByRole("dialog").getByRole("combobox", { name, exact: true });

async function fillTask(page: Page, project: string) {
  const dialog = page.getByRole("dialog");
  await chooseOption(choice(page, "Dann"), "Aufgabe anlegen");
  await choosePlace(dialog, "Projekt", project);
  await dialog.getByLabel("Name der Aufgabe").fill("{Name} nachbestellen");
  await dialog.getByRole("button", { name: "Anlegen", exact: true }).click();
}

test("reorders by rule when the stock sinks below 12", async ({
  page,
  member,
}) => {
  const wines = addWines(member);
  await member.signIn();
  await page.goto(`${wines.path}/regeln`);
  const add = page.getByRole("button", { name: "Regel", exact: true });
  await hydrated(add);
  await add.click();
  await chooseOption(choice(page, "Wenn"), "Feld geändert");
  await chooseOption(choice(page, "Feld"), "Bestand");
  await chooseOption(choice(page, "Bedingung"), "unter");
  await page.getByRole("dialog").getByLabel("Wert", { exact: true }).fill("12");
  await fillTask(page, member.project.name);
  await expect(page.getByRole("list", { name: "Regeln: Weine" })).toContainText(
    "Bestand sinkt unter 12",
  );

  await wines.setStock(page, 11, 1);
  await expect.poll(() => tasks(member)).toContain("tasks=1");
  await reload(page);
  await expect(page.getByRole("list", { name: "Regeln: Weine" })).toContainText(
    "Zuletzt ausgeführt",
  );
});

test("reorders with a button, once for a double click", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const wines = addWines(member);
  await member.signIn();
  await page.goto(`${wines.table}/felder`);
  const add = page.getByRole("button", { name: "Feld", exact: true });
  await hydrated(add);
  await add.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Nachbestellung");
  await chooseOption(choice(page, "Typ"), "Knopf");
  await dialog.getByLabel("Beschriftung des Knopfs").fill("Nachbestellen");
  await dialog.getByRole("button", { name: "Anlegen", exact: true }).click();
  await dialog.getByRole("link", { name: "Regel anlegen" }).click();
  await expect(choice(page, "Knopf")).toContainText("Nachbestellung");
  await fillTask(page, member.project.name);
  await expect(page.getByRole("list", { name: "Regeln: Weine" })).toContainText(
    "Knopf „Nachbestellen“ gedrückt",
  );

  await goTo(page, wines.table);
  await page.getByRole("button", { name: /^Riesling/ }).click();
  const press = page
    .getByRole("dialog")
    .getByRole("button", { name: "Nachbestellen", exact: true });
  await hydrated(press);
  await press.dblclick();
  await expect(
    page.getByRole("status").filter({ hasText: "Regel ausgeführt" }),
  ).toBeVisible();
  expect(tasks(member)).toContain("tasks=1");
});

test("reorders by keyboard, and other keys leave the button alone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const wines = addWines(member);
  const button = wines.addButton(member.project.id);
  await member.signIn();
  await page.goto(wines.table);
  const first = wines.cell(page, wines.name);
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(wines.cell(page, button)).toBeFocused();
  await page.keyboard.press("Delete");
  expect(tasks(member)).toContain("tasks=0");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("status").filter({ hasText: "Regel ausgeführt" }),
  ).toBeVisible();
  expect(tasks(member)).toContain("tasks=1");
});
