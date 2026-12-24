import { expect, hydrated, test } from "./fixtures";

test("creates an own project, adds a task, invites and previews sharing it", async ({
  page,
  member,
  colleague,
}) => {
  const workspace = member.workspace.id;
  await member.signIn();
  await page.goto(member.project.path);

  const entry = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: "Persönlicher Bereich" });
  await hydrated(entry);
  await entry.click();
  await expect(page).toHaveURL(/\/persoenlich\/[0-9a-f-]{36}$/);
  const area = new URL(page.url()).pathname;

  // From the menu of the header, the section has a button of its own.
  const add = page.getByRole("button", { name: "Anlegen", exact: true });
  await hydrated(add);
  await add.click();
  await page.getByRole("menuitem", { name: "Projekt" }).click();
  const sheet = page.getByRole("dialog", { name: "Neues Projekt" });
  await sheet.getByLabel("Name").fill("Gartenhaus");
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/\/projekte\/[0-9a-f-]{36}$/);
  const project = new URL(page.url()).pathname;
  await expect(page.getByRole("heading", { name: "Gartenhaus" })).toBeVisible();
  await expect(entry).toHaveAttribute("aria-current", "true");

  // Without a task of its own the page offers no list.
  member.addTask("Teamaufgabe", { own: true });
  // WebKit may still be finishing the navigation to the new project, which ends another one.
  await expect(async () => {
    await page.goto(`/workspaces/${workspace}/aufgaben`);
  }).toPass();
  const create = page.getByRole("button", { name: "Aufgabe", exact: true });
  await hydrated(create);
  await create.click();
  const task = page.getByRole("dialog", { name: "Neue Aufgabe" });
  await task.getByRole("button", { name: "Projekt wählen" }).click();
  await page
    .getByRole("menuitemradio", { name: "Gartenhaus (persönlich)" })
    .or(page.getByRole("menuitem", { name: "Gartenhaus (persönlich)" }))
    .click();
  const title = task.locator("input[name=title]");
  await title.fill("Dielen ölen");
  await title.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "Dielen ölen" })).toBeVisible();

  await page.goto(`${project}/einstellungen/personen`);
  const who = page.getByLabel("Person hinzufügen", { exact: true });
  await hydrated(who);
  await who.fill(colleague.email);
  await who.press("Enter");
  await page.getByRole("button", { name: "Zugriff bestätigen" }).press("Enter");
  await expect(page.getByText("Person hinzugefügt.")).toBeVisible();

  await page.goto(project);
  await page.getByRole("link", { name: "Dielen ölen" }).click();
  const more = page.getByRole("heading", { name: "Weitere Projekte" });
  await hydrated(more);
  await more.click();
  await page
    .getByLabel("Weiteres Projekt")
    .selectOption({ label: member.project.name });
  await page.getByRole("button", { name: "Vorschau" }).click();
  await expect(page.getByRole("region", { name: "Vorschau" })).toBeVisible();

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(area);
  await expect(
    page.getByRole("table", { name: "Eigene Projekte" }),
  ).toContainText("Gartenhaus");
  await expect(
    page.getByRole("button", { name: "Projekt", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
});
