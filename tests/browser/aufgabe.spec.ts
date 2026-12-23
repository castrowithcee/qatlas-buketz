import type { Locator, Page } from "@playwright/test";
import { expect, hydrated, test } from "./fixtures";

/** Opens a task of the list as a sheet and returns it. */
async function openSheet(page: Page, projectPath: string, title: string) {
  await page.goto(projectPath);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  return page.getByRole("dialog", { name: "Aufgabe", exact: true });
}

/** That a value is stored. The description always says it of itself, but is no status. */
const saved = (task: Locator) =>
  task.getByRole("status").filter({ hasText: "Vom Server bestätigt" });

test("creates a task and changes its title", async ({ page, member }) => {
  await member.signIn();
  await page.goto(member.project.path);
  const title = `Neu ${member.workspace.name}`;
  const changed = `Geändert ${member.workspace.name}`;

  const add = page.getByRole("link", { name: "Aufgabe", exact: true });
  await hydrated(add);
  await add.click();
  const form = page.getByRole("dialog", { name: "Neue Aufgabe" });
  await form.getByLabel("Titel", { exact: true }).fill(title);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(
    form.getByRole("link", { name: "Aufgabe öffnen" }),
  ).toBeVisible();
  await form.getByRole("button", { name: "Schließen" }).click();

  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  const edit = sheet.getByTitle("Titel ändern");
  await hydrated(edit);
  await edit.click();
  await sheet.getByRole("textbox", { name: "Titel" }).fill(changed);
  await sheet.getByRole("textbox", { name: "Titel" }).press("Enter");
  await expect(saved(sheet)).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
});

test("saves nothing while going through a choice with the keyboard", async ({
  page,
  member,
}) => {
  const title = `Tasten ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const trigger = sheet.getByTitle("Status ändern");
  const entry = (name: string) =>
    page.getByRole("menu", { name: "Status" }).getByRole("menuitemradio", {
      name,
    });
  await hydrated(trigger);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") posts += 1;
  });
  for (const [key, name] of [
    ["ArrowDown", "In Arbeit"],
    ["ArrowDown", "Erledigt"],
    ["ArrowUp", "In Arbeit"],
  ] as const) {
    await page.keyboard.press(key);
    await expect(entry(name)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(saved(sheet)).toBeVisible();
  expect(posts).toBe(1);

  await page.reload();
  await expect(
    page.getByRole("main").getByTitle("Status ändern"),
  ).toContainText("In Arbeit");
});

test("saves a title on leaving it and takes it back with Escape", async ({
  page,
  member,
}) => {
  const title = `Verlassen ${member.workspace.name}`;
  const changed = `Verlassen neu ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const edit = sheet.getByTitle("Titel ändern");
  const input = sheet.getByRole("textbox", { name: "Titel" });
  await hydrated(edit);
  await edit.click();
  await input.fill(changed);
  await input.press("Tab");
  await expect(saved(sheet)).toBeVisible();

  await edit.click();
  await input.fill("Doch nicht");
  await input.press("Escape");
  await expect(sheet).toBeVisible();
  await expect(edit).toHaveText(changed);

  await page.reload();
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
});

test("offers both titles when somebody else changed it meanwhile", async ({
  page,
  member,
}) => {
  const title = `Streit ${member.workspace.name}`;
  const theirs = `Von ihr ${member.workspace.name}`;
  const mine = `Von mir ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const edit = sheet.getByTitle("Titel ändern");
  await hydrated(edit);
  await edit.click();
  const input = sheet.getByRole("textbox", { name: "Titel" });
  await input.fill(mine);
  member.renameTask(title, theirs);
  await input.press("Enter");

  await expect(
    sheet.getByRole("region", { name: "Aktueller Stand" }),
  ).toContainText(theirs);
  await expect(
    sheet.getByRole("region", { name: "Deine Eingabe" }),
  ).toContainText(mine);
  await sheet.getByRole("button", { name: "Deine Eingabe übernehmen" }).click();
  await expect(saved(sheet)).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("heading", { name: mine, exact: true }),
  ).toBeVisible();
});

test("keeps a title without a connection and sends it after a reload", async ({
  page,
  member,
}) => {
  const title = `Funkloch ${member.workspace.name}`;
  const changed = `Funkloch neu ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const edit = sheet.getByTitle("Titel ändern");
  await hydrated(edit);
  await edit.click();
  await page.route("**/*", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  const input = sheet.getByRole("textbox", { name: "Titel" });
  await input.fill(changed);
  await input.press("Enter");
  await expect(
    sheet.getByText(/Der Server hat nicht geantwortet/),
  ).toBeVisible();
  await expect(edit).toHaveText(changed);

  await page.unroute("**/*");
  await page.reload();
  const main = page.getByRole("main");
  await expect(main.getByTitle("Titel ändern")).toHaveText(changed);
  const again = main.getByRole("button", { name: "Erneut senden" });
  await hydrated(again);
  await again.click();
  await expect(saved(main)).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
  await expect(again).toHaveCount(0);
});

test("keeps the menu of the labels open and saves both on a phone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const title = `Etiketten ${member.workspace.name}`;
  member.addTask(title);
  member.addLabel("Keller");
  member.addLabel("Dach");
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const add = sheet.getByRole("button", { name: "Hinzufügen", exact: true });
  await hydrated(add);
  await add.click();
  await page.getByRole("menuitem", { name: "Etiketten" }).click();

  const menu = page.getByRole("menu", { name: "Etiketten" });
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => {
      const box = (await menu.boundingBox())!;
      return Math.round(box.y + box.height);
    })
    .toBe(760);
  for (const name of ["Keller", "Dach"]) {
    await menu.getByRole("menuitemcheckbox", { name }).click();
    await expect(menu).toBeVisible();
  }
  await expect(saved(sheet)).toBeVisible();

  await page.reload();
  const line = page.getByRole("main").getByTitle("Etiketten ändern");
  await expect(line).toContainText("Keller");
  await expect(line).toContainText("Dach");
  await expect(page.getByText(/noch nicht gespeichert/)).toHaveCount(0);
});
