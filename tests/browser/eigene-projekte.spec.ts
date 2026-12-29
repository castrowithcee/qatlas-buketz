import { addPerson } from "./choose-option";
import { choosePlace, expect, hydrated, openBeside, test } from "./fixtures";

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
  const tasks = await openBeside(page, `/workspaces/${workspace}/aufgaben`);
  const create = tasks.getByRole("button", { name: "Aufgabe", exact: true });
  await hydrated(create);
  await create.click();
  const task = tasks.getByRole("dialog", { name: "Neue Aufgabe" });
  await task.getByRole("button", { name: "Projekt wählen" }).click();
  await tasks
    .getByRole("menuitemradio", { name: "Gartenhaus (persönlich)" })
    .or(tasks.getByRole("menuitem", { name: "Gartenhaus (persönlich)" }))
    .click();
  const title = task.locator("input[name=title]");
  await title.fill("Dielen ölen");
  await title.press("Enter");
  await tasks.keyboard.press("Escape");
  await expect(tasks.getByRole("link", { name: "Dielen ölen" })).toBeVisible();

  const people = await openBeside(page, `${project}/einstellungen/personen`);
  const who = people.getByRole("button", { name: "Person hinzufügen" });
  await hydrated(who);
  await addPerson(who, colleague.name.slice(0, 12));
  await people
    .getByRole("button", { name: "Zugriff bestätigen" })
    .press("Enter");
  await expect(people.getByText("Person hinzugefügt.")).toBeVisible();

  const list = await openBeside(page, project);
  await list.getByRole("link", { name: "Dielen ölen" }).click();
  const actions = list
    .getByRole("dialog")
    .getByRole("button", { name: "Aktionen", exact: true });
  await hydrated(actions);
  await actions.click();
  await list.getByRole("menuitem", { name: "Weitere Projekte" }).click();
  await choosePlace(list, "Weiteres Projekt", member.project.name);
  await list.getByRole("button", { name: "Vorschau" }).click();
  await expect(list.getByRole("region", { name: "Vorschau" })).toBeVisible();

  const small = await openBeside(page, area);
  await small.setViewportSize({ width: 375, height: 812 });
  await expect(
    small.getByRole("table", { name: "Eigene Projekte" }),
  ).toContainText("Gartenhaus");
  await expect(
    small.getByRole("button", { name: "Projekt", exact: true }),
  ).toBeVisible();
  expect(
    await small.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
});
